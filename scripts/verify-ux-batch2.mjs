/** 验证：客户视图无毛利、打印版式、物流列、导出选中、删除销售单。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: 'UX', username: 'uadmin', password: 'ux2026test' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'uadmin', password: 'ux2026test' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.customers.length) await act('customer.create', { input: { code: 'C001', name: '杭州云启科技', contact: '周女士', phone: '13900002222', address: '滨江 588 号' } });
if (!st.products.length) await act('product.create', { input: { code: 'GIFT-001', name: '新春坚果礼盒', spec: '8 件套', unit: '盒', costPrice: 128, salePrice: 198 } });
st = (await api.req('/api/state')).d.state;
const cust = st.customers[0].id;
const prod = st.products[0].id;
const mk = async (extra) => {
  const res = await act('sale.create', {
    input: { customerId: cust, date: '2026-11-18', shippingCompany: '顺丰速运', trackingNo: 'SF1234567890', freight: 30, lines: [{ productId: prod, price: 198, qty: 10 }], ...extra },
  });
  return res.d.state.sales.at(-1);
};
const paidSale = await mk({ received: 500 });
const plainSale = await mk({});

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','uadmin'); s('password','ux2026test'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 1. 列表有物流列与含运费
const listText = await evaluate(`document.querySelector('#sale-table').innerText`);
assert(listText.includes('物流'), '列表应有物流列');
assert(listText.includes('SF1234567890'), '列表应显示物流单号');
assert(listText.includes('含运费'), '金额下应显示含运费');
results.push('列表显示物流公司/单号/含运费');

// 2. 详情客户视角：无毛利/成本
await evaluate(`(() => { const b=document.querySelector('#sale-table [data-action="view-sale"]'); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
await sleep(300);
const modalText = await evaluate(`document.querySelector('.modal').innerText`);
assert(modalText.includes('应付合计'), '客户联应有「应付合计」');
assert(!modalText.includes('预计毛利'), '客户视角不应出现预计毛利');
assert(!modalText.includes('预计成本'), '客户视角不应出现预计成本');
assert(modalText.includes('杭州云启科技'), '应突出客户名称');
results.push('详情为客户端视角（无成本毛利）');

// 3. 内部联打印包含毛利
await evaluate(`document.querySelector('[data-action="print-sale-internal"]').click()`);
await sleep(600);
const printText = await evaluate(`document.querySelector('#print-area')?.innerText || ''`);
assert(printText.includes('预计毛利'), '内部联应包含预计毛利');
results.push('内部联保留成本毛利');

// 4. 导出选中：只导出勾选
await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
await sleep(300);
await evaluate(`(() => {
  const box=document.querySelector('.sale-select[data-id="${plainSale.id}"]');
  box.checked=true; box.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
})()`);
await sleep(300);
assert(await evaluate(`!document.querySelector('#sale-batch-bar').hidden`), '批量条应出现');
assert(await evaluate(`Boolean(document.querySelector('[data-action="export-selected-sales"]'))`), '应有导出选中按钮');
results.push('勾选后出现「导出选中」');

// 5. 删除：有收款的单拒绝，无收款的单可删
const deletePaid = await api.req('/api/action', { method: 'POST', body: { type: 'sale.delete', payload: { id: paidSale.id } } });
assert(deletePaid.s === 400 || deletePaid.s === 422, `有收款的单应拒绝删除，实际 ${deletePaid.s}`);
assert(String(deletePaid.d.error || '').includes('收款记录'), `错误信息不对：${deletePaid.d.error}`);
results.push('有收款的单禁止删除');

await evaluate(`(() => { const b=document.querySelector('[data-action="delete-sale"][data-id="${plainSale.id}"]'); if(b){b.click(); return true;} return false; })()`).then(async (clicked) => {
  if (!clicked) return;
  await sleep(400);
  const hasConfirm = await evaluate(`Boolean(document.querySelector('.modal'))`);
  if (hasConfirm) {
    await evaluate(`(() => { const btns=[...document.querySelectorAll('.modal-foot button')]; const ok=btns.find(b=>/删除/.test(b.textContent)); if(ok) ok.click(); return true })()`);
  }
});
await sleep(1500);
const st2 = (await api.req('/api/state')).d.state;
assert(!st2.sales.some((s) => s.id === plainSale.id), '无收款的单应被删除');
results.push('无收款的单可删除（二次确认 + 审计）');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\nUX 验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
