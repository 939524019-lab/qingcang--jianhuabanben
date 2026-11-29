/** 验证：输入法组合输入时 Esc/Enter 不会关闭或提交弹窗。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '输入法', username: 'imeadmin', password: 'imemodal2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'imeadmin', password: 'imemodal2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '输入法礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `I${stamp}`, name: `输入法客户${stamp}` } })).d.state.customers.at(-1).id;
await act('receipt.create', { customerId: cust, amount: 100, date: '2026-11-18', method: '微信' });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','imeadmin'); s('password','imemodal2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await sleep(400);
await evaluate(`document.querySelector('[data-action="new-receipt"]').click()`);
await waitFor(`document.querySelector('#receipt-form')`);

// 1. 组合输入时 Esc 不关弹窗
await evaluate(`(() => {
  const input=document.querySelector('#receipt-form [name="note"]');
  input.focus();
  input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true,isComposing:true}));
  return true;
})()`);
await sleep(300);
const modalStillOpen = await evaluate(`Boolean(document.querySelector('#receipt-form'))`);
assert(modalStillOpen, '组合输入时按 Esc 不应关闭弹窗');
results.push('输入法按 Esc 不再关弹窗');

// 2. 组合输入时 Enter 不提交
await evaluate(`(() => {
  const input=document.querySelector('#receipt-form [name="note"]');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true,isComposing:true}));
  return true;
})()`);
await sleep(300);
const stillOpen2 = await evaluate(`Boolean(document.querySelector('#receipt-form'))`);
assert(stillOpen2, '组合输入时按 Enter 不应提交关闭弹窗');
results.push('输入法按 Enter 不再误提交');

// 3. 组合结束后 Esc 正常关闭
await evaluate(`(() => {
  const input=document.querySelector('#receipt-form [name="note"]');
  input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  return true;
})()`);
await sleep(200);
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))`);
await sleep(400);
const closed = await evaluate(`!document.querySelector('#receipt-form')`);
assert(closed, '组合结束后 Esc 应正常关闭弹窗');
results.push('组合结束后 Esc 正常关闭');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n输入法误触修复验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
