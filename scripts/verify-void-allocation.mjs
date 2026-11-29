/** 验证：收款单明细、撤销单笔核销。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '撤销', username: 'vadmin2', password: 'void2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'vadmin2', password: 'void2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '撤销礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `V${stamp}`, name: `撤销客户${stamp}` } })).d.state.customers.at(-1).id;
const sale = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
const receipt = (await act('receipt.create', { customerId: cust, amount: 300, date: '2026-11-18', method: '微信', note: '预收' })).d.state.receipts.at(-1);
await act('receipt.allocate', { id: receipt.id, allocations: [{ saleId: sale.id, amount: 200 }] });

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
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/receipts` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','vadmin2'); s('password','void2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await sleep(500);

// 打开明细
await evaluate(`(() => { const b=[...document.querySelectorAll('#receipt-table [data-action="view-receipt"]')].find(x=>x.dataset.id===${JSON.stringify(receipt.id)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const modalText = await evaluate(`document.querySelector('.modal').innerText`);
assert(modalText.includes('核销明细'), `明细弹窗应显示核销明细：${modalText.slice(0, 120)}`);
assert(modalText.includes(sale.no), '应显示核销的销售单号');
results.push('收款单明细可查看核销记录');

// 撤销核销
await evaluate(`document.querySelector('[data-action="void-receipt-allocation"]').click()`);
await sleep(400);
await evaluate(`(() => { const btns=[...document.querySelectorAll('.modal-foot button')]; const ok=btns.find(b=>/撤销/.test(b.textContent)); if(ok) ok.click(); return true })()`);
await sleep(1800);
const s = await stateOf();
const saleAfter = s.sales.find((x) => x.id === sale.id);
const receiptAfter = s.receipts.find((x) => x.id === receipt.id);
assert(saleAfter.received === 0, `撤销后已收应为 0，实际 ${saleAfter.received}`);
assert(receiptAfter.allocations.length === 0, '核销明细应清空');
assert(receiptAfter.amount === 300, '金额应保留为预收');
results.push('撤销单笔核销 → 金额回到预收');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n撤销核销验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
