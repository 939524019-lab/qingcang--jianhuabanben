/** 验证合并核销：多张预收 → 多张销售单。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '合并', username: 'madmin', password: 'merge2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'madmin', password: 'merge2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '合并礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `M${stamp}`, name: `合并客户${stamp}` } })).d.state.customers.at(-1).id;
const s1 = (await act('sale.create', { input: { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
const s2 = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
await act('receipt.create', { customerId: cust, amount: 150, date: '2026-11-10', method: '微信', note: '预收1' });
await act('receipt.create', { customerId: cust, amount: 250, date: '2026-11-12', method: '支付宝', note: '预收2' });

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
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','madmin'); s('password','merge2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 打开合并核销，选本客户
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('[data-action="merge-allocate"]')`);
await evaluate(`document.querySelector('[data-action="merge-allocate"]').click()`);
await waitFor(`document.querySelector('#merge-allocate-form')`);
await evaluate(`(() => {
  const sel=document.querySelector('#merge-customer');
  const opt=[...sel.options].find(o=>o.value===${JSON.stringify(cust)});
  if(!opt) return 'no-opt';
  sel.value=${JSON.stringify(cust)};
  sel.dispatchEvent(new Event('change',{bubbles:true}));
  return 'ok';
})()`).then((v) => assert(v === 'ok', '客户下拉里应有本客户'));
await sleep(400);
const balanceText = await evaluate(`document.querySelector('#merge-balance')?.textContent || ''`);
assert(balanceText.includes('400'), `可用余额应为 400：${balanceText}`);
results.push('合并核销显示客户预收余额');

// 自动分配并提交
await evaluate(`document.querySelector('[data-action="merge-auto"]').click()`);
await sleep(200);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
const s = await stateOf();
const a1 = s.sales.find((x) => x.id === s1.id);
const a2 = s.sales.find((x) => x.id === s2.id);
assert(a1.received === 200 && a2.received === 200, `核销后已收应为 200/200，实际 ${a1.received}/${a2.received}`);
const remaining = s.receipts.filter((r) => r.customerId === cust && !r.cancelledAt)
  .reduce((sum, r) => sum + r.amount - r.allocations.reduce((x, y) => x + y.amount, 0), 0);
assert(Math.abs(remaining) < 0.01, `预收余额应用完，剩余 ${remaining}`);
results.push('多张预收合并核销到多张销售单');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n合并核销验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();


