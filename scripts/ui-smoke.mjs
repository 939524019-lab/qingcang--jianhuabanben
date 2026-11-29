/**
 * 礼盒协作版真实浏览器冒烟测试。
 * 前置：4178 演示服务、Edge 9223 调试端口。
 * 用法：node scripts/ui-smoke.mjs
 */
const APP = 'http://127.0.0.1:4178';
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await fetch(`${CDP}/json/list`).then((r) => r.json());
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('找不到浏览器页面');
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
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`超时 ${method}`)); } }, 15000);
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, timeout = 9000, label = expression) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await evaluate(`Boolean(${expression})`)) return true; } catch { /* navigating */ }
    await sleep(120);
  }
  throw new Error(`等待超时：${label}`);
}
async function setValue(selector, value) {
  const ok = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false;
    el.focus(); el.value = ${JSON.stringify(String(value))};
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`找不到输入框 ${selector}`);
  await sleep(70);
}
async function click(selector) {
  const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  if (!ok) throw new Error(`找不到元素 ${selector}`);
  await sleep(200);
}
function assert(condition, message) { if (!condition) throw new Error(`断言失败：${message}`); }

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
await send('Network.clearBrowserCookies');
await send('Emulation.clearDeviceMetricsOverride');
await send('Emulation.setEmulatedMedia', { media: 'screen' });
await send('Page.navigate', { url: `${APP}/?smoke=${Date.now()}#/dashboard` });
await sleep(1000);
await waitFor(`document.querySelector('#login-form')`, 10000, '登录页');
await setValue('#login-form [name="username"]', 'wangming');
await setValue('#login-form [name="password"]', 'demo2026');
await click('#login-form button[type="submit"]');
await waitFor(`document.querySelector('.topbar')`, 10000, '登录后工作台');
const results = ['管理员登录'];

// 新建商品
await evaluate(`location.hash='#/products'`);
await waitFor(`document.querySelector('#product-table')`);
await click('[data-action="new-product"]');
await waitFor(`document.querySelector('#product-form')`);
await setValue('#product-form [name="code"]', 'UI-GIFT-001');
await setValue('#product-form [name="name"]', 'UI 测试礼盒');
await setValue('#product-form [name="spec"]', '测试规格');
await setValue('#product-form [name="costPrice"]', '10');
await setValue('#product-form [name="salePrice"]', '20');
await click('.modal-foot button[type="submit"]');
await waitFor(`!document.querySelector('.modal')`, 8000, '商品弹窗关闭');
let state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
assert(state.products.some((p) => p.code === 'UI-GIFT-001'), '商品应创建');
results.push('新增商品');

// 新建客户
await evaluate(`location.hash='#/customers'`);
await waitFor(`document.querySelector('#customer-table')`);
await click('[data-action="new-customer"]');
await waitFor(`document.querySelector('#customer-form')`);
await setValue('#customer-form [name="name"]', 'UI 测试客户');
await setValue('#customer-form [name="contact"]', '测试联系人');
await setValue('#customer-form [name="phone"]', '13500001111');
await setValue('#customer-form [name="address"]', '测试收货地址 1 号');
await click('.modal-foot button[type="submit"]');
await waitFor(`!document.querySelector('.modal')`, 8000, '客户弹窗关闭');
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const customer = state.customers.find((c) => c.name === 'UI 测试客户');
assert(customer, '客户应创建');
results.push('新增客户');

