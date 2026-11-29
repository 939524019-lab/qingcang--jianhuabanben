/** 验证 4 状态、批量填物流、采购运费扣减。 */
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

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '状态', username: 'sadmin', password: 'status2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'sadmin', password: 'status2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.customers.length) await act('customer.create', { input: { code: 'C001', name: '物流客户' } });
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '物流礼盒', costPrice: 100, salePrice: 200 } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '物流供应商' } });
st = (await api.req('/api/state')).d.state;
const cust = st.customers[0].id;
const prod = st.products[0].id;
const sup = st.suppliers[0].id;
const ids = [];
for (const qty of [1, 2]) {
  const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty }] } });
  ids.push(created.d.state.sales.at(-1).id);
}
await act('purchase.create', { input: { supplierId: sup, date: '2026-11-18', freight: 45, lines: [{ productId: prod, cost: 100, qty: 2 }] } });

// 浏览器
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

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','sadmin'); s('password','status2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 1. 状态筛选只有 4 个业务状态
const options = await evaluate(`[...document.querySelectorAll('[data-filter-key="status"] option')].map(o=>o.textContent).join('|')`);
['待确认', '处理中', '已发货', '已完成', '已取消'].forEach((label) => assert(options.includes(label), `状态筛选缺少 ${label}：${options}`));
assert(!options.includes('采购中') && !options.includes('待发货'), `不应再有旧状态：${options}`);
results.push('状态已合并为 待确认/处理中/已发货/已完成');

// 2. 勾选两张单，批量填物流
await evaluate(`(() => {
  const boxes=[...document.querySelectorAll('#sale-table .sale-select:not([disabled])')].slice(0,2);
  boxes.forEach(b=>{ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); });
  return boxes.length;
})()`);
await sleep(300);
await evaluate(`document.querySelector('[data-action="sale-batch-logistics"]').click()`);
await waitFor(`document.querySelector('#sale-batch-logistics')`);
await evaluate(`(() => { const t=document.querySelector('#logi-paste'); t.value='SF1000001\\nJD2000002'; return true })()`);
await evaluate(`document.querySelector('[data-action="distribute-logistics"]').click()`);
await sleep(300);
const filled = await evaluate(`[...document.querySelectorAll('.logi-tracking')].map(i=>i.value).join(',')`);
assert(filled.includes('SF1000001') && filled.includes('JD2000002'), `单号未填入：${filled}`);
const companies = await evaluate(`[...document.querySelectorAll('.logi-company')].map(i=>i.value).join(',')`);
assert(companies.includes('顺丰') && companies.includes('京东'), `快递公司未识别：${companies}`);
results.push('粘贴单号自动识别快递公司');

await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
const after = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>JSON.stringify(d.state.sales.map(s=>({no:s.no,st:s.status,tr:s.trackingNo,co:s.shippingCompany}))))`);
const sales = JSON.parse(after);
assert(sales.every((s) => s.st === 'shipped'), `状态应全部变为已发货：${after}`);
assert(sales.some((s) => s.tr === 'SF1000001') && sales.some((s) => s.tr === 'JD2000002'), `单号未保存：${after}`);
results.push('批量填物流后自动置为已发货');

// 3. 列表显示物流
const listText = await evaluate(`document.querySelector('#sale-table').innerText`);
assert(listText.includes('SF1000001'), '列表应显示物流单号');
results.push('列表显示物流单号');

// 4. 报表扣除采购运费
await evaluate(`location.hash='#/reports'`);
await waitFor(`document.querySelector('.kpi-strip')`);
await sleep(400);
const kpi = await evaluate(`document.querySelector('.kpi-strip').innerText`);
assert(kpi.includes('采购运费'), `报表应显示采购运费：${kpi}`);
assert(kpi.includes('已扣采购运费'), `毛利应说明已扣运费：${kpi}`);
results.push('报表展示采购运费并从毛利扣除');

// 5. 工作台毛利说明
await evaluate(`location.hash='#/dashboard'`);
await waitFor(`document.querySelector('.stat-grid')`);
await sleep(400);
const dash = await evaluate(`document.querySelector('.stat-grid').innerText`);
assert(dash.includes('已扣采购运费'), `工作台毛利应说明扣运费：${dash}`);
results.push('工作台毛利注明已扣采购运费');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n状态与物流验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
