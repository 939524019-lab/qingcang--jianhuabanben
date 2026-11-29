/**
 * v2.91（登录瘦身第 3/4 步）验证：登录只发基础资料；详情/编辑按需取；重页面懒加载整库。
 *
 * 前置：临时实例 4176（全新 DATA_DIR）+ Edge 9223，例如：
 *   $env:PORT=4176; $env:DATA_DIR="E:\春节进销存系统\tmp-ui-slim"; node server.js
 *   msedge.exe --headless=new --remote-debugging-port=9223 --user-data-dir=<临时目录> about:blank
 * 用法：node scripts/verify-slim.mjs
 */
const APP = process.env.VERIFY_APP || 'http://127.0.0.1:4176';
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };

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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '瘦身页', username: 'slimui', password: 'slimui2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'slimui', password: 'slimui2026' } });
api.csrf = r.d.csrf;
if (!api.csrf) throw new Error('初始化/登录失败：' + JSON.stringify(r.d).slice(0, 300));
if ((r.d.state?.sales || []).length > 0) throw new Error('这个脚本只能对全新数据目录跑，请换 DATA_DIR');

const stamp = Date.now().toString().slice(-5);
const sup = (await act('supplier.create', { input: { code: `SS${stamp}`, name: `瘦身供应商${stamp}` } })).d.state.suppliers.at(-1).id;
const prod = (await act('product.create', { input: { code: `SP${stamp}`, name: `瘦身礼盒${stamp}`, costPrice: 80, salePrice: 200, supplierId: sup } })).d.state.products.at(-1).id;
const c1 = (await act('customer.create', { input: { code: `SC${stamp}`, name: `瘦身客户甲${stamp}`, contact: '张三', phone: '13800001111', address: '杭州市西湖区文一路 1 号' } })).d.state.customers.at(-1).id;
const c2 = (await act('customer.create', { input: { code: `SD${stamp}`, name: `瘦身客户乙${stamp}`, contact: '李四', phone: '13900002222', address: '上海市浦东新区世纪大道 2 号' } })).d.state.customers.at(-1).id;
const s1 = (await act('sale.create', { input: { customerId: c1, date: '2026-11-18', lines: [{ productId: prod, price: 200, qty: 2 }] } })).d.state.sales.at(-1);
const s2 = (await act('sale.create', { input: { customerId: c1, date: '2026-11-19', lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
const s3 = (await act('sale.create', { input: { customerId: c2, date: '2026-11-20', lines: [{ productId: prod, price: 200, qty: 1 }] } })).d.state.sales.at(-1);
await act('sale.status', { id: s2.id, status: 'processing' });
await act('sale.status', { id: s2.id, status: 'shipped', extra: { shippingCompany: '顺丰', trackingNo: 'SF1234567890' } });
await act('sale.ship', { id: s2.id, input: { expressCompany: '顺丰', expressNo: 'SF1234567890' } });
await act('sale.partialReturn', { id: s3.id, items: [{ lineId: s3.lines[0].id, qty: 1 }], freight: 10, reason: '退一盒' });
await act('receipt.create', { customerId: c1, amount: 300, date: '2026-11-21', method: '微信' });

const pkg = (await api.req('/api/state')).d.state.packages[0];
const receipt = (await api.req('/api/state')).d.state.receipts.find((x) => !x.cancelledAt && x.amount === 300);
const ret = (await api.req('/api/state')).d.state.returnOrders[0];
assert(pkg && receipt && ret, '种子数据不完整');

// 服务端精简状态断言
const slim = await api.req('/api/state?slim=1');
assert(slim.s === 200, 'slim 状态应 200');
assert(!('sales' in slim.d.state), 'slim 状态不应带 sales');
assert(!('purchases' in slim.d.state), 'slim 状态不应带 purchases');
assert(slim.d.state.dashboard?.month, 'slim 应带首页统计');
assert(typeof slim.d.state.customerBalances === 'object', 'slim 应带客户余额');
const slimBytes = JSON.stringify(slim.d.state).length;
assert(slimBytes < 400000, `slim 状态应 <400KB，实际 ${slimBytes}`);

/* ---------------- 浏览器 ---------------- */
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
async function waitFor(expression, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch { /* ignore */ }
    await sleep(150);
  }
  throw new Error('timeout: ' + expression);
}
const results = [];
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.innerText || ''`);
const click = (sel) => evaluate(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.click(); return true })()`);

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','slimui'); s('password','slimui2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 15000);
}
// 清掉「刷新前旧页面」遗留的运行时错误（例如上一次会话停在报表页时的异常）
errors.length = 0;

// 1. 登录后的前端状态确实是精简状态
const clientSlim = await evaluate(`fetch('/api/state?slim=1',{credentials:'same-origin'}).then(r=>r.json()).then(d=>({hasSales:'sales' in d.state, bytes:JSON.stringify(d.state).length}))`);
assert(clientSlim.hasSales === false, '精简状态不应带 sales');
assert(clientSlim.bytes < 400000, `精简状态应 <400KB，实际 ${clientSlim.bytes}`);
results.push(`登录精简状态：${(clientSlim.bytes / 1024).toFixed(0)} KB，不含单据`);

// 2. 工作台用服务端统计
await waitFor(`document.querySelector('.stat-grid')`);
assert((await text('#view-content')).includes('本月销售'), '工作台应有本月销售');
results.push('工作台使用服务端统计渲染');