// 新建销售单
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
await evaluate(`(() => { const s=document.querySelector('#sale-customer'); const o=[...s.options].find(x=>x.textContent.includes('UI 测试客户')); s.value=o.value; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
await setValue('.sale-line-code', 'UI-GIFT-001');
await setValue('.sale-line-qty', '3');
await setValue('#sale-received', '20');
await click('[data-action="save-sale"]');
await waitFor(`location.hash.includes('/sales')`, 9000, '销售单保存跳转');
await sleep(600);
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const sale = state.sales.find((s) => s.customerName === 'UI 测试客户');
assert(sale, '销售单应创建');
assert(sale.totalAmount === 60 && sale.totalCost === 30 && sale.profit === 30, '销售金额/成本/毛利应正确');
results.push('无库存销售开单');

// 更新收款 + 状态
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await evaluate(`(() => { const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.dataset.search.includes('ui 测试客户')); row.querySelector('[data-action="view-sale"]').click(); return true; })()`);
await waitFor(`document.querySelector('#sale-payment-form, [data-action="sale-payment"]')`);
await click('[data-action="sale-payment"]');
await waitFor(`document.querySelector('#sale-payment-form')`);
await setValue('#sale-payment-form [name="received"]', '40');
await click('.modal-foot button[type="submit"]');
await sleep(800);
await evaluate(`(() => { const row=[...document.querySelectorAll('#sale-table tbody tr.sale-row')].find(r=>r.dataset.search.includes('ui 测试客户')); row.querySelector('[data-action="view-sale"]').click(); return true; })()`);
await waitFor(`document.querySelector('[data-action="sale-status"][data-status="purchasing"]')`);
await click('[data-action="sale-status"][data-status="purchasing"]');
await waitFor(`document.querySelector('#sale-status-form')`);
await click('.modal-foot button[type="submit"]');
await sleep(800);
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const paidSale = state.sales.find((s) => s.id === sale.id);
assert(paidSale.received === 40, '收款应更新');
assert(paidSale.status === 'processing', '状态应更新为处理中');
results.push('销售收款与状态');

// 新建采购单
await evaluate(`location.hash='#/purchases/new'`);
await waitFor(`document.querySelector('#purchase-form')`);
await evaluate(`(() => { const s=document.querySelector('#purchase-supplier'); s.value=s.options[1].value; s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
await setValue('.purchase-line-code', 'UI-GIFT-001');
await setValue('.purchase-line-qty', '3');
await click('[data-action="save-purchase"]');
await waitFor(`location.hash.includes('/purchases')`, 9000, '采购单保存跳转');
await sleep(600);
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
const po = state.purchases.find((p) => p.lines.some((l) => l.code === 'UI-GIFT-001'));
assert(po, '采购单应创建');
assert(po.totalAmount === 30, '采购金额应为 30');
results.push('无仓库采购单');

// 报表
await evaluate(`location.hash='#/reports'`);
await waitFor(`document.querySelector('#view-content').innerText.includes('每日经营')`);
results.push('经营报表');

// 团队新增成员
await evaluate(`location.hash='#/team'`);
await waitFor(`document.querySelector('[data-action="new-user"]')`);
await click('[data-action="new-user"]');
await waitFor(`document.querySelector('#user-form')`);
await setValue('#user-form [name="name"]', 'UI 成员');
await setValue('#user-form [name="username"]', 'uimember');
await setValue('#user-form [name="password"]', 'uimember2026');
await click('.modal-foot button[type="submit"]');
await waitFor(`!document.querySelector('.modal')`, 8000, '成员弹窗关闭');
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
assert(state.users.some((u) => u.username === 'uimember'), '成员应创建');
assert(state.audit.some((a) => a.action === 'user.create'), '审计应有新增成员');
results.push('团队账号管理');

// 刷新持久化
await send('Page.reload');
await waitFor(`document.querySelector('.topbar')`, 10000, '刷新后工作台');
state = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state)`);
assert(state.products.some((p) => p.code === 'UI-GIFT-001'), '刷新后商品仍在');
assert(state.sales.some((s) => s.id === sale.id), '刷新后销售单仍在');
results.push('刷新持久化');

assert(errors.length === 0, `页面脚本错误：${errors.join(' | ')}`);
console.log('UI 冒烟测试通过：');
results.forEach((r, i) => console.log(`  ${i + 1}. ${r}`));
console.log(`测试销售单：${sale.no}；测试采购单：${po.no}`);
ws.close();
