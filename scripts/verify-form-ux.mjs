/** 验证开单页客户/商品搜索、自动合并、批量改状态、表头排序、运费列、识别纠错。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '表单', username: 'fadmin', password: 'formux2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'fadmin', password: 'formux2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '坚果礼盒A', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
await act('product.create', { input: { code: 'P002', name: '坚果礼盒B', costPrice: 120, salePrice: 260 } });
const custA = (await act('customer.create', { input: { code: `A${stamp}`, name: `杭州张记${stamp}` } })).d.state.customers.at(-1);
await act('customer.create', { input: { code: `B${stamp}`, name: `宁波李记${stamp}` } });
for (const qty of [1, 2]) {
  await act('sale.create', { input: { customerId: custA.id, date: '2026-11-18', lines: [{ productId: st.products[0].id, price: 200, qty }] } });
}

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','fadmin'); s('password','formux2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 开单页
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
await sleep(400);

// 客户搜索
await evaluate(`(() => { const i=document.querySelector('#sale-customer-search'); i.value=${JSON.stringify(`杭州`)}; i.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const custItems = await evaluate(`[...document.querySelectorAll('#sale-customer-list .combo-item')].map(b=>b.innerText).join('|')`);
assert(custItems.includes('杭州张记'), `客户搜索应匹配：${custItems}`);
await evaluate(`document.querySelector('#sale-customer-list .combo-item').click()`);
await sleep(200);
const custValue = await evaluate(`document.querySelector('#sale-customer').value`);
assert(custValue, '选择客户后应写入隐藏字段');
results.push('客户可关键字搜索并选中');

// 商品搜索 + 自动合并
await evaluate(`(() => { const i=document.querySelector('#sale-product-search'); i.value='坚果'; i.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const prodItems = await evaluate(`[...document.querySelectorAll('#sale-product-list .combo-item')].map(b=>b.innerText).join('|')`);
assert(prodItems.includes('坚果礼盒A'), `商品搜索应匹配：${prodItems}`);
await evaluate(`(() => { const items=[...document.querySelectorAll('#sale-product-list .combo-item')]; items.find(b=>b.innerText.includes('坚果礼盒A')).click(); return true })()`);
await sleep(300);
await evaluate(`(() => { const i=document.querySelector('#sale-product-search'); i.value='坚果礼盒A'; i.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
await evaluate(`(() => { const items=[...document.querySelectorAll('#sale-product-list .combo-item')]; items.find(b=>b.innerText.includes('坚果礼盒A')).click(); return true })()`);
await sleep(300);
const lineCount = await evaluate(`document.querySelectorAll('#sale-lines tr').length`);
const qtyVal = await evaluate(`document.querySelector('#sale-lines .sale-line-qty').value`);
assert(lineCount === 1, `同商品应合并为 1 行，实际 ${lineCount}`);
assert(Number(qtyVal) === 2, `数量应合并为 2，实际 ${qtyVal}`);
results.push('商品搜索点选 + 同商品自动合并');

// 识别纠错
await evaluate(`(() => { const t=document.querySelector('#sale-parse-text'); t.value='13800001111222 张三 杭州'; t.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-action="parse-receiver"]').click(); return true })()`);
await sleep(500);
const parsePanel = await evaluate(`document.querySelector('#sale-parse-result')?.innerText || ''`);
assert(parsePanel.includes('多余数字') || parsePanel.includes('地址可能不完整'), `应显示纠错提示：${parsePanel}`);
const phoneVal = await evaluate(`document.querySelector('#sale-phone').value`);
assert(phoneVal === '13800001111', `应纠正为 11 位手机号，实际 ${phoneVal}`);
results.push('识别纠错：手机号提取 + 地址不完整提示');

// 表头排序 + 运费列
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
const hasFreightCol = await evaluate(`[...document.querySelectorAll('#sale-table thead th')].some(th=>th.textContent.trim()==='运费')`);
assert(hasFreightCol, '表头应有运费列');
await evaluate(`document.querySelector('#sale-table thead th[data-sort="amount"]').click()`);
await sleep(300);
const firstAmount = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row')?.dataset.amount`);
const allAmounts = await evaluate(`[...document.querySelectorAll('#sale-table tbody tr.sale-row')].map(r=>Number(r.dataset.amount))`);
assert(Number(firstAmount) === Math.min(...allAmounts), `升序第一行应最小：${allAmounts}`);
results.push('表头可排序 + 运费列');

// 批量改状态
await evaluate(`(() => { document.querySelectorAll('#sale-table .sale-select:not([disabled])').forEach((b,i)=>{ if(i<2){ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); } }); return true })()`);
await sleep(300);
await evaluate(`document.querySelector('[data-action="sale-batch-status"]').click()`);
await waitFor(`document.querySelector('#sale-batch-status')`);
await evaluate(`(() => { const f=document.querySelector('#sale-batch-status'); f.querySelector('[name="status"]').value='shipped'; f.querySelector('[name="trackingNo"]').value='SF99001122'; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(1800);
const s2 = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const shippedCount = s2.sales.filter((x) => x.trackingNo === 'SF99001122' && x.status === 'shipped').length;
assert(shippedCount === 2, `批量改状态应影响 2 张，实际 ${shippedCount}`);
results.push('批量改状态（带物流单号，确认弹窗）');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n开单/批量/排序验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
