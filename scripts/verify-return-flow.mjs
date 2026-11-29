/** 验证：核销明细时间/操作人、已发货退货转预收。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '退货', username: 'radmin3', password: 'return2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'radmin3', password: 'return2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '退货礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `R${stamp}`, name: `退货客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', received: 300, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;
// 推到已发货
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF77770001' } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','radmin3'); s('password','return2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 1. 收款单明细显示时间与操作人
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await evaluate(`(() => { const b=document.querySelector('#receipt-table [data-action="view-receipt"]'); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const detail = await evaluate(`document.querySelector('.modal').innerText`);
assert(/\d{4}-\d{2}-\d{2}/.test(detail), `明细应显示时间：${detail.slice(0, 160)}`);
assert(detail.includes('radmin3') || detail.includes('退货'), '明细应显示操作人');
results.push('核销明细显示时间与操作人');

// 2. 已发货订单退货
await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const hasReturn = await evaluate(`Boolean(document.querySelector('[data-action="sale-status"][data-status="returned"]'))`);
assert(hasReturn, '已发货订单应有「退货」按钮');
await evaluate(`document.querySelector('[data-action="sale-status"][data-status="returned"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
const warnText = await evaluate(`document.querySelector('#sale-status-form').innerText`);
assert(warnText.includes('预收余额'), '退货弹窗应提示转预收');
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
const s = await stateOf();
const after = s.sales.find((x) => x.id === saleId);
assert(after.status === 'returned', `状态应为已退货，实际 ${after.status}`);
assert(after.received === 0, `退货后已收应为 0，实际 ${after.received}`);
const receipt = s.receipts.find((r) => r.customerId === cust && !r.cancelledAt);
assert(receipt && receipt.allocations.length === 0 && receipt.amount === 300, '款项应转预收');
results.push('已发货订单退货 → 已收转预收');

// 3. 报表剔除退货单
await evaluate(`location.hash='#/reports'`);
await waitFor(`document.querySelector('.kpi-strip')`);
await sleep(500);
const kpi = await evaluate(`document.querySelector('.kpi-strip').innerText`);
const salesAmountText = kpi.split('\n')[1] || '';
assert(!salesAmountText.includes('600'), `退货单不应计入销售额：${kpi}`);
results.push('报表不计入退货单');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n退货与明细验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();

