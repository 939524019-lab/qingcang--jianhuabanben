/** 验证右键订单弹出菜单与退货入口。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '右键', username: 'ctxadmin', password: 'ctxmenu2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'ctxadmin', password: 'ctxmenu2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '右键礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `C${stamp}`, name: `右键客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', freight: 20, received: 200, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { trackingNo: 'SF72000001' } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','ctxadmin'); s('password','ctxmenu2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);

// 已发货行应有退货按钮
const hasRowBtn = await evaluate(`Boolean([...document.querySelectorAll('#sale-table [data-action="sale-status"][data-status="returned"]')].find(b=>b.dataset.id===${JSON.stringify(saleId)}))`);
assert(hasRowBtn, '已发货行应有退货按钮');
results.push('订单行有可见退货按钮');

// 右键弹出菜单
await evaluate(`(() => {
  const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.querySelector('[data-action="view-sale"]')?.dataset.id===${JSON.stringify(saleId)});
  const rect=row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+80,clientY:rect.top+20}));
  return true;
})()`);
await waitFor(`document.querySelector('#sale-context-menu')`);
const menuText = await evaluate(`document.querySelector('#sale-context-menu').innerText`);
assert(menuText.includes('退货'), `右键菜单应有退货：${menuText}`);
assert(menuText.includes('查看详情'), '右键菜单应有查看详情');
results.push('右键订单弹出退货入口');

// 点击菜单里的退货
await evaluate(`document.querySelector('#sale-context-menu [data-action="sale-status"][data-status="returned"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
const modalText = await evaluate(`document.querySelector('#sale-status-form').innerText`);
assert(modalText.includes('退款金额'), '应打开退货弹窗');
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(2000);
const s = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const sale = s.sales.find((x) => x.id === saleId);
assert(sale.status === 'returned', `订单应为已退货，实际 ${sale.status}`);
const receipt = s.receipts.find((x) => x.customerId === cust && !x.cancelledAt);
assert(receipt.refunds.length === 1 && receipt.refunds[0].amount === 200, '右键退货应自动退款 200');
results.push('右键退货 → 自动退款并扣减余额');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n右键退货验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
