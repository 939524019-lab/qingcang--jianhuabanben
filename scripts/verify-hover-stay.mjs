/** 验证鼠标真实移动到卡片上不消失。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '悬停2', username: 'h2admin', password: 'hover2_2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'h2admin', password: 'hover2_2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '悬停2礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `H2${stamp}`, name: `悬停2客户${stamp}`, contact: '钱七', phone: '13600004444', address: '浙江省杭州市余杭区文一西路100号' } })).d.state.customers.at(-1);
await act('sale.create', { input: {
  customerId: cust.id,
  date: '2026-11-18',
  freight: 20,
  shippingCompany: '顺丰',
  trackingNo: 'SF55556666',
  lines: [{ productId: st.products[0].id, price: 200, qty: 3 }],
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
async function moveMouse(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','h2admin'); s('password','hover2_2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);

const rowRect = await evaluate(`(() => { const tr=document.querySelector('#sale-table tbody tr.sale-row'); const r=tr.getBoundingClientRect(); return { x: Math.round(r.left+120), y: Math.round(r.top+r.height/2) }; })()`);
await moveMouse(rowRect.x, rowRect.y);
await sleep(2300);
assert(await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`), '悬停 2 秒后应出现卡片');

const cardRect = await evaluate(`(() => { const c=document.querySelector('#sale-hover-card').getBoundingClientRect(); return { x: Math.round(c.left+c.width/2), y: Math.round(c.top+c.height/2) }; })()`);
// 模拟真实鼠标移动：分几步移到卡片上
const steps = 6;
for (let i = 1; i <= steps; i += 1) {
  await moveMouse(Math.round(rowRect.x + ((cardRect.x - rowRect.x) * i) / steps), Math.round(rowRect.y + ((cardRect.y - rowRect.y) * i) / steps));
  await sleep(120);
}
await sleep(1200);
assert(await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`), '鼠标移到卡片上后不应消失');

// 移开到空白处后关闭
await moveMouse(5, 5);
await sleep(1400);
assert(!(await evaluate(`Boolean(document.querySelector('#sale-hover-card'))`)), '移开后应关闭');

console.log('✓ 鼠标移到卡片上保持显示，移开后关闭');
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();
