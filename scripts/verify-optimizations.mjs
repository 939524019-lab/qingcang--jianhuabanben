/** 端到端验证本轮优化：收款流水、卡片点击、组合筛选、复制上一张、采购自动带入。自备数据。 */
const CDP = 'http://127.0.0.1:9223';
const APP = 'http://127.0.0.1:4176';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- API 客户端（沿用服务端会话）----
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

// 初始化（若已初始化则登录）
let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) {
  r = await api.req('/api/setup', { method: 'POST', body: { name: '验证', username: 'vadmin', password: 'verify2026' } });
} else {
  r = await api.req('/api/login', { method: 'POST', body: { username: 'vadmin', password: 'verify2026' } });
}
api.csrf = r.d.csrf;

async function act(type, payload) { return api.req('/api/action', { method: 'POST', body: { type, payload } }); }

// 准备基础数据
let st = r.d.state;
if (!st.customers.length) await act('customer.create', { input: { code: 'C001', name: '测试客户', contact: '张三', phone: '13800000000' } });
if (!st.suppliers.length) await act('supplier.create', { input: { code: 'S001', name: '测试供应商' } });
if (!st.products.length) {
  await act('product.create', { input: { code: 'GIFT-001', name: '精装礼盒', costPrice: 100, salePrice: 200, unit: '盒' } });
  await act('product.create', { input: { code: 'ITEM-001', name: '曲奇饼干', costPrice: 20, salePrice: 40, unit: '盒' } });
}
st = (await api.req('/api/state')).d.state;
const cust = st.customers[0].id;
const prod = st.products.find((p) => p.code === 'GIFT-001').id;
const prod2 = st.products.find((p) => p.code === 'ITEM-001').id;

// 建一张未收清的销售单（专用）
const created = await act('sale.create', { input: { customerId: cust, received: 0, lines: [{ productId: prod, qty: 1, price: 200 }], note: '验证单' } });
const sale = created.d.state.sales.find((s) => s.note === '验证单');
const saleId = sale.id;
console.log('seeded sale', sale.no, 'received', sale.received, 'total', sale.totalAmount);

// ---- 浏览器 ----
const targets = await fetch(`${CDP}/json/list`).then((res) => res.json());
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
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };
const results = [];

await send('Page.enable');
await send('Runtime.enable');

// 登录页处理
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','vadmin'); s('password','verify2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await sleep(500);

// 1. 工作台卡片可点击
const cards = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('.stat-card')].map(c => ({ tag: c.tagName, nav: c.dataset.nav || '' })))`));
assert(cards.length === 4 && cards.every((c) => c.tag === 'BUTTON' && c.nav), '四个卡片应是带跳转的按钮');
results.push('工作台 4 个卡片可点击跳转');

// 2. 点“待收款”自动筛选未收清
await evaluate(`document.querySelectorAll('.stat-card')[3].click()`);
await waitFor(`location.hash.includes('/sales')`, 8000);
await sleep(900);
const payVal = await evaluate(`document.querySelector('[data-filter-table="sale-table"][data-filter-key="payment"]')?.value`);
assert(payVal === 'unpaid', '点“待收款”应自动筛选未收清');
results.push('点待收款自动带筛选');

// 3. 搜索框生效 + chips
const before = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden])').length`);
await evaluate(`(() => { const el=document.querySelector('[data-filter-table="sale-table"][data-filter-key="keyword"]'); el.value='不存在的关键字xyz'; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(400);
const afterSearch = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden])').length`);
assert(before > 0 && afterSearch === 0, `搜索应生效：${before} -> ${afterSearch}`);
const chip = await evaluate(`document.querySelector('#sale-table-chips')?.innerText || ''`);
assert(chip.includes('关键词'), '应显示关键词 chip');
results.push('搜索生效并显示条件 chip');

// 清空，组合筛选
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="sale-table"]')?.click()`);
await sleep(400);
await evaluate(`(() => {
  const status = document.querySelector('[data-filter-table="sale-table"][data-filter-key="status"]');
  status.value = 'pending'; status.dispatchEvent(new Event('change',{bubbles:true}));
  const min = document.querySelector('[data-filter-table="sale-table"][data-filter-key="amountMin"]');
  min.value = '100'; min.dispatchEvent(new Event('input',{bubbles:true}));
  return true;
})()`);
await sleep(400);
const combo = JSON.parse(await evaluate(`JSON.stringify({ chips: document.querySelector('#sale-table-chips')?.innerText || '', sum: document.querySelector('#sale-sum')?.textContent || '' })`));
assert(combo.chips.includes('订单状态') && combo.chips.includes('金额≥'), '组合筛选同时生效');
results.push('多条件组合筛选 + 合计');

