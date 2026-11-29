/** 验证：销售单退货时自动退款，收款单与客户余额同步扣减。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '退货退款', username: 'rradmin', password: 'returnrefund2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'rradmin', password: 'returnrefund2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '退货退款礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `X${stamp}`, name: `退货退款客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', freight: 30, received: 300, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { trackingNo: 'SF71000001' } });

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

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','rradmin'); s('password','returnrefund2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
await evaluate(`document.querySelector('[data-action="sale-status"][data-status="returned"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
const formText = await evaluate(`document.querySelector('#sale-status-form').innerText`);
assert(formText.includes('退款金额'), '退货弹窗应有退款金额');
const defaultAmount = await evaluate(`document.querySelector('#sale-status-form [name="refundAmount"]').value`);
assert(Number(defaultAmount) === 300, `默认退款额应为已收 300，实际 ${defaultAmount}`);
results.push('退货弹窗默认退全额已收款');

await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(2000);
const s = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const sale = s.sales.find((x) => x.id === saleId);
const receipt = s.receipts.find((x) => x.customerId === cust && !x.cancelledAt);
assert(sale.status === 'returned', '订单应为已退货');
assert(sale.received === 0, '退货后已收归 0');
assert(receipt.refunds.length === 1 && receipt.refunds[0].amount === 300, `应自动生成 300 元退款：${JSON.stringify(receipt.refunds)}`);
assert(receipt.refunds[0].saleNo === sale.no, '退款应关联本单');
const balance = receipt.amount - receipt.allocations.reduce((a, b) => a + b.amount, 0) - receipt.refunds.reduce((a, b) => a + b.amount, 0);
assert(balance === 0, `客户余额应扣减到 0，实际 ${balance}`);
results.push('退货自动退款：收款单与客户余额同步扣减');

// 详情退货信息
await evaluate(`location.reload()`);
await sleep(2000);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const detail = await evaluate(`document.querySelector('.modal').innerText`);
assert(detail.includes('¥430.00'), '详情应显示商品总价 430');
assert(/-¥300\.00/.test(detail), '详情应显示已退款 300');
assert(detail.includes('TK'), '详情应显示退款单号');
results.push('退货信息显示商品总价与关联退款');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n退货即退款验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();

