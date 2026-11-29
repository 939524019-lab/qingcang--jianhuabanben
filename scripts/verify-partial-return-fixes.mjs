/** 验证：部分退货撤销、退运费不设上限、整单退货合并部分退货。 */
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '撤销部分', username: 'upadmin', password: 'undopartial2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'upadmin', password: 'undopartial2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '撤销部分礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `U${stamp}`, name: `撤销部分客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', freight: 20, received: 1000, lines: [{ productId: prod, price: 200, qty: 10 }] } });
const saleId = created.d.state.sales.at(-1).id;
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { trackingNo: 'SF74000001' } });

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
const stateOf = () => evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const openDetail = async () => {
  await evaluate(`location.hash='#/sales'`);
  await waitFor(`document.querySelector('#sale-table')`);
  await sleep(400);
  await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
  await waitFor(`document.querySelector('.modal')`);
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','upadmin'); s('password','undopartial2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);

// 1. 部分退货：退 1 盒 + 运费 100（超过本单 20）
await evaluate(`(() => {
  const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.dataset.id===${JSON.stringify(saleId)});
  const rect=row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+80,clientY:rect.top+20}));
  return true;
})()`);
await waitFor(`document.querySelector('#sale-context-menu')`);
await evaluate(`document.querySelector('#sale-context-menu [data-action="sale-partial-return"]').click()`);
await waitFor(`document.querySelector('#partial-return-form')`);
await evaluate(`(() => {
  const qty=document.querySelector('#partial-return-form .pr-qty'); qty.value='1'; qty.dispatchEvent(new Event('input',{bubbles:true}));
  const fr=document.querySelector('#pr-freight'); fr.value='100'; fr.dispatchEvent(new Event('input',{bubbles:true}));
  return true;
})()`);
await sleep(300);
const totalText = await evaluate(`document.querySelector('#pr-total').textContent`);
assert(totalText.includes('300'), `合计应为 300（200+100），实际 ${totalText}`);
results.push('退运费可超过本单运费（20 → 退 100）');
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
let s = await stateOf();
let sale = s.sales.find((x) => x.id === saleId);
assert(sale.returnedAmount === 300, `累计退货应为 300，实际 ${sale.returnedAmount}`);

// 2. 详情撤销部分退货
await openDetail();
await evaluate(`document.querySelector('[data-action="void-partial-return"]').click()`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('.modal-foot button')].find(x=>/撤销退货/.test(x.textContent)); if(b) b.click(); return true })()`);
await sleep(1800);
s = await stateOf();
sale = s.sales.find((x) => x.id === saleId);
assert(sale.returnedAmount === 0, `撤销后累计退货应为 0，实际 ${sale.returnedAmount}`);
assert(sale.lines[0].returnedQty === 0, '撤销后已退数量应为 0');
assert(sale.received === 1000, `撤销后已收应恢复 1000，实际 ${sale.received}`);
const receipt = s.receipts.find((x) => x.customerId === cust && !x.cancelledAt);
assert(receipt.refunds.length === 0, '退款应冲回');
results.push('部分退货可撤销：退款冲回、数量恢复');

// 3. 整单退货（先做一次部分退货再整单退）
await act('sale.partialReturn', { id: saleId, items: [{ lineId: sale.lines[0].id, qty: 1 }], freight: 0 });
await evaluate(`location.reload()`);
await sleep(2000);
await openDetail();
await evaluate(`document.querySelector('[data-action="sale-status"][data-status="returned"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
const banner = await evaluate(`document.querySelector('#sale-status-form').innerText`);
assert(banner.includes('剩余已收'), `整单退货应提示剩余已收：${banner.slice(0, 160)}`);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
s = await stateOf();
sale = s.sales.find((x) => x.id === saleId);
assert(sale.status === 'returned', '应为已退货');
assert(sale.lines[0].returnedQty === 10, `剩余数量应全部标记已退，实际 ${sale.lines[0].returnedQty}`);
assert(sale.returns.length === 2, `应有 2 条退货记录，实际 ${sale.returns.length}`);
results.push('整单退货合并部分退货并标记剩余数量');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n三处修复验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