// 4. 列表直接记收款，且流水累加
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="sale-table"]')?.click()`);
await sleep(400);
const payBtnClicked = await evaluate(`(() => {
  const btn = [...document.querySelectorAll('#sale-table [data-action="sale-payment"]')].find(b => b.dataset.id === '${saleId}');
  if (!btn) return false; btn.click(); return true;
})()`);
assert(payBtnClicked, '验证单行应有“记收款”按钮');
await waitFor(`document.querySelector('#sale-payment-form')`);
assert(await evaluate(`document.querySelector('.modal-head h2')?.textContent.includes('记一笔收款')`), '弹窗标题应为记一笔收款');
await evaluate(`(() => { const f=document.querySelector('#sale-payment-form'); f.querySelector('[name="amount"]').value='120'; f.querySelector('[name="note"]').value='首款'; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(1600);
const afterPay = JSON.parse(await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>{const s=d.state.sales.find(x=>x.id==='${saleId}'); return JSON.stringify({received:s.received, payments:s.payments.length, lastNote:s.payments.at(-1)?.note})})`));
assert(afterPay.received === 120 && afterPay.payments === 1 && afterPay.lastNote === '首款', `收款应为 120 且有流水：${JSON.stringify(afterPay)}`);
results.push('收款按流水记录（120，含方式/备注）');

// 再记一笔，验证累加不覆盖
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="sale-payment"]')].find(x=>x.dataset.id==='${saleId}'); if(b) b.click(); return true })()`);
await waitFor(`document.querySelector('#sale-payment-form')`);
await evaluate(`(() => { const f=document.querySelector('#sale-payment-form'); f.querySelector('[name="amount"]').value='80'; f.querySelector('[name="method"]').value='微信'; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(1600);
const afterPay2 = JSON.parse(await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>{const s=d.state.sales.find(x=>x.id==='${saleId}'); return JSON.stringify({received:s.received, payments:s.payments.length, total:s.totalAmount})})`));
assert(afterPay2.received === 200 && afterPay2.payments === 2, `收款应累加到 200 且 2 笔：${JSON.stringify(afterPay2)}`);
results.push('第二次收款累加（80+120=200，不覆盖）');

// 5. 详情页显示收款流水
await evaluate(`location.hash='#/sales'`);
await sleep(700);
await evaluate(`(() => { const b=[...document.querySelectorAll('#sale-table [data-action="view-sale"]')].find(x=>x.dataset.id==='${saleId}'); if(b) b.click(); return true })()`);
await sleep(800);
const detail = await evaluate(`document.querySelector('.modal')?.innerText || ''`);
assert(detail.includes('收款记录') && detail.includes('首款') && detail.includes('微信'), '详情应显示收款流水');
results.push('详情页显示收款流水');

// 6. 复制上一张
await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
assert(await evaluate(`Boolean(document.querySelector('[data-action="copy-last-sale"]'))`), '应有复制上一张按钮');
await evaluate(`document.querySelector('[data-action="copy-last-sale"]').click()`);
await sleep(500);
const copied = await evaluate(`document.querySelectorAll('#sale-lines tr[data-product-id]:not([data-product-id=""])').length`);
assert(copied > 0, '复制上一张应带入商品行');
results.push('复制上一张销售单');

// 7. 采购自动带入
await evaluate(`location.hash='#/purchases/new'`);
await waitFor(`document.querySelector('#purchase-form')`);
await evaluate(`(() => { const s=document.querySelector('#purchase-sales'); if(s.options.length<2) return false; s.value=s.options[1].value; s.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(600);
const plines = await evaluate(`document.querySelectorAll('#purchase-lines tr[data-product-id]:not([data-product-id=""])').length`);
assert(plines > 0, '选关联销售单应自动带入商品');
results.push('采购选销售单自动带入商品');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));

console.log('\n优化验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
