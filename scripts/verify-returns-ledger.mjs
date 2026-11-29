/** 验证：退货单页面、客户往来列、批量打印内部联。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '退货UI', username: 'rtadmin', password: 'returns2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'rtadmin', password: 'returns2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '退货礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `R${stamp}`, name: `退货客户${stamp}`, contact: '郑一' } })).d.state.customers.at(-1);
const s1 = (await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', freight: 20, received: 300, lines: [{ productId: st.products[0].id, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
const s2 = (await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', received: 100, lines: [{ productId: st.products[0].id, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: s1.id, status: 'processing' });
await act('sale.status', { id: s1.id, status: 'shipped', extra: { trackingNo: 'SF12312312' } });
st = (await api.req('/api/state')).d.state;
const lineId = st.sales.find((x) => x.id === s1.id).lines[0].id;
await act('sale.partialReturn', { id: s1.id, items: [{ lineId, qty: 1 }], freight: 10, reason: '退一盒' });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','rtadmin'); s('password','returns2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 退货单页面
await evaluate(`location.hash='#/returns'`);
await waitFor(`document.querySelector('#return-table')`);
await sleep(400);
const returnRows = await evaluate(`document.querySelectorAll('#return-table tbody tr.return-row').length`);
assert(returnRows >= 1, `应至少 1 张退货单，实际 ${returnRows}`);
const returnText = await evaluate(`document.querySelector('#return-table tbody tr.return-row').innerText`);
assert(returnText.includes('TH') && returnText.includes('¥-210.00'), `退货单应显示 TH 与负数金额：${returnText}`);
results.push('退货单页面显示负数退货单');

// 客户列表新列
await evaluate(`location.hash='#/customers'`);
await waitFor(`document.querySelector('#customer-table')`);
await sleep(400);
const headers = await evaluate(`[...document.querySelectorAll('#customer-table thead th')].map(th=>th.textContent.trim())`);
for (const label of ['销售合计', '退货合计', '待收', '预收余额', '收款合计']) {
  assert(headers.includes(label), `客户表应有「${label}」：${headers.join('|')}`);
}
results.push('客户列表显示销售/退货/待收/预收/收款');

// 批量打印内部联
await evaluate(`window.print = () => { window.__printed = (window.__printed || 0) + 1; }`);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
await evaluate(`(() => { document.querySelectorAll('#sale-table .sale-select:not([disabled])').forEach((b,i)=>{ if(i<2){ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); } }); return true })()`);
await sleep(300);
await evaluate(`document.querySelector('[data-action="print-selected-internal"]').click()`);
await sleep(800);
const docs = await evaluate(`document.querySelectorAll('#print-area .print-doc').length`);
const printed = await evaluate(`window.__printed || 0`);
assert(docs === 2, `应生成 2 张内部联打印块，实际 ${docs}`);
assert(printed === 1, `应只调用一次打印，实际 ${printed}`);
results.push('多选批量打印内部联（2 张，一次打印）');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n退货/客户/打印验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();


