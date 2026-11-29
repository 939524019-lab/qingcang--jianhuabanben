/** 验证销售列表服务端分页开关。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '分页UI', username: 'puadmin', password: 'pageui2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'puadmin', password: 'pageui2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '分页UI礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `U${stamp}`, name: `分页UI客户${stamp}` } })).d.state.customers.at(-1).id;
for (let i = 0; i < 60; i += 1) {
  await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 1 }] } });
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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','puadmin'); s('password','pageui2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 本地模式：60 行都在 DOM
const localRows = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row').length`);
assert(localRows === 60, `本地模式应有 60 行，实际 ${localRows}`);
results.push('默认本地分页：60 行全渲染');

// 开启服务端分页
await evaluate(`document.querySelector('[data-action="toggle-server-paging"]').click()`);
await sleep(1500);
await waitFor(`document.querySelectorAll('#sale-table tbody tr.sale-row').length === 50`, 8000);
const page1Rows = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row').length`);
const pagerText = await evaluate(`document.querySelector('#sale-table-pager').innerText`);
assert(page1Rows === 50, `第 1 页应 50 行，实际 ${page1Rows}`);
assert(pagerText.includes('第 1/2 页'), `分页信息不对：${pagerText}`);
results.push('服务端分页：第 1 页 50 行、共 2 页');

// 下一页
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table-pager [data-action="server-page"]')].find(x=>x.textContent.includes('下一页')); b.click(); return true })()`);
await sleep(1200);
await waitFor(`document.querySelectorAll('#sale-table tbody tr.sale-row').length === 10`, 8000);
const page2Rows = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row').length`);
assert(page2Rows === 10, `第 2 页应 10 行，实际 ${page2Rows}`);
results.push('翻页正常：第 2 页 10 行');

// 关键词筛选（服务端）
await evaluate(`(() => { const el=document.querySelector('[data-filter-key="keyword"]'); el.value=${JSON.stringify(`分页UI客户${stamp}`)}; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(1200);
const filtered = await evaluate(`document.querySelector('#sale-count').textContent`);
assert(filtered.includes('60'), `筛选后应 60 张：${filtered}`);
results.push('筛选走服务端并更新总数');

console.log('\n服务端分页验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();
