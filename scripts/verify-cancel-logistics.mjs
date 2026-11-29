/** 验证：取消订单转预收、批量物流格式/重复校验、只填不改状态。 */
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
const stamp = Date.now().toString().slice(-5);

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '取消', username: 'cadmin', password: 'cancel2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'cadmin', password: 'cancel2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '取消礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = st.customers[0]?.id || (await act('customer.create', { input: { code: 'C001', name: '取消客户' } })).d.state.customers[0].id;
// 一张已收 300 的单
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', received: 300, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','cadmin'); s('password','cancel2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 1. 取消已收款订单：提示转预收
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
await evaluate(`document.querySelector('[data-action="sale-status"][data-status="cancelled"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
const warn = await evaluate(`document.querySelector('#sale-status-form').innerText`);
assert(warn.includes('预收余额'), `取消弹窗应提示转预收：${warn}`);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
const s1 = await stateOf();
const sale1 = s1.sales.find((x) => x.id === saleId);
assert(sale1.status === 'cancelled', '订单应已取消');
assert(sale1.received === 0, `取消后已收应为 0，实际 ${sale1.received}`);
const receipt1 = s1.receipts.find((x) => !x.cancelledAt && x.amount === 300);
assert(receipt1 && receipt1.allocations.length === 0, '款项应留在收款单作为预收');
results.push('取消已收款订单 → 自动转预收');

// 2. 收款页显示预收余额
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
const pageText = await evaluate(`document.body.innerText`);
assert(pageText.includes('预收余额'), '收款页应显示预收余额');
results.push('收款页展示预收余额');

// 3. 批量物流：格式错误拦截
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
const another = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 1 }] } });
const sale2 = another.d.state.sales.at(-1).id;
await evaluate(`location.reload()`);
await sleep(1800);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
await evaluate(`(() => { const b=document.querySelector('.sale-select[data-id=' + JSON.stringify(${JSON.stringify(sale2)}) + ']'); b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('[data-action="sale-batch-logistics"]').click(); return true })()`);
await waitFor(`document.querySelector('#sale-batch-logistics')`);
await evaluate(`(() => { document.querySelector('.logi-tracking').value='SF1'; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(500);
const err1 = await evaluate(`document.querySelector('#sale-batch-logistics .form-error')?.textContent || ''`);
assert(err1.includes('格式不正确'), `应拦截格式错误：${err1}`);
results.push('批量物流拦截格式错误');

// 4. 只填单号不改状态
await evaluate(`(() => {
  document.querySelector('.logi-tracking').value='SF99990001';
  const cb=document.querySelector('#logi-mark-shipped'); cb.checked=false;
  document.querySelector('.modal-foot button[type=submit]').click();
  return true;
})()`);
await sleep(1800);
const s2 = await stateOf();
const sale3 = s2.sales.find((x) => x.id === sale2);
assert(sale3.trackingNo === 'SF99990001', '单号应写入');
assert(sale3.status === 'pending', `状态不应变化，实际 ${sale3.status}`);
results.push('可只填单号不改状态');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n取消与物流验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
