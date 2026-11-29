/** 验证：多关键词搜索、顶部分页、复制单号、地址智能识别。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '搜索', username: 'qadmin', password: 'search2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'qadmin', password: 'search2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '搜索礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = st.customers[0]?.id || (await act('customer.create', { input: { code: 'C001', name: '搜索客户' } })).d.state.customers[0].id;

// 建 3 张单，带不同物流单号
const mk = async (tracking) => {
  const res = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', shippingCompany: '顺丰', trackingNo: tracking, lines: [{ productId: prod, price: 200, qty: 1 }] } });
  return res.d.state.sales.at(-1);
};
const a = await mk(`SF${stamp}01`);
const b = await mk(`SF${stamp}02`);
const c = await mk(`JD${stamp}03`);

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
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a2) => a2.value || a2.description).join(' '));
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
const visibleNos = () => evaluate(`[...document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden]) .code-text')].map(x=>x.textContent.trim()).join(',')`);

await send('Page.enable');
await send('Runtime.enable');
await send('Browser.grantPermissions', { origin: APP, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','qadmin'); s('password','search2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 1. 多关键词（换行粘贴）→ 命中任意
const pastedValue = await evaluate(`(() => {
  const el=document.querySelector('[data-filter-key="keyword"]');
  const dt=new DataTransfer();
  dt.setData('text', ${JSON.stringify(`${a.no}\n${c.no}`)});
  el.focus();
  el.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles:true, cancelable:true}));
  return el.value;
})()`);
assert(!pastedValue.includes('\n'), `换行应被转换：${JSON.stringify(pastedValue)}`);
await sleep(500);
const hits = await visibleNos();
assert(hits.includes(a.no) && hits.includes(c.no) && !hits.includes(b.no), `多单号搜索应命中所选：${hits}`);
results.push('多关键词搜索（换行粘贴自动转换）');

// 2. 物流单号多选搜索
await evaluate(`(() => { const el=document.querySelector('[data-filter-key="keyword"]'); el.value=${JSON.stringify(`${a.trackingNo}, ${b.trackingNo}`)}; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(500);
const hits2 = await visibleNos();
assert(hits2.includes(a.no) && hits2.includes(b.no) && !hits2.includes(c.no), `物流单号搜索异常：${hits2}`);
results.push('物流单号批量搜索');

// 3. 顶部分页条存在且可翻页
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="sale-table"]').click()`);
await sleep(400);
const topPager = await evaluate(`document.querySelector('#sale-table-pager-top .pager')?.innerText || ''`);
assert(topPager.includes('共'), `顶部应有分页条：${topPager}`);
assert(await evaluate(`Boolean(document.querySelector('#sale-table-pager-top [data-pager="next"]'))`), '顶部分页应有下一页');
results.push('顶部分页条可见');

// 4. 勾选并复制单号（用真实鼠标点击，确保剪贴板权限）
await evaluate(`(() => {
  const boxes=[...document.querySelectorAll('#sale-table .sale-select:not([disabled])')];
  boxes.slice(0,2).forEach(b=>{ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); });
  return true;
})()`);
await sleep(300);
const rect = JSON.parse(await evaluate(`(() => { const b=document.querySelector('[data-action="copy-selected-nos"]'); const r=b.getBoundingClientRect(); return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2}); })()`));
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
await sleep(700);
const clip = await evaluate(`navigator.clipboard.readText().catch(()=> '')`);
const clipLines = String(clip).split('\n').filter(Boolean);
assert(clipLines.length === 2, `应复制 2 个单号：${JSON.stringify(clip)}`);
results.push('勾选后可复制多个单号');

// 5. 地址智能识别（顺序打乱）
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
await evaluate(`(() => {
  document.querySelector('#sale-parse-text').value='13800001111 浙江省杭州市西湖区文三路100号3幢501室 张三';
  document.querySelector('[data-action="parse-receiver"]').click();
  return true;
})()`);
await sleep(300);
const parsed = await evaluate(`JSON.stringify({contact:document.querySelector('#sale-contact').value,phone:document.querySelector('#sale-phone').value,address:document.querySelector('#sale-address').value})`);
const p = JSON.parse(parsed);
assert(p.contact === '张三', `姓名识别错误：${parsed}`);
assert(p.phone === '13800001111', `电话识别错误：${parsed}`);
assert(p.address.includes('文三路') && p.address.includes('杭州'), `地址识别错误：${parsed}`);
results.push('微信文本自动识别姓名/电话/地址');

// 6. 单串无空格
await evaluate(`(() => {
  document.querySelector('#sale-parse-text').value='浙江省杭州市西湖区文三路100号3幢501室张三13900002222';
  document.querySelector('[data-action="parse-receiver"]').click();
  return true;
})()`);
await sleep(300);
const parsed2 = JSON.parse(await evaluate(`JSON.stringify({contact:document.querySelector('#sale-contact').value,phone:document.querySelector('#sale-phone').value,address:document.querySelector('#sale-address').value})`));
assert(parsed2.phone === '13900002222', `单串电话识别错误：${JSON.stringify(parsed2)}`);
assert(parsed2.contact === '张三', `单串姓名识别错误：${JSON.stringify(parsed2)}`);
results.push('无空格长串也能识别');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n搜索与识别验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
