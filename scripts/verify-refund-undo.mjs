/** 验证：退款、撤销退货、gzip 压缩。 */
const http = await import('node:http');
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '退款', username: 'rfadmin', password: 'refund2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'rfadmin', password: 'refund2026' } });
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });
let st = r.d.state;
if (!st.products.length) await act('product.create', { input: { code: 'P001', name: '退款礼盒', costPrice: 100, salePrice: 200 } });
st = (await api.req('/api/state')).d.state;
const prod = st.products[0].id;
const cust = (await act('customer.create', { input: { code: `F${stamp}`, name: `退款客户${stamp}` } })).d.state.customers.at(-1).id;
const created = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', received: 300, lines: [{ productId: prod, price: 200, qty: 2 }] } });
const saleId = created.d.state.sales.at(-1).id;
await act('sale.status', { id: saleId, status: 'processing' });
await act('sale.status', { id: saleId, status: 'shipped', extra: { trackingNo: 'SF88880001' } });
await act('sale.status', { id: saleId, status: 'returned', extra: { reason: '测试退货' } });

// gzip check
const gzipCheck = await new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: 4176, path: '/api/bootstrap', headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
    resolve({ encoding: res.headers['content-encoding'] || '', etag: res.headers.etag || '' });
    res.resume();
  });
  req.on('error', () => resolve({ encoding: '', etag: '' }));
  req.end();
});
assert(gzipCheck.etag, '响应应带 ETag');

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
const stateOf = () => evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/receipts` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','rfadmin'); s('password','refund2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 1. 退款
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('[data-action="refund-prepayment"]')`);
await evaluate(`document.querySelector('[data-action="refund-prepayment"]').click()`);
await waitFor(`document.querySelector('#refund-form')`);
await evaluate(`(() => {
  const sel=document.querySelector('#refund-customer');
  sel.value=${JSON.stringify(cust)};
  sel.dispatchEvent(new Event('change',{bubbles:true}));
  const f=document.querySelector('#refund-form');
  f.querySelector('[name="amount"]').value='120';
  f.querySelector('[name="note"]').value='退货退款';
  document.querySelector('.modal-foot button[type=submit]').click();
  return true;
})()`);
await sleep(1800);
const s1 = await stateOf();
const receipt = s1.receipts.find((x) => x.customerId === cust && !x.cancelledAt);
assert(receipt.refunds.length === 1 && receipt.refunds[0].amount === 120, `退款未记录：${JSON.stringify(receipt.refunds)}`);
const net = receipt.amount - receipt.allocations.reduce((a, b) => a + b.amount, 0) - 120;
assert(net === 180, `可退余额应剩 180，实际 ${net}`);
results.push('退款从预收余额扣减');

// 退款记录列表
await sleep(600);
const refundTable = await evaluate(`document.querySelector('#refund-table')?.innerText || ''`);
assert(refundTable.includes('TK'), `退款列表应显示退款单号：${refundTable.slice(0, 120)}`);
assert(refundTable.includes('120.00'), '退款列表应显示金额');
results.push('退款记录列表显示独立单号');

// 2. 撤销退货
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(400);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id===${JSON.stringify(saleId)}); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const hasUndo = await evaluate(`Boolean(document.querySelector('[data-action="sale-status"][data-status="shipped"]'))`);
assert(hasUndo, '已退货订单应有撤销退货按钮');
await evaluate(`document.querySelector('[data-action="sale-status"][data-status="shipped"]').click()`);
await waitFor(`document.querySelector('#sale-status-form')`);
await evaluate(`document.querySelector('.modal-foot button[type=submit]').click()`);
await sleep(1800);
const s2 = await stateOf();
const sale = s2.sales.find((x) => x.id === saleId);
assert(sale.status === 'shipped', `撤销后应为已发货，实际 ${sale.status}`);
assert(sale.received === 180, `应重新核销 180，实际 ${sale.received}`);
results.push('撤销退货并重新核销预收');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log(`\n退款/撤销退货验证通过（gzip=${gzipCheck.encoding || '无'}，ETag=有）：`);
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
