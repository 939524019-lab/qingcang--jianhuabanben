/** 验证销售列表列宽、行高可用鼠标拖动并持久化。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '拖动', username: 'rsadmin', password: 'resize2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'rsadmin', password: 'resize2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '拖动礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `R${stamp}`, name: `拖动客户${stamp}`, contact: '周九' } })).d.state.customers.at(-1);
for (let i = 0; i < 3; i += 1) {
  await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', lines: [{ productId: st.products[0].id, price: 200, qty: 1 }] } });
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
async function drag(x1, y1, x2, y2, steps = 8) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(x1 + ((x2 - x1) * i) / steps),
      y: Math.round(y1 + ((y2 - y1) * i) / steps),
      button: 'left', buttons: 1,
    });
    await sleep(40);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','rsadmin'); s('password','resize2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(700);

// 列宽拖动：单号列
const beforeNo = await evaluate(`document.querySelector('#sale-table thead th[data-col-key="no"]').getBoundingClientRect().width`);
const handle = await evaluate(`(() => { const h=document.querySelector('#sale-table thead th[data-col-key="no"] .col-resizer'); const r=h.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) }; })()`);
await drag(handle.x, handle.y, handle.x + 70, handle.y);
await sleep(400);
const afterNo = await evaluate(`document.querySelector('#sale-table thead th[data-col-key="no"]').getBoundingClientRect().width`);
assert(afterNo > beforeNo + 50, `列宽应变宽：${beforeNo} → ${afterNo}`);

// 行高拖动
const beforeRow = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row').getBoundingClientRect().height`);
const rh = await evaluate(`(() => { const h=document.querySelector('[data-row-height-handle]'); const r=h.getBoundingClientRect(); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) }; })()`);
await drag(rh.x, rh.y, rh.x, rh.y + 30);
await sleep(400);
const afterRow = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row').getBoundingClientRect().height`);
assert(afterRow > beforeRow + 10, `行高应增高：${beforeRow} → ${afterRow}`);

// 刷新后保留
await evaluate(`location.reload()`);
await sleep(2200);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(700);
const persistedNo = await evaluate(`document.querySelector('#sale-table thead th[data-col-key="no"]').getBoundingClientRect().width`);
const persistedRow = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row').getBoundingClientRect().height`);
assert(persistedNo > beforeNo + 50, `刷新后列宽应保留：${persistedNo}`);
assert(persistedRow > beforeRow + 10, `刷新后行高应保留：${persistedRow}`);

console.log(`✓ 列宽 ${Math.round(beforeNo)}→${Math.round(afterNo)}，行高 ${Math.round(beforeRow)}→${Math.round(afterRow)}，刷新后保留`);
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();
