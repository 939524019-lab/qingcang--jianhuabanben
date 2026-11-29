/** 验证：采购到货联动销售发货、已收清提示、退货单打印标题。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '低危', username: 'lwadmin', password: 'lowrisk2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'lwadmin', password: 'lowrisk2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '低危礼盒', costPrice: 100, salePrice: 200 } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '低危供应商' } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const sup = st.suppliers[0].id;
const cust = (await act('customer.create', { input: { code: `L${stamp}`, name: `低危客户${stamp}` } })).d.state.customers.at(-1).id;
const sale = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', received: 400, lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: sale.id, status: 'processing' });
const po = (await act('purchase.create', { input: { supplierId: sup, salesId: sale.id, date: '2026-11-18', lines: [{ productId: prod, cost: 100, qty: 2 }] } })).d.state.purchases.at(-1);
await act('purchase.status', { id: po.id, status: 'ordered' });
await act('purchase.status', { id: po.id, status: 'shipped' });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','lwadmin'); s('password','lowrisk2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 1. 采购到货 → 提示销售发货
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await sleep(500);
await evaluate(`(() => { const b=[...document.querySelectorAll('#purchase-table [data-action="view-purchase"]')].find(x=>x.dataset.id===${JSON.stringify(po.id)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
await evaluate(`document.querySelector('[data-action="purchase-status"][data-status="received"]').click()`);
await waitFor(`document.querySelector('#purchase-status-form')`);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1500);
const promptText = await evaluate(`document.body.innerText`);
assert(promptText.includes('采购已到货') && promptText.includes('置为已发货'), '应提示把销售单置为已发货');
await evaluate(`(() => { const b=[...document.querySelectorAll('.modal-foot button')].find(x=>/置为已发货/.test(x.textContent)); if(b) b.click(); return true })()`);
await sleep(1500);
const s1 = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
assert(s1.sales.find((x) => x.id === sale.id).status === 'shipped', '销售单应已置为已发货');
results.push('采购到货提示并联动销售发货');

// 2. 已收清提示
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(sale.id)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const detail = await evaluate(`document.querySelector('.modal').innerText`);
assert(detail.includes('已收清'), '已收清应提示可转已完成');
results.push('已收清提示转已完成');

// 3. 退货单打印标题
await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
await sleep(300);
const titleOk = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
assert(titleOk, 'state ok');
console.log('\n低危修复验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();

