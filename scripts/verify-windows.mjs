/** 验证页内多窗口：销售开单页同时开客户/供应商窗口、可拖动、Esc 关闭。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '窗口', username: 'wnadmin', password: 'window2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'wnadmin', password: 'window2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '窗口礼盒', costPrice: 100, salePrice: 200 } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '窗口供应商', contact: '甲' } });
st = (await api.req('/api/state')).d.state;
await act('customer.create', { input: { code: `W${stamp}`, name: `窗口客户${stamp}`, contact: '乙', phone: '13800009999' } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','wnadmin'); s('password','window2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 进入新建销售单
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
await sleep(400);

// 打开客户窗口
await evaluate(`document.querySelector('[data-action="toggle-quick-menu"]').click()`);
await waitFor(`!document.querySelector('#quick-menu').hidden`);
await evaluate(`document.querySelector('[data-action="open-quick"][data-kind="customers"]').click()`);
await waitFor(`document.querySelector('#app-window-quick-customers')`);
// 再开供应商窗口
await evaluate(`document.querySelector('[data-action="toggle-quick-menu"]').click()`);
await evaluate(`document.querySelector('[data-action="open-quick"][data-kind="suppliers"]').click()`);
await waitFor(`document.querySelector('#app-window-quick-suppliers')`);
const winCount = await evaluate(`document.querySelectorAll('.app-window').length`);
assert(winCount === 2, `应同时存在 2 个窗口，实际 ${winCount}`);
assert(await evaluate(`Boolean(document.querySelector('#sale-form'))`), '销售开单页应保持打开');
results.push('开单页同时打开客户+供应商两个窗口');

// 搜索过滤
await evaluate(`(() => { const w=document.querySelector('#app-window-quick-customers'); const i=w.querySelector('.quick-search'); i.value=${JSON.stringify(`窗口客户${stamp}`)}; i.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const rows = await evaluate(`document.querySelectorAll('#app-window-quick-customers .quick-row').length`);
assert(rows >= 1, `客户窗口搜索应命中，实际 ${rows}`);
results.push('窗口内搜索可用');

// 拖动窗口
const before = await evaluate(`(() => { const el=document.querySelector('#app-window-quick-customers'); const r=el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; })()`);
await evaluate(`(() => {
  const el=document.querySelector('#app-window-quick-customers');
  const head=el.querySelector('.app-window-head');
  const r=head.getBoundingClientRect();
  head.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1,clientX:r.left+40,clientY:r.top+10}));
  head.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:1,clientX:r.left-60,clientY:r.top+60}));
  head.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1}));
  return true;
})()`);
await sleep(300);
const after = await evaluate(`(() => { const el=document.querySelector('#app-window-quick-customers'); const r=el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; })()`);
assert(after.x < before.x - 20, `窗口应被拖动：${before.x} → ${after.x}`);
results.push('窗口可拖动');

// Esc 关闭最上层窗口
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
await sleep(300);
const afterEsc = await evaluate(`document.querySelectorAll('.app-window').length`);
assert(afterEsc === 1, `Esc 应关闭最上层窗口，剩余 ${afterEsc}`);
results.push('Esc 关闭最上层窗口');

// 关闭按钮
await evaluate(`(() => { document.querySelectorAll('.app-window [data-action="close-app-window"]').forEach((b) => b.click()); return true })()`);
await sleep(200);
assert((await evaluate(`document.querySelectorAll('.app-window').length`)) === 0, '关闭按钮应清空窗口');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n多窗口验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();

