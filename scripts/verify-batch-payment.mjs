/** 批量收款 UI 验证：多选、批量弹窗、原子校验、全选当前页。 */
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

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '批量', username: 'badmin', password: 'batch2026' } });
else {
  const creds = [['badmin', 'batch2026'], ['uadmin', 'ux2026test'], ['vadmin', 'verify2026']];
  for (const [u, p] of creds) {
    r = await api.req('/api/login', { method: 'POST', body: { username: u, password: p } });
    if (r.s === 200) break;
  }
}
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.customers.length) await act('customer.create', { input: { code: 'C001', name: '批量客户' } });
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '批量礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const cust = st.customers[0].id;
const prod = st.products[0].id;
const ids = [];
for (const qty of [1, 2, 3]) {
  const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty }] } });
  ids.push(created.d.state.sales.at(-1).id);
}

// 浏览器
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
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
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
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','badmin'); s('password','batch2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

// 1. 勾选两单，批量条出现
const selectedIds = await evaluate(`(() => {
  const boxes=[...document.querySelectorAll('#sale-table .sale-select:not([disabled])')].slice(0,2);
  boxes.forEach((b)=>{ b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); });
  return boxes.map(b=>b.dataset.id);
})()`);
assert(selectedIds.length === 2, '应勾选两张单');
await sleep(300);
const barVisible = await evaluate(`!document.querySelector('#sale-batch-bar')?.hidden`);
const barText = await evaluate(`document.querySelector('#sale-batch-info')?.textContent || ''`);
assert(barVisible, '勾选后批量条应出现');
assert(barText.includes('已选 2 单'), `批量条文字不对：${barText}`);
results.push('勾选多单出现批量操作条');

// 2. 打开批量收款弹窗
await evaluate(`document.querySelector('[data-action="sale-batch-payment"]').click()`);
await waitFor(`document.querySelector('#sale-batch-payment')`);
const rowCount = await evaluate(`document.querySelectorAll('#sale-batch-payment .batch-row').length`);
assert(rowCount === 2, `弹窗应有 2 行，实际 ${rowCount}`);
const defaults = await evaluate(`[...document.querySelectorAll('.batch-amount')].map(i=>i.value).join(',')`);
results.push(`批量弹窗按待收预填（${defaults}）`);

// 3. 按单据 ID 精确填写并提交
await evaluate(`(() => {
  const set=(id,val)=>{ const i=document.querySelector('.batch-amount[data-id="'+id+'"]'); i.value=val; };
  set(${JSON.stringify(selectedIds[0])},'50');
  set(${JSON.stringify(selectedIds[1])},'80');
  document.querySelector('.modal-foot button[type=submit]').click();
  return true;
})()`);
await sleep(1800);
const after = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>{
  const a=d.state.sales.find(s=>s.id===${JSON.stringify(selectedIds[0])});
  const b=d.state.sales.find(s=>s.id===${JSON.stringify(selectedIds[1])});
  return JSON.stringify({a:a.received,b:b.received,pa:a.payments.length,pb:b.payments.length});
})`);
const a = JSON.parse(after);
assert(a.a === 50 && a.b === 80, `批量收款金额不对：${after}`);
assert(a.pa === 1 && a.pb === 1, '每单应各新增一条流水');
results.push('批量收款分别写入两张单');

// 4. 全选当前页
const enabledCount = await evaluate(`document.querySelectorAll('#sale-table .sale-select:not([disabled])').length`);
await evaluate(`(() => { const all=document.querySelector('#sale-check-all'); all.checked=true; all.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(300);
const selCount = await evaluate(`document.querySelectorAll('#sale-table .sale-select:checked').length`);
assert(selCount === enabledCount, `全选应选中 ${enabledCount} 张，实际 ${selCount}`);
results.push(`表头全选当前页（${enabledCount} 张）`);

// 5. 原子校验：一张超待收，整批不生效（走接口，避免依赖弹窗交互）
const before = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>JSON.stringify(d.state.sales.map(s=>s.received)))`);
const over = await api.req('/api/action', {
  method: 'POST',
  body: {
    type: 'sale.payment.batch',
    payload: {
      items: [{ id: selectedIds[0], amount: 99999 }, { id: selectedIds[1], amount: 1 }],
      date: '2026-11-18', method: '现金',
    },
  },
});
assert(over.s === 400 || over.s === 422, `超额批量应收拒绝，实际 ${over.s}`);
assert(String(over.d.error || '').includes('超过待收'), `错误信息不对：${over.d.error}`);
const after2 = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>JSON.stringify(d.state.sales.map(s=>s.received)))`);
assert(before === after2, '整批失败时不应有任何一张单被修改');
results.push('任一单超额则整批回滚');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n批量收款验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
