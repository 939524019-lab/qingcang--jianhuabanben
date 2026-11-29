/** 验证：服务端分页接口 + 退款撤销。 */
const APP = 'http://127.0.0.1:4176';
const CDP = 'http://127.0.0.1:9223';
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '分页', username: 'padmin2', password: 'page2026x' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'padmin2', password: 'page2026x' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '分页礼盒', costPrice: 100, salePrice: 200 } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '分页供应商' } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const sup = st.suppliers[0].id;
const cust = (await act('customer.create', { input: { code: `G${stamp}`, name: `分页客户${stamp}` } })).d.state.customers.at(-1).id;
for (const qty of [1, 2, 3]) {
  await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty }] } });
}
await act('purchase.create', { input: { supplierId: sup, date: '2026-11-18', lines: [{ productId: prod, cost: 100, qty: 2 }] } });
await act('receipt.create', { customerId: cust, amount: 500, date: '2026-11-10', method: '微信' });
await act('receipt.refund', { customerId: cust, amount: 100, date: '2026-11-20', method: '微信', note: '测试退款' });

// 1. 服务端分页接口
let page = await api.req(`/api/sales/page?page=1&size=2&q=${encodeURIComponent(`分页客户${stamp}`)}`);
assert(page.s === 200, '分页接口应 200');
assert(page.d.total === 3 && page.d.pages === 2 && page.d.rows.length === 2, `分页数据不对：${JSON.stringify({ total: page.d.total, pages: page.d.pages, rows: page.d.rows.length })}`);
assert(page.d.sums.amount === 1200, `合计应为 1200，实际 ${page.d.sums.amount}`);
const page2 = await api.req(`/api/sales/page?page=2&size=2&q=${encodeURIComponent(`分页客户${stamp}`)}`);
assert(page2.d.rows.length === 1, '第 2 页应 1 条');
console.log('✓ 销售单服务端分页（总数/页数/合计/分页内容）');

const pq = await api.req(`/api/purchases/page?page=1&size=10`);
assert(pq.s === 200 && pq.d.total >= 1 && pq.d.rows.length >= 1, '采购分页接口应返回数据');
console.log('✓ 采购单服务端分页');

// 2. 退款撤销（UI）
const targets = await fetch(`${CDP}/json/list`).then((x) => x.json());
const browser = targets.find((t) => t.type === 'page');
const ws = new WebSocket(browser.webSocketDebuggerUrl);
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

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/receipts` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','padmin2'); s('password','page2026x'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#refund-table')`);
await sleep(400);
const before = await evaluate(`document.querySelector('#refund-table').innerText`);
assert(before.includes('TK'), '退款列表应有退款单号');
await evaluate(`document.querySelector('#refund-table [data-action="void-refund"]').click()`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('.modal-foot button')].find(x=>/撤销/.test(x.textContent)); if(b) b.click(); return true })()`);
await sleep(1600);
const state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const receipt = state.receipts.find((x) => x.customerId === cust);
assert(receipt.refunds.length === 0, '退款应已撤销');
const remaining = receipt.amount - receipt.allocations.reduce((a, b) => a + b.amount, 0);
assert(remaining === 500, `撤销后退款余额应恢复 500，实际 ${remaining}`);
console.log('✓ 退款可撤销（金额回到预收）');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n分页与退款撤销验证通过');
ws.close();

