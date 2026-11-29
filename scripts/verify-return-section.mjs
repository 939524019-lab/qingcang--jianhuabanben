/** 验证销售单「退货信息」区块：货品总额 + 运费 = 商品总价，以及关联退款。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '退货区', username: 'rsadmin', password: 'returnsec2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'rsadmin', password: 'returnsec2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '退货区礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `R${stamp}`, name: `退货区客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', freight: 30, received: 300, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { trackingNo: 'SF70000001' } });
await act('sale.status', { id: saleId, status: 'returned', extra: { reason: '客户拒收' } });
await act('receipt.refund', { customerId: cust, amount: 300, date: '2026-11-20', method: '微信', note: '退货退款', saleId });

const targets = await fetch(`${CDP}/json/list`).then((x) => x.json());
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
  }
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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','rsadmin'); s('password','returnsec2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);

// 退货单筛选
await evaluate(`document.querySelector('[data-action="preset-sale-filter"][data-preset="returned"]').click()`);
await sleep(500);
const rows = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden])').length`);
assert(rows >= 1, '退货单筛选应至少显示 1 行');
results.push('销售单可只看退货单');

// 详情退货信息
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const text = await evaluate(`document.querySelector('.modal').innerText`);
assert(text.includes('退货信息'), '详情应有退货信息区块');
assert(text.includes('货品总额') && text.includes('运费'), '应显示货品总额与运费');
assert(text.includes('商品总价'), '应显示商品总价');
assert(/货品总额\s*¥400\.00/.test(text.replace(/\n/g, ' ')), `货品总额应为 400：${text.slice(0, 200)}`);
assert(text.includes('¥430.00'), '商品总价应为 430（400 + 30）');
assert(text.includes('¥300.00') && text.includes('已退款'), '应显示已退款 300');
assert(text.includes('TK'), '应显示关联退款单号');
results.push('退货信息显示 货品+运费=商品总价、关联退款');

console.log('\n退货分区验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
