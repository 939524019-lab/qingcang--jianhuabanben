/** 收款单/预收/核销/批量归集 验证（每次跑用独立客户，避免历史数据干扰）。 */
const CDP = 'http://127.0.0.1:9223';
const APP = 'http://127.0.0.1:4176';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  cookie() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(p, o = {}) {
    const h = {};
    if (this.c.size) h.Cookie = this.cookie();
    if (o.body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && o.method && o.method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(APP + p, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
    for (const x of r.headers.getSetCookie()) { const s = x.split(';')[0]; const i = s.indexOf('='); if (i > 0) this.c.set(s.slice(0, i), s.slice(i + 1)); }
    let d = {}; try { d = await r.json(); } catch { /* ignore */ }
    return { s: r.status, d };
  }
}
const api = new Api();
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };
const stamp = Date.now().toString().slice(-6);

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '收款', username: 'radmin', password: 'receipt2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'radmin', password: 'receipt2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
let prod = st.products[0];
if (!prod) {
  await act('product.create', { input: { code: 'P001', name: '收款礼盒', costPrice: 100, salePrice: 200 } });
  st = (await api.req('/api/state')).d.state;
  prod = st.products[0];
}
const cRes = await act('customer.create', { input: { code: `RC${stamp}`, name: `收款客户${stamp}` } });
st = cRes.d.state;
const cust = st.customers.find((c) => c.code === `RC${stamp}`).id;
const saleRes = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod.id, price: 200, qty: 2 }] } });
const saleId = saleRes.d.state.sales.at(-1).id;

const targets = await fetch(`${CDP}/json/list`).then((x) => x.json());
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const errors = [];
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 15000);
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch { /* ignore */ }
    await sleep(150);
  }
  throw new Error('timeout: ' + expression);
}
const results = [];
const stateOf = () => evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','radmin'); s('password','receipt2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 1. 导航
const nav = await evaluate(`document.querySelector('.nav-group')?.innerText || ''`);
assert(nav.includes('收款'), `导航应有收款：${nav}`);
results.push('侧边栏新增「收款」');

// 2. 新增预收款（选定本客户），不核销
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('[data-action="new-receipt"]')`);
await evaluate(`document.querySelector('[data-action="new-receipt"]').click()`);
await waitFor(`document.querySelector('#receipt-form')`);
await evaluate(`(() => {
  const f=document.querySelector('#receipt-form');
  f.querySelector('[name="customerId"]').value=${JSON.stringify(cust)};
  f.querySelector('[name="amount"]').value='150';
  f.querySelector('[name="note"]').value='预收定金';
  document.querySelector('.modal-foot button[type=submit]').click();
  return true;
})()`);
await sleep(1600);
const s1 = await stateOf();
const receipt1 = s1.receipts.filter((x) => x.customerId === cust).at(-1);
assert(receipt1 && receipt1.amount === 150, `应创建 150 的收款单：${JSON.stringify(s1.receipts.length)}`);

// 3. 核销 150
await evaluate(`document.querySelector('[data-action="allocate-receipt"]').click()`);
await waitFor(`document.querySelector('#receipt-allocate-form')`);
await evaluate(`document.querySelector('[data-action="alloc-auto"]').click()`);
await sleep(200);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1600);
const s2 = await stateOf();
const sale2 = s2.sales.find((s) => s.id === saleId);
assert(sale2.received === 150, `核销后应已收 150，实际 ${sale2.received}`);
results.push('核销预收到销售单');

// 4. 批量收款（本单）生成一张收款单
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
// 列表行是异步加载的，等目标行出现再勾选
await waitFor(`document.querySelectorAll('#sale-table tbody tr.sale-row').length >= 1`, 12000);
await evaluate(`(() => {
  const box=document.querySelector('.sale-select[data-id=' + JSON.stringify(${JSON.stringify(saleId)}) + ']');
  if(!box) return false;
  box.checked=true; box.dispatchEvent(new Event('change',{bubbles:true}));
  document.querySelector('[data-action="sale-batch-payment"]').click();
  return true;
})()`);
await waitFor(`document.querySelector('#sale-batch-payment')`, 12000);
await evaluate(`(() => {
  const input=document.querySelector('.batch-amount[data-id=' + JSON.stringify(${JSON.stringify(saleId)}) + ']');
  input.value='100';
  document.querySelector('.modal-foot button[type=submit]').click();
  return true;
})()`);
await sleep(1800);
const s3 = await stateOf();
const sale3 = s3.sales.find((s) => s.id === saleId);
assert(sale3.received === 250, `批量收款后应 250，实际 ${sale3.received}`);
const latest = s3.receipts.filter((x) => !x.cancelledAt && x.customerId === cust).at(-1);
assert(latest.allocations.length === 1 && latest.amount === 100, `批量收款应生成一张收款单：${JSON.stringify(latest)}`);
results.push('批量收款自动生成一张收款单');

// 5. 作废最新收款单，已收回退
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await sleep(700); // 等异步列表稳定（列表可能因 tab/筛选刷新重绘一次）
for (let attempt = 0; attempt < 3; attempt += 1) {
  await evaluate(`(() => {
    const rows=[...document.querySelectorAll('#receipt-table .receipt-row')];
    const row=rows.find(r=>r.dataset.search.includes(${JSON.stringify(latest.no.toLowerCase())}));
    if(!row) return false;
    const btn = row.querySelector('[data-action="cancel-receipt"]');
    if(!btn) return false;
    btn.click();
    return true;
  })()`);
  try {
    await waitFor(`document.querySelector('.modal')`, 4000);
    break;
  } catch { await sleep(500); }
}
await waitFor(`document.querySelector('.modal')`, 8000);
await evaluate(`(() => { const btns=[...document.querySelectorAll('.modal-foot button')]; const ok=btns.find(b=>/作废/.test(b.textContent)); if(ok) ok.click(); return true })()`);
await sleep(1600);
const s4 = await stateOf();
const sale4 = s4.sales.find((s) => s.id === saleId);
assert(sale4.received === 150, `作废后应回到 150，实际 ${sale4.received}`);
results.push('作废收款单后已收自动回退');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n收款单验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
