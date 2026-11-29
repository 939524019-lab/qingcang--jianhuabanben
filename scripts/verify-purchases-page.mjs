/**
 * v2.89（登录瘦身第 1 步）验证：采购列表改调 /api/purchases/page。
 *
 * 前置：临时实例 4176（全新 DATA_DIR）+ Edge 9223 调试端口，例如：
 *   $env:PORT=4176; $env:DATA_DIR="E:\春节进销存系统\tmp-ui-purchases"; node server.js
 *   msedge.exe --headless=new --remote-debugging-port=9223 --user-data-dir=<临时目录> about:blank
 * 用法：
 *   node scripts/verify-purchases-page.mjs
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
if (r.d.needsSetup) r = await api.req('/api/setup', { method: 'POST', body: { name: '采购分页', username: 'popage', password: 'purchase2026' } });
else r = await api.req('/api/login', { method: 'POST', body: { username: 'popage', password: 'purchase2026' } });
api.csrf = r.d.csrf;
if (!api.csrf) throw new Error('初始化/登录失败：' + JSON.stringify(r.d).slice(0, 300));
if ((r.d.state?.purchases || []).length > 0) throw new Error('这个脚本只能对全新数据目录跑（当前已有采购单），请换一个临时 DATA_DIR 再启动实例');

const stamp = Date.now().toString().slice(-5);
const sup = (await act('supplier.create', { input: { code: `PS${stamp}`, name: `采购分页供应商${stamp}` } })).d.state.suppliers.at(-1).id;
const prod = (await act('product.create', { input: { code: `PP${stamp}`, name: `采购分页礼盒${stamp}`, costPrice: 50, salePrice: 100 } })).d.state.products.at(-1).id;
const cust = (await act('customer.create', { input: { code: `PC${stamp}`, name: `采购分页客户${stamp}` } })).d.state.customers.at(-1).id;
await act('purchase.create', { input: { supplierId: sup, date: '2026-11-01', lines: [{ productId: prod, cost: 50, qty: 1 }], note: '已取消样本' } })
  .then((res) => {
    const id = res.d.state.purchases.at(-1).id;
    return act('purchase.status', { id, status: 'cancelled', extra: {}, options: { skipFlow: true } });
  });
const created = [];
for (let i = 0; i < 120; i += 1) {
  const res = await act('purchase.create', { input: { supplierId: sup, date: '2026-11-18', lines: [{ productId: prod, cost: 50, qty: 1 }] } });
  created.push(res.d.state.purchases.at(-1));
}
const DATA_TOTAL = 121;      // 含 1 张已取消
const ACTIVE_TOTAL = 120;    // 有效采购单
const AMOUNT = 6000;         // 120 × 50；已取消不计
const target = created[57];  // 用来验证关键词搜索的单号

const apiPage = await api.req('/api/purchases/page?page=1&size=50');
assert(apiPage.s === 200, '分页接口应 200');
assert(apiPage.d.total === DATA_TOTAL, `接口 total 应为 ${DATA_TOTAL}，实际 ${apiPage.d.total}`);
assert(apiPage.d.pages === 3, `应 3 页，实际 ${apiPage.d.pages}`);
assert(Math.abs(apiPage.d.sums.amount - AMOUNT) < 0.005, `合计应 ${AMOUNT}（不含已取消），实际 ${apiPage.d.sums.amount}`);
assert(apiPage.d.stats && apiPage.d.stats.count === ACTIVE_TOTAL, `stats.count 应为 ${ACTIVE_TOTAL}，实际 ${apiPage.d.stats?.count}`);
assert(apiPage.d.stats.creators.includes('采购分页'), 'stats.creators 应含制单人');
assert(apiPage.d.rows[0].linesCount === 1 && 'customerBalance' in apiPage.d.rows[0], '当页行应含 linesCount/customerBalance');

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
const rowCount = () => evaluate(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length`);
const text = (sel) => evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
const results = [];

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','popage'); s('password','purchase2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 15000);
}
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 50`);

// 1. 列表确实走接口
assert(requests.some((u) => u.includes('/api/purchases/page')), '页面应请求 /api/purchases/page');
results.push('列表改调 /api/purchases/page');

// 2. 首页 50 行 + 总数/页数 + 合计
assert((await rowCount()) === 50, `首页应 50 行，实际 ${await rowCount()}`);
const countText = await text('#purchase-count');
assert(countText.includes(String(DATA_TOTAL)), `总数应 ${DATA_TOTAL}：${countText}`);
const pagerText = await text('#purchase-table-pager');
assert(pagerText.includes('第 1/3 页'), `分页信息不对：${pagerText}`);
const sumText = await text('#purchase-sum');
assert(sumText.includes('6,000.00') || sumText.includes('6000.00'), `合计应 6000（不含已取消）：${sumText}`);
results.push(`首页 50 行 · 共 ${DATA_TOTAL} 张 / 3 页 · 合计不含已取消`);

// 3. 统计卡来自接口
const statAmount = await text('#purchase-stat-amount');
const statPending = await text('#purchase-stat-pending');
assert(statAmount.includes('6,000.00') || statAmount.includes('6000.00'), `采购金额卡应 6000：${statAmount}`);
assert(statPending.includes(String(ACTIVE_TOTAL)), `待下单卡应 ${ACTIVE_TOTAL}：${statPending}`);
results.push('统计卡/制单人由接口返回（不依赖整库）');

// 4. 翻页
await evaluate(`(() => { const b=[...document.querySelectorAll('#purchase-table-pager [data-action="purchase-page"]')].find(x=>x.textContent.includes('下一页')); b.click(); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 50`);
assert((await text('#purchase-table-pager')).includes('第 2/3 页'), '应到第 2 页');
await evaluate(`(() => { const b=[...document.querySelectorAll('#purchase-table-pager [data-action="purchase-page"]')].find(x=>x.textContent.includes('末页')); b.click(); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 21`);
results.push('翻页正常：第 2 页 50 行、末页 21 行');

// 5. 关键词筛选（服务端）
await evaluate(`(() => { const el=document.querySelector('[data-filter-key="keyword"]'); el.value=${JSON.stringify(target.no)}; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 1`);
const filteredCount = await text('#purchase-count');
assert(filteredCount.includes('共 1 张'), `关键词筛选后应 1 张：${filteredCount}`);
results.push('关键词筛选走服务端（命中单号 1 张）');

// 6. 状态筛选：已取消不计合计，但仍能查到（先清掉关键词，避免两个条件叠加）
await evaluate(`(() => { const el=document.querySelector('[data-filter-key="keyword"]'); el.value=''; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(600);
await evaluate(`(() => { const el=document.querySelector('select[data-filter-key="status"]'); el.value='cancelled'; el.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 1`);
const cancelledSum = await text('#purchase-sum');
assert(cancelledSum.includes('0.00'), `已取消筛选合计应 0.00：${cancelledSum}`);
results.push('状态筛选正常；已取消不计入合计');

// 7. 清空筛选恢复
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="purchase-table"]')?.click()`);
await sleep(900);
await waitFor(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length === 50`);
results.push('清空筛选恢复第 1 页 50 行');

// 8. 勾选：批量条显示数量与合计
await evaluate(`(() => { const b=document.querySelector('#purchase-table .purchase-select'); b.checked = true; b.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(300);
const batchText = await text('#purchase-batch-info');
assert(batchText.includes('已选 1 张') && batchText.includes('50'), `批量条应显示已选 1 张 / 合计 50：${batchText}`);
await evaluate(`document.querySelector('[data-action="clear-purchase-selection"]').click()`);
results.push('勾选合计正常，清空选择可用');

// 9. 右键菜单 + 详情仍可用
const firstNo = await text('#purchase-table tbody tr.purchase-row .code-text');
await evaluate(`(() => {
  const row = document.querySelector('#purchase-table tbody tr.purchase-row');
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }));
  return true;
})()`);
await waitFor(`document.querySelector('#purchase-context-menu')`);
const menuText = await text('#purchase-context-menu');
assert(menuText.includes('查看详情') && menuText.includes('打印采购单'), `右键菜单内容不对：${menuText}`);
await evaluate(`document.querySelector('#purchase-context-menu [data-action="view-purchase"]').click()`);
await waitFor(`document.querySelector('.modal')`);
const modalText = await evaluate(`document.querySelector('.modal').innerText`);
assert(modalText.includes('采购单详情') && modalText.includes(firstNo), `详情弹窗内容不对：${modalText.slice(0, 120)}`);
assert(modalText.includes('供应商'), '详情弹窗应含供应商信息');
await evaluate(`document.querySelector('.modal [data-action="close-modal"]')?.click()`);
results.push('右键菜单与详情弹窗正常');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n采购列表分页验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
