/** 验证：操作按钮移入右键菜单、列表去掉操作列。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '菜单', username: 'mnadmin', password: 'menu2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'mnadmin', password: 'menu2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '菜单礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = (await act('customer.create', { input: { code: `M${stamp}`, name: `菜单客户${stamp}`, contact: '吴十' } })).d.state.customers.at(-1);
await act('sale.create', { input: {
  customerId: cust.id, date: '2026-11-19', shippingCompany: '顺丰', trackingNo: 'SF66778899',
  lines: [{ productId: st.products[0].id, price: 200, qty: 1 }],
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

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','mnadmin'); s('password','menu2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

const headers = await evaluate(`[...document.querySelectorAll('#sale-table thead th')].map(th=>th.textContent.trim())`);
assert(!headers.includes('操作'), `表头不应再有操作列：${headers.join('|')}`);
assert(headers.length === 15, `表头应 15 列，实际 ${headers.length}`);
const cells = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row').children.length`);
assert(cells === 15, `数据行应 15 列，实际 ${cells}`);
const rowButtons = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row .icon-btn').length`);
assert(rowButtons === 0, `行内不应再有操作图标按钮，实际 ${rowButtons}`);

// 右键菜单包含全部操作
await evaluate(`(() => {
  const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.textContent.includes('菜单客户'));
  const rect=row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+80,clientY:rect.top+20}));
  return true;
})()`);
await waitFor(`document.querySelector('#sale-context-menu')`);
const menu = await evaluate(`[...document.querySelectorAll('#sale-context-menu button')].map(b=>b.textContent.trim())`);
for (const label of ['查看详情', '记收款', '打印客户联', '打印内部联', '复制单号', '复制物流单号', '删除销售单']) {
  assert(menu.includes(label), `右键菜单应有「${label}」，实际：${menu.join('|')}`);
}
console.log(`✓ 操作列已移除，右键菜单包含 ${menu.length} 项：${menu.join(' / ')}`);
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();
