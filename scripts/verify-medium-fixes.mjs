/** 验证 6 个中危修复：勾选持久化、超额即时校验、全选筛选、发货后只读、退款关联单、退款筛选。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '中危', username: 'mdadmin', password: 'medium2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'mdadmin', password: 'medium2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '中危礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `D${stamp}`, name: `中危客户${stamp}` } })).d.state.customers.at(-1).id;
const a = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
const b = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
const shipped = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: shipped.id, status: 'processing' });
await act('sale.status', { id: shipped.id, status: 'shipped', extra: { trackingNo: 'SF60000001' } });
await act('receipt.create', { customerId: cust, amount: 400, date: '2026-11-10', method: '微信' });
await act('receipt.refund', { customerId: cust, amount: 100, date: '2026-11-20', method: '微信', note: '退货退款', saleId: shipped.id });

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
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/sales` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','mdadmin'); s('password','medium2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);

// 1. 勾选持久化
await evaluate(`(() => { const bx=document.querySelector('.sale-select[data-id=${JSON.stringify(a.id)}]'); bx.checked=true; bx.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await evaluate(`location.reload()`);
await sleep(2000);
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(500);
const stillChecked = await evaluate(`document.querySelector('.sale-select[data-id=${JSON.stringify(a.id)}]')?.checked`);
assert(stillChecked === true, '刷新后勾选应保留');
results.push('勾选状态刷新后保留');

// 2. 全选筛选结果
await evaluate(`document.querySelector('[data-action="clear-sale-selection"]')?.click()`);
await sleep(300);
const keyword = `中危客户${stamp}`;
await evaluate(`(() => { const el=document.querySelector('[data-filter-key="keyword"]'); el.value=${JSON.stringify(keyword)}; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(400);
await evaluate(`document.querySelector('[data-action="select-all-filtered"]').click()`);
await sleep(400);
const selectedCount = await evaluate(`document.querySelectorAll('#sale-table .sale-select:checked').length`);
assert(selectedCount >= 3, `全选筛选应选中 3 张，实际 ${selectedCount}`);
results.push('可选中全部筛选结果');

// 3. 超额即时校验
await evaluate(`document.querySelector('[data-action="sale-batch-payment"]').click()`);
await waitFor(`document.querySelector('#sale-batch-payment')`);
await evaluate(`(() => { const inp=document.querySelector('.batch-amount'); inp.value='99999'; inp.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const disabled = await evaluate(`document.querySelector('.modal-foot button[type=submit]').disabled`);
const hint = await evaluate(`document.querySelector('#batch-total-hint').textContent`);
assert(disabled === true, '超额时应禁用提交');
assert(hint.includes('超过待收'), `应提示超额：${hint}`);
results.push('超额即时标红并禁用提交');
await evaluate(`document.querySelector('.modal-foot button[data-action="close-modal"]')?.click()`);

// 4. 已发货只读
await evaluate(`location.hash='#/sales/edit/${shipped.id}'`);
await sleep(800);
const editText = await evaluate(`document.body.innerText`);
assert(editText.includes('不能编辑'), '已发货单据编辑页应只读');
results.push('已发货单据不能编辑');

// 5/6. 退款关联单 + 筛选
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#refund-table')`);
const refundText = await evaluate(`document.querySelector('#refund-table').innerText`);
assert(refundText.includes(shipped.no), `退款列表应显示关联销售单：${refundText.slice(0, 160)}`);
await evaluate(`(() => { const el=document.querySelector('#refund-search'); el.value='不存在xyz'; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const filtered = await evaluate(`document.querySelectorAll('#refund-table tbody tr:not([hidden])').length`);
assert(filtered === 0, '退款搜索应过滤掉不匹配行');
results.push('退款关联销售单 + 搜索过滤');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n中危修复验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