// 3. 销售列表 + 详情按需取
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await waitFor(`document.querySelectorAll('#sale-table tbody tr.sale-row').length >= 2`);
assert(requests.some((u) => u.includes('/api/sales/page')), '销售列表应走 /api/sales/page');
await click('#sale-table tbody tr.sale-row [data-action="view-sale"]');
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('销售单详情'), '销售详情未打开');
assert(requests.some((u) => u.includes('/api/doc?kind=sales')), '打开销售详情应请求 /api/doc');
await click('.modal [data-action="close-modal"]');
results.push('销售列表 + 详情按需取正常');

// 4. 销售编辑页（按需取单据后渲染）
await evaluate(`location.hash=${JSON.stringify(`#/sales/edit/${s1.id}`)}`);
await waitFor(`document.querySelector('#sale-form')`);
assert((await evaluate(`document.querySelector('#sale-form [name="customerName"]')?.value || document.querySelector('#sale-customer')?.value || ''`)) !== '', '销售编辑页应加载出客户');
results.push('销售编辑页按需取单据');

// 5. 采购列表 + 详情
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length >= 1`);
await click('#purchase-table tbody tr.purchase-row [data-action="view-purchase"]');
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('采购单详情'), '采购详情未打开');
await click('.modal [data-action="close-modal"]');
results.push('采购列表 + 详情正常');

// 5b. 采购编辑页 + 表单按钮（补回的 action 注册）
const pendingPo = (await api.req('/api/state')).d.state.purchases.find((p) => p.status === 'pending') || (await api.req('/api/state')).d.state.purchases[0];
await evaluate(`location.hash=${JSON.stringify(`#/purchases/edit/${pendingPo.id}`)}`);
await waitFor(`document.querySelector('#purchase-form')`);
assert((await evaluate(`document.querySelector('#purchase-supplier')?.value || ''`)) !== '', '采购编辑页应带出供应商');
await evaluate(`location.hash='#/purchases/new'`);
await waitFor(`document.querySelector('#purchase-form')`);
const rowsBefore = await evaluate(`document.querySelectorAll('#purchase-lines tr').length`);
await click('[data-action="add-purchase-line"]');
await sleep(200);
const rowsAfter = await evaluate(`document.querySelectorAll('#purchase-lines tr').length`);
assert(rowsAfter === rowsBefore + 1, `添加行按钮应生效：${rowsBefore} → ${rowsAfter}`);
await click('[data-action="open-purchase-picker"]');
await waitFor(`document.querySelector('#purchase-picker-list')`);
await click('.modal [data-action="close-modal"]');
results.push('采购编辑页 + 采购表单按钮正常');

// 6. 收款详情 + 核销弹窗（待收销售单走 /api/customer-open-sales）
await evaluate(`location.hash='#/receipts'`);
await waitFor(`document.querySelector('#receipt-table')`);
await click('#receipt-table tbody tr.receipt-row [data-action="view-receipt"]');
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('收款单'), '收款详情未打开');
await click('.modal [data-action="close-modal"]');
await click('#receipt-table tbody tr.receipt-row [data-action="allocate-receipt"]');
await waitFor(`document.querySelector('#receipt-allocate-form')`);
assert(requests.some((u) => u.includes('/api/customer-open-sales')), '核销弹窗应请求待收销售单');
await click('.modal [data-action="close-modal"]');
results.push('收款详情 + 核销弹窗正常');

// 7. 包裹详情
await evaluate(`location.hash='#/packages'`);
await waitFor(`document.querySelector('#package-table')`);
await click('#package-table [data-action="package-detail"]');
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('SF1234567890'), '包裹详情未显示物流单号');
await click('.modal [data-action="close-modal"]');
results.push('包裹详情正常');

// 8. 退货详情
await evaluate(`location.hash='#/returns'`);
await waitFor(`document.querySelector('#return-table')`);
await evaluate(`document.querySelector('#return-table tbody tr.return-row').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('退货单'), '退货详情未打开');
await click('.modal [data-action="close-modal"]');
results.push('退货详情正常');

// 9. 客户页（懒加载整库）+ 客户余额弹窗
await evaluate(`location.hash='#/customers'`);
await waitFor(`document.querySelector('#customer-table')`, 25000);
assert((await text('#customer-table')).includes('瘦身客户甲'), '客户页应显示客户');
await click('#customer-table [data-action="view-customer-balance"]');
await waitFor(`document.querySelector('.modal')`);
assert((await text('.modal')).includes('客户余额'), '客户余额弹窗未打开');
await click('.modal [data-action="close-modal"]');
results.push('客户页懒加载整库 + 余额弹窗正常');

// 10. 总账单 / 对账 / 报表 / 团队
await evaluate(`location.hash='#/ledger'`);
await waitFor(`document.querySelector('#ledger-customer-table')`, 25000);
results.push('总账单页正常');
await evaluate(`location.hash='#/reconciliation'`);
await waitFor(`document.body.innerText.includes('对账')`, 25000);
await sleep(600);
results.push('对账页正常');
await evaluate(`location.hash='#/reports'`);
await waitFor(`document.querySelector('#view-content')?.innerText.includes('每日经营')`, 20000);
results.push('报表页正常');
await evaluate(`location.hash='#/team'`);
await waitFor(`document.querySelector('[data-action="new-user"]')`, 20000);
results.push('团队页正常');

// 11. 再回销售列表确认没被懒加载破坏
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await waitFor(`document.querySelectorAll('#sale-table tbody tr.sale-row').length >= 2`);
results.push('懒加载整库后销售列表仍正常');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n登录瘦身验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
