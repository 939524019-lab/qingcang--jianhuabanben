/** 验证删除影响弹窗、批量删除（销售/采购）、收款单删除入口。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '删除', username: 'dladmin', password: 'del2026xx' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'dladmin', password: 'del2026xx' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '删除礼盒', costPrice: 100, salePrice: 200 } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '删除供应商' } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `D${stamp}`, name: `删除客户${stamp}` } })).d.state.customers.at(-1);
const mk = async () => (await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', lines: [{ productId: st.products[0].id, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
const s1 = await mk();
await act('sale.payment', { id: s1.id, amount: 100, date: '2026-11-19', method: '微信' });
const s2 = await mk();
const s3 = await mk();
const po = (await act('purchase.create', { input: { supplierId: st.suppliers[0].id, date: '2026-11-19', lines: [{ productId: st.products[0].id, cost: 100, qty: 1 }] } })).d.state.purchases.at(-1);
const receiptId = (await api.req('/api/state')).d.state.receipts.at(-1).id;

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
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','dladmin'); s('password','del2026xx'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 右键删除有收款的销售单：影响弹窗
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);
await evaluate(`(() => {
  const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.dataset.id===${JSON.stringify(s1.id)});
  const rect=row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+60,clientY:rect.top+20}));
  return true;
})()`);
await waitFor(`document.querySelector('#sale-context-menu')`);
await evaluate(`[...document.querySelectorAll('#sale-context-menu button')].find(b=>b.textContent.includes('删除')).click()`);
await waitFor(`document.querySelector('.modal')`);
const text = await evaluate(`document.querySelector('.modal-body').innerText`);
assert(text.includes('转为客户预收') && text.includes('100.00'), `删除弹窗应显示转预收影响：${text}`);
await evaluate(`document.querySelector('.modal-foot [data-action="run-confirm"]').click()`);
await sleep(900);
const gone = await evaluate(`![...document.querySelectorAll('#sale-table tbody tr.sale-row')].some(r=>r.dataset.id===${JSON.stringify(s1.id)})`);
assert(gone, '确认后销售单应删除');
results.push('销售单右键删除显示影响并可删');

// 批量删除两张销售单
await sleep(500);
await evaluate(`(() => { [...document.querySelectorAll('#sale-table .sale-select:not([disabled])')].forEach((b)=>{b.checked=true;b.dispatchEvent(new Event('change',{bubbles:true}))}); return true })()`);
await sleep(300);
await evaluate(`document.querySelector('[data-action="sale-batch-delete"]').click()`);
await waitFor(`document.querySelector('.modal')`);
const batchText = await evaluate(`document.querySelector('.modal-body').innerText`);
assert(batchText.includes('批量删除') || batchText.includes('销售单'), `批量删除应有确认：${batchText}`);
await evaluate(`document.querySelector('.modal-foot [data-action="run-confirm"]').click()`);
await sleep(900);
const left = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row').length`);
assert(left === 0, `批量删除后应无销售单，剩 ${left}`);
results.push('多选批量删除销售单');

// 采购单批量删除
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await sleep(500);
await evaluate(`(() => { const b=document.querySelector('.purchase-select'); b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await waitFor(`!document.querySelector('#purchase-batch-bar').hidden`);
await evaluate(`document.querySelector('[data-action="purchase-batch-delete"]').click()`);
await waitFor(`document.querySelector('.modal')`);
await evaluate(`document.querySelector('.modal-foot [data-action="run-confirm"]').click()`);
await sleep(900);
const pos = await evaluate(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length`);
assert(pos === 0, `采购单应删除，剩 ${pos}`);
results.push('采购单勾选批量删除');

// 收款单删除入口与影响
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await sleep(500);
await evaluate(`document.querySelector('[data-action="delete-receipt"]').click()`);
await waitFor(`document.querySelector('.modal')`);
const rt = await evaluate(`document.querySelector('.modal-body').innerText`);
assert(rt.includes('待收增加'), `收款单删除应显示待收影响：${rt}`);
await evaluate(`document.querySelector('.modal-foot [data-action="close-modal"]')?.click()`);
results.push('收款单删除显示账务影响');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n删除联动验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
