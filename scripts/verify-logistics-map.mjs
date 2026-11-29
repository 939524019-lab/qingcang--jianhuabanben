/** 验证批量物流「单号 ↔ 单据」对照确认。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '映射', username: 'mapadmin', password: 'map2026x' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'mapadmin', password: 'map2026x' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '映射礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `M${stamp}`, name: `映射客户${stamp}` } })).d.state.customers.at(-1).id;
for (const q of [1, 2]) await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: q }] } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','mapadmin'); s('password','map2026x'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);
await evaluate(`(() => {
  const boxes=[...document.querySelectorAll('#sale-table .sale-select:not([disabled])')].slice(0,2);
  boxes.forEach(b=>{ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); });
  document.querySelector('[data-action="sale-batch-logistics"]').click();
  return true;
})()`);
await waitFor(`document.querySelector('#sale-batch-logistics')`);
await evaluate(`(() => { document.querySelector('#logi-paste').value='SF11112222\\nJD33334444'; document.querySelector('[data-action="distribute-logistics"]').click(); return true })()`);
await sleep(300);
const summary = await evaluate(`document.querySelector('#logi-map-summary')?.innerText || ''`);
assert(summary.includes('SF11112222') && summary.includes('→'), `应显示对照关系：${summary}`);
results.push('粘贴后显示单号↔单据对照');

// 未勾选确认 → 拦截
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(500);
const err = await evaluate(`document.querySelector('#sale-batch-logistics .form-error')?.textContent || ''`);
assert(err.includes('核对'), `未确认时应拦截：${err}`);
results.push('未勾选核对时禁止提交');

// 勾选后提交成功
await evaluate(`(() => { document.querySelector('#logi-map-confirm').checked=true; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(1800);
const state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const shipped = state.sales.filter((s) => s.trackingNo === 'SF11112222' || s.trackingNo === 'JD33334444');
assert(shipped.length === 2 && shipped.every((s) => s.status === 'shipped'), '核对后应写入并置为已发货');
results.push('核对后批量写入物流并置为已发货');

console.log('\n物流对照验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
