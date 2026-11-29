/** 验证详情分列显示 + 悬停卡片可选中复制。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '详情', username: 'dadmin', password: 'detail2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'dadmin', password: 'detail2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '详情礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `D${stamp}`, name: `详情客户${stamp}`, contact: '赵六', phone: '13700003333', address: '江苏省南京市鼓楼区中山路88号' } })).d.state.customers.at(-1);
await act('sale.create', { input: {
  customerId: cust.id,
  date: '2026-11-18',
  freight: 30,
  shippingCompany: '中通',
  trackingNo: 'ZT99887766',
  lines: [{ productId: st.products[0].id, price: 200, qty: 2 }],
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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','dadmin'); s('password','detail2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
await evaluate(`document.querySelector('#sale-table tbody tr.sale-row [data-action="view-sale"]').click()`);
await waitFor(`document.querySelector('.modal')`);

// 详情分列
const infoRows = await evaluate(`[...document.querySelectorAll('.detail-info-grid .info-row')].map(r=>r.querySelector('span')?.textContent.trim())`);
for (const label of ['客户名称', '联系人', '联系电话', '物流公司', '收货地址', '物流单号']) {
  assert(infoRows.includes(label), `详情应有「${label}」独立一行：${infoRows.join('|')}`);
}
const gridText = await evaluate(`document.querySelector('.detail-info-grid').innerText`);
assert(gridText.includes('ZT99887766') && gridText.includes('江苏省南京市鼓楼区中山路88号'), '应显示物流单号与完整地址');
results.push('详情客户/联系人/电话/地址/物流公司/单号分列');

// 悬停卡片
await evaluate(`document.querySelector('[data-action="close-modal"]').click()`);
await sleep(300);
await evaluate(`(() => { const tr=document.querySelector('#sale-table tbody tr.sale-row'); tr.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); return true })()`);
await waitFor(`document.querySelector('#sale-hover-card')`, 5000);
const cardHasCopy = await evaluate(`document.querySelectorAll('#sale-hover-card [data-action="copy-value"]').length`);
assert(cardHasCopy >= 3, `卡片应有复制按钮，实际 ${cardHasCopy}`);
const selectable = await evaluate(`getComputedStyle(document.querySelector('#sale-hover-card')).userSelect`);
assert(selectable === 'text', `卡片文字应可选中，实际 ${selectable}`);
results.push('卡片文字可选中，地址/电话/单号可复制');

// 点击复制后卡片保留
await evaluate(`(() => { const btn=document.querySelector('#sale-hover-card [data-action="copy-value"]'); btn.click(); return true })()`);
await sleep(600);
const stillOpen = await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`);
assert(stillOpen, '点击复制后卡片应保留');
const toastText = await evaluate(`[...document.querySelectorAll('.toast')].map(t=>t.innerText).join('|')`);
assert(toastText.includes('复制'), `应出现复制结果提示：${toastText}`);
results.push('点击复制后卡片不消失');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n详情分列与卡片复制验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();

