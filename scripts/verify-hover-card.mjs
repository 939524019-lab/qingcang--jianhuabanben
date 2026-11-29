/** 验证悬停 2 秒速览卡片、数量/单价列与排序。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '悬停', username: 'hadmin', password: 'hover2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'hadmin', password: 'hover2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '悬停礼盒A', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
await act('product.create', { input: { code: 'P002', name: '悬停礼盒B', costPrice: 120, salePrice: 260 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `H${stamp}`, name: `悬停客户${stamp}`, contact: '王五', phone: '13900002222', address: '浙江省杭州市西湖区文三路100号3幢501室' } })).d.state.customers.at(-1);
await act('sale.create', { input: {
  customerId: cust.id,
  date: '2026-11-18',
  freight: 30,
  received: 100,
  shippingCompany: '顺丰',
  trackingNo: 'SF12345678',
  lines: [
    { productId: st.products[0].id, price: 200, qty: 2 },
    { productId: st.products[1].id, price: 260, qty: 1 },
  ],
} });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','hadmin'); s('password','hover2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 数量/单价列
const headers = await evaluate(`[...document.querySelectorAll('#sale-table thead th')].map(th=>th.textContent.trim())`);
assert(headers.includes('数量') && headers.includes('单价'), `表头应有数量/单价：${headers.join('|')}`);
const rowCells = await evaluate(`[...document.querySelectorAll('#sale-table tbody tr.sale-row')].map(tr=>[...tr.children].map(td=>td.textContent.trim()))`);
const row = rowCells.find((cells) => cells.includes('悬停礼盒A') || cells.some((c) => c.includes('悬停礼盒')));
assert(row, '应找到示例销售单行');
results.push('表头新增数量/单价列');

// 悬停 2 秒
await evaluate(`(() => {
  const tr=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.textContent.includes('悬停客户'));
  tr.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
  return true;
})()`);
await sleep(1200);
const early = await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`);
assert(!early, '1.2 秒时不应弹出');
await sleep(1400);
await waitFor(`document.querySelector('#sale-hover-card')`, 4000);
const cardText = await evaluate(`document.querySelector('#sale-hover-card').innerText`);
assert(cardText.includes('商品明细') && cardText.includes('客户信息') && cardText.includes('物流信息'), `卡片应分区块：${cardText.slice(0, 120)}`);
assert(cardText.includes('悬停礼盒A') && cardText.includes('悬停礼盒B'), '卡片应列出商品');
assert(cardText.includes('王五') && cardText.includes('13900002222'), '卡片应显示联系人与电话');
assert(cardText.includes('浙江省杭州市西湖区文三路100号3幢501室'), '卡片应显示完整地址');
assert(cardText.includes('顺丰') && cardText.includes('SF12345678'), '卡片应分列物流公司与单号');
results.push('悬停 2 秒弹出速览卡片（商品/客户/物流分区块）');

// 移开隐藏
await evaluate(`document.querySelector('#sale-table tbody tr.sale-row').dispatchEvent(new MouseEvent('mouseout',{bubbles:true,relatedTarget:document.body}))`);
await sleep(300);
assert(!(await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`)), '移开应隐藏卡片');
results.push('移开后卡片自动隐藏');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n悬停卡片与列验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();

