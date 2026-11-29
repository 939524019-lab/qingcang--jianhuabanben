/**
 * v2.90（登录瘦身第 2 步）验证：收款 / 退款 / 包裹 / 地址组 / 退货列表改调 /api/list。
 *
 * 前置：临时实例 4176（全新 DATA_DIR）+ Edge 9223 调试端口，例如：
 *   $env:PORT=4176; $env:DATA_DIR="E:\春节进销存系统\tmp-ui-lists"; node server.js
 *   msedge.exe --headless=new --remote-debugging-port=9223 --user-data-dir=<临时目录> about:blank
 * 用法：
 *   node scripts/verify-list-pages.mjs
 */
const APP = process.env.VERIFY_APP || 'http://127.0.0.1:4176';
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };

/* ---------------- 接口侧：建一个可预期的数据集 ---------------- */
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
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '列表页', username: 'listpage', password: 'listpage2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'listpage', password: 'listpage2026' } });
api.csrf = r.d.csrf;
if (!api.csrf) throw new Error('初始化/登录失败：' + JSON.stringify(r.d).slice(0, 300));
if ((r.d.state?.sales || []).length > 0) throw new Error('这个脚本只能对全新数据目录跑（当前已有销售单），请换一个临时 DATA_DIR 再启动实例');

const stamp = Date.now().toString().slice(-5);
const sup = (await act('supplier.create', { input: { code: `LS${stamp}`, name: `列表供应商${stamp}` } })).d.state.suppliers.at(-1).id;
const prod = (await act('product.create', { input: { code: `LP${stamp}`, name: `列表礼盒${stamp}`, costPrice: 80, salePrice: 200, supplierId: sup } })).d.state.products.at(-1).id;
const cust = (await act('customer.create', { input: { code: `LC${stamp}`, name: `列表客户${stamp}`, contact: '张三', phone: '13800001111', address: '杭州市西湖区文一路 1 号' } })).d.state.customers.at(-1).id;
const s1 = (await act('sale.create', { input: { customerId: cust, date: '2026-11-18', received: 0, lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
const s2 = (await act('sale.create', { input: { customerId: cust, date: '2026-11-19', received: 0, lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: s2.id, status: 'processing' });
await act('sale.status', { id: s2.id, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF1234567890' } });
await act('sale.ship', { id: s2.id, input: { expressCompany: '顺丰', expressNo: 'SF1234567890' } });
await act('sale.partialReturn', { id: s1.id, items: [{ lineId: s1.lines[0].id, qty: 1 }], freight: 10, reason: '退一盒' });
await act('receipt.create', { customerId: cust, amount: 500, date: '2026-11-20', method: '微信' });
await act('receipt.create', { customerId: cust, amount: 300, date: '2026-11-21', method: '银行' });
await act('receipt.refund', { customerId: cust, amount: 100, date: '2026-11-22', method: '微信', note: '测试退款' });

const expect = {
  receipts: { total: 2, amount: 800, prepaid: 310 },
  packages: { total: 1, shipped: 1, groups: 1 },
  returnOrders: { total: 1, amount: 210 },
  refunds: { total: 1, amount: 100 },
  addressGroups: { total: 1 },
};
for (const [kind, want] of Object.entries(expect)) {
  const p = await api.req(`/api/list?kind=${kind}&page=1&size=50`);
  assert(p.s === 200 && p.d.ok, `${kind} 接口应 200`);
  if (kind === 'receipts') {
    assert(p.d.total === want.total, `receipts.total=${p.d.total}，期望 ${want.total}`);
    assert(Math.abs(p.d.stats.total - want.amount) < 0.005, `收款统计总额=${p.d.stats.total}，期望 ${want.amount}`);
    assert(Math.abs(p.d.stats.prepaid - want.prepaid) < 0.005, `客户预收=${p.d.stats.prepaid}，期望 ${want.prepaid}`);
  }
  if (kind === 'packages') {
    assert(p.d.total === want.total && p.d.stats.shipped === want.shipped, `packages 不符：${JSON.stringify(p.d.stats)}`);
    assert(p.d.rows[0]?.salesNo === s2.no, '包裹行应带销售单号');
    assert(p.d.rows[0]?.customerName?.includes('列表客户'), '包裹行应带客户名');
  }
  if (kind === 'returnOrders') {
    assert(p.d.total === want.total && Math.abs(p.d.stats.amount - want.amount) < 0.005, `returnOrders 不符：${JSON.stringify(p.d.stats)}`);
    assert(p.d.rows[0]?.type === 'partial', '退货类型应为 partial');
  }
  if (kind === 'refunds') {
    assert(p.d.total === want.total && Math.abs(p.d.stats.total - want.amount) < 0.005, `refunds 不符：${JSON.stringify(p.d.stats)}`);
  }
  if (kind === 'addressGroups') {
    assert(p.d.total === want.total, `地址组数=${p.d.total}，期望 ${want.total}`);
  }
}

/* ---------------- 浏览器侧 ---------------- */
const targets = await fetch(`${CDP}/json/list`).then((x) => x.json());
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('找不到浏览器页面（9223）');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const errors = [];
const requests = [];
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
  if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 20000);
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch { /* ignore */ }
    await sleep(150);
  }
  throw new Error('timeout: ' + expression);
}
const results = [];
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
const rowCount = (sel) => evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`);

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','listpage'); s('password','listpage2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 15000);
}

/* 1. 收款单 */
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await waitFor(`document.querySelectorAll('#receipt-table tbody tr.receipt-row').length === ${expect.receipts.total}`);
assert((await text('#receipt-count')).includes(`${expect.receipts.total}`), '收款单数量不对');
assert((await text('#receipt-stat-total')).includes('800.00') || (await text('#receipt-stat-total')).includes('800'), '收款合计卡应为 800');
assert((await text('#receipt-stat-prepaid')).includes('310'), '客户预收卡应为 310');
results.push('收款列表走 /api/list，统计卡（收款 800 / 预收 310）正确');

// 方式筛选
await evaluate(`(() => { const el=document.querySelector('select[data-filter-key="method"]'); el.value='微信'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#receipt-table tbody tr.receipt-row').length === 1`);
results.push('收款方式筛选（微信）走服务端');
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="receipt-table"]')?.click()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#receipt-table tbody tr.receipt-row').length === ${expect.receipts.total}`);

/* 2. 退款记录 */
await waitFor(`document.querySelector('#refund-table')`);
assert((await rowCount('#refund-table tbody tr.refund-row')) === expect.refunds.total, '退款记录条数不对');
assert((await text('#refund-badge')).includes('100'), '退款徽标金额不对');
results.push('退款记录走 /api/list，条数与金额正确');

/* 3. 包裹 + 地址组 */
await evaluate(`location.hash='#/packages'`);
await waitFor(`document.querySelector('#package-table')`);
await waitFor(`document.querySelectorAll('#package-table tbody tr[data-id]').length === ${expect.packages.total}`);
assert((await text('#package-tab-count-all')).trim() === String(expect.packages.total), '包裹「全部」页签计数不对');
assert((await text('#package-stat-shipped')).includes(String(expect.packages.shipped)), '「在途」统计卡不对');
await waitFor(`document.querySelector('#address-group-table')`);
assert((await rowCount('#address-group-table tbody tr')) === expect.addressGroups.total, '地址组条数不对');
results.push('包裹列表（含销售单/客户/商品 join）与地址组走 /api/list');

// 地址组状态筛选
await evaluate(`(() => { const el=document.querySelector('select[data-filter-key="status"][data-filter-table="address-group-table"]'); el.value='pending'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(900);
assert((await rowCount('#address-group-table tbody tr')) === 0, '地址组 pending 筛选应为 0');
results.push('地址组状态筛选走服务端');

/* 4. 退货单 */
await evaluate(`location.hash='#/returns'`);
await waitFor(`document.querySelector('#return-table')`);
await waitFor(`document.querySelectorAll('#return-table tbody tr.return-row').length === ${expect.returnOrders.total}`);
assert((await text('#return-amount-badge')).includes('210'), '退货金额徽标不对');
assert((await text('#return-count')).includes('1'), '退货单数量不对');
await evaluate(`(() => { const el=document.querySelector('select[data-filter-key="type"]'); el.value='full'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(900);
assert((await rowCount('#return-table tbody tr.return-row')) === 0, '整单退货筛选应为 0');
await evaluate(`(() => { const el=document.querySelector('select[data-filter-key="type"]'); el.value='partial'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#return-table tbody tr.return-row').length === 1`);
results.push('退货列表走 /api/list，类型筛选与退货金额正确');

// 勾选批量条
await evaluate(`(() => { const b=document.querySelector('#return-table .return-select'); b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(300);
assert((await text('#return-batch-info')).includes('已选 1 张'), '退货批量条不对');
results.push('退货勾选合计正常');

/* 5. 确认请求真的走了接口 */
for (const kind of ['receipts', 'refunds', 'packages', 'addressGroups', 'returnOrders']) {
  assert(requests.some((u) => u.includes(`/api/list?kind=${kind}`)), `页面应请求 /api/list?kind=${kind}`);
}
results.push('五个列表都实际请求 /api/list');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n列表页服务端分页验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
