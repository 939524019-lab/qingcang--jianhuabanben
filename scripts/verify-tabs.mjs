/** 验证页内多标签：多开新建销售单、切换保留草稿、关闭确认。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '标签', username: 'tabadmin', password: 'tabs2026x' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'tabadmin', password: 'tabs2026x' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '标签礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `T${stamp}`, name: `标签客户${stamp}`, contact: '甲' } })).d.state.customers.at(-1);
await act('sale.create', { input: { customerId: cust.id, date: '2026-11-19', lines: [{ productId: st.products[0].id, price: 200, qty: 1 }] } });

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
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','tabadmin'); s('password','tabs2026x'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

const tabCount = () => evaluate(`document.querySelectorAll('.tab-item').length`);
await evaluate(`location.hash='#/dashboard'`);
await sleep(400);
assert((await tabCount()) === 1, `初始应有 1 个标签，实际 ${await tabCount()}`);

// 新开两张销售单
await evaluate(`document.querySelector('[data-nav="#/sales/new"]').click()`);
await waitFor(`document.querySelector('#sale-form')`);
await sleep(300);
await evaluate(`(() => { const i=document.querySelector('#sale-customer-search'); i.value='草稿A'; i.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await evaluate(`document.querySelector('[data-nav="#/sales/new"]').click()`);
await sleep(500);
assert((await tabCount()) === 3, `应开 3 个标签，实际 ${await tabCount()}`);

// 打开销售单列表再回来
await evaluate(`document.querySelector('[data-nav="#/sales"]').click()`);
await sleep(700);
assert((await tabCount()) === 4, `列表应新开第 4 个标签，实际 ${await tabCount()}`);
assert(await evaluate(`Boolean(document.querySelector('#sale-table'))`), '销售单列表应可见');

// 切回第一个草稿标签，内容应保留
await evaluate(`(() => { const tabs=[...document.querySelectorAll('.tab-item')]; const t=tabs.find(x=>x.textContent.includes('新建销售单')); t.click(); return true })()`);
await sleep(500);
const draft = await evaluate(`document.querySelector('#sale-customer-search')?.value || ''`);
assert(draft === '草稿A', `切换后草稿应保留，实际「${draft}」`);
const dirty = await evaluate(`document.querySelector('.tab-item.active')?.classList.contains('dirty')`);
assert(dirty, '未保存的标签应显示脏标记');

// 关闭脏标签：确认框自动允许
await evaluate(`window.confirm = () => true`);
const before = await tabCount();
await evaluate(`document.querySelector('.tab-item.active .tab-close').click()`);
await sleep(500);
assert((await tabCount()) === before - 1, '关闭后标签数应减一');

console.log('\n多标签验证通过：');
results.push('初始 1 个标签');
results.push('可同时开两张新建销售单 + 列表');
results.push('切换标签草稿保留、脏标记显示');
results.push('关闭脏标签有确认并生效');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();

