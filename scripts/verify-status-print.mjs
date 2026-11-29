/** 验证：右键退货/手动收货、批量打印客户联+内部联。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '流程', username: 'fladmin', password: 'flow2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'fladmin', password: 'flow2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '流程礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `F${stamp}`, name: `流程客户${stamp}` } })).d.state.customers.at(-1);
const pendingSale = (await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', lines: [{ productId: st.products[0].id, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
const shippedSale = (await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', lines: [{ productId: st.products[0].id, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: shippedSale.id, status: 'processing' });
await act('sale.status', { id: shippedSale.id, status: 'shipped', extra: { trackingNo: 'SF99887766', shippingCompany: '顺丰' } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','fladmin'); s('password','flow2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

const openMenu = async (saleId) => {
  await evaluate(`(() => {
    const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.dataset.id===${JSON.stringify(saleId)});
    const rect=row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+80,clientY:rect.top+20}));
    return true;
  })()`);
  await waitFor(`document.querySelector('#sale-context-menu')`);
  return evaluate(`[...document.querySelectorAll('#sale-context-menu button')].map(b=>b.textContent.trim())`);
};

const pendingMenu = await openMenu(pendingSale.id);
assert(pendingMenu.includes('整单退货（自动退款）') && pendingMenu.includes('部分退货（按件 / 运费）'), `待确认单右键应有退货：${pendingMenu.join('|')}`);
await evaluate(`document.querySelector('#sale-context-menu [data-action="close-modal"]')?.click()`);
await evaluate(`document.body.click()`);
await sleep(200);
const shippedMenu = await openMenu(shippedSale.id);
assert(shippedMenu.includes('手动确认收货（完成）'), `已发货单右键应有手动收货：${shippedMenu.join('|')}`);
results.push('右键菜单：待确认可退货、已发货可手动收货');

// 批量打印两种
await evaluate(`document.body.click()`);
await sleep(200);
await evaluate(`window.print = () => { window.__printed = (window.__printed || 0) + 1; }`);
await evaluate(`(() => { document.querySelectorAll('#sale-table .sale-select:not([disabled])').forEach((b,i)=>{ if(i<2){ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); } }); return true })()`);
await sleep(300);
await evaluate(`document.querySelector('[data-action="sale-batch-print"]').click()`);
await waitFor(`document.querySelector('#sale-batch-print')`);
const hasBoth = await evaluate(`document.querySelector('#sale-batch-print [name="mode"][value="both"]').checked`);
assert(hasBoth, '默认应选客户联+内部联');
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(800);
const docs = await evaluate(`document.querySelectorAll('#print-area .print-doc').length`);
const customerDocs = await evaluate(`document.querySelectorAll('#print-area .customer-doc').length`);
const internalDocs = await evaluate(`document.querySelectorAll('#print-area .internal-doc').length`);
assert(docs === 4, `2 张单应生成 4 页（客户联+内部联），实际 ${docs}`);
assert(customerDocs === 2 && internalDocs === 2, `客户联/内部联各 2 份，实际 ${customerDocs}/${internalDocs}`);
results.push('批量打印：客户联+内部联各 2 份');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n右键与批量打印验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
