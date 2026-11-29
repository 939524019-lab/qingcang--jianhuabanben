/** 运费 UI 验证：表单输入、汇总重算、详情改运费、采购运费。 */
const CDP = 'http://127.0.0.1:9223';
const APP = 'http://127.0.0.1:4176';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = await fetch(`${CDP}/json/list`).then((r) => r.json());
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
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  const creds = (process.env.UI_USER ? [[process.env.UI_USER, process.env.UI_PASS]] : []).concat([
    ['fadmin', 'freight2026'], ['vadmin', 'verify2026'],
  ]);
  let logged = false;
  for (const [user, pass] of creds) {
    await evaluate(`(() => { const f=document.querySelector('#login-form'); if(!f) return false; const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username',${JSON.stringify(user)}); s('password',${JSON.stringify(pass)}); f.querySelector('button[type=submit]').click(); return true })()`);
    await sleep(1800);
    logged = await evaluate(`Boolean(document.querySelector('.topbar'))`);
    if (logged) break;
    if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) continue;
  }
  assert(logged, '登录失败');
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await sleep(400);

// 1. 新建销售单：输入运费后订单金额重算
await evaluate(`location.hash='#/sales/new'`);
await waitFor(`document.querySelector('#sale-form')`);
assert(await evaluate(`Boolean(document.querySelector('#sale-freight') && document.querySelector('#sale-freight-cost'))`), '销售表单应有运费和实付运费输入框');
await evaluate(`(() => { const el=document.querySelector('#sale-freight'); el.value='50'; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const sumAfter = await evaluate(`document.querySelector('#sale-sum-amount')?.textContent`);
assert(sumAfter.includes('50.00'), `订单金额应包含运费：${sumAfter}`);
results.push('销售表单运费实时计入订单金额');

// 2. 销售详情显示运费并可修改
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await evaluate(`(() => { const b=document.querySelector('#sale-table [data-action="view-sale"]'); b.click(); return true })()`);
await waitFor(`document.querySelector('.modal')`);
const detailText = await evaluate(`document.querySelector('.modal')?.innerText || ''`);
assert(detailText.includes('运费'), '详情应显示运费');
assert(await evaluate(`Boolean(document.querySelector('[data-action="edit-sale-freight"]'))`), '详情应有修改运费按钮');
results.push('销售详情显示运费并带修改入口');

const freightBtnId = await evaluate(`document.querySelector('[data-action="edit-sale-freight"]')?.dataset.id || ''`);
assert(freightBtnId, '修改运费按钮缺少单据 ID');
await evaluate(`document.querySelector('[data-action="edit-sale-freight"]').click()`);
await waitFor(`document.querySelector('#sale-freight-form')`);
await evaluate(`(() => { const f=document.querySelector('#sale-freight-form'); f.querySelector('[name="freight"]').value='88'; f.querySelector('[name="freightCost"]').value='66'; document.querySelector('.modal-foot button[type=submit]').click(); return true })()`);
await sleep(1800);
const after = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>{const s=d.state.sales.find(x=>x.id===${JSON.stringify(freightBtnId)}); return JSON.stringify({freight:s.freight,freightCost:s.freightCost,total:s.totalAmount,goods:s.goodsAmount})})`);
const a = JSON.parse(after);
assert(a.freight === 88 && a.freightCost === 66, `运费未保存：${after}`);
assert(a.total === a.goods + 88, `金额未重算：${after}`);
results.push('详情改运费成功并重算金额');

// 3. 采购表单运费
await evaluate(`document.querySelector('[data-action="close-modal"]')?.click()`);
await evaluate(`location.hash='#/purchases/new'`);
await waitFor(`document.querySelector('#purchase-form')`);
assert(await evaluate(`Boolean(document.querySelector('#purchase-freight'))`), '采购表单应有运费输入框');
await evaluate(`(() => { const el=document.querySelector('#purchase-freight'); el.value='40'; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(300);
const pSum = await evaluate(`document.querySelector('#purchase-sum-amount')?.textContent`);
assert(pSum.includes('40.00'), `采购金额应包含运费：${pSum}`);
results.push('采购表单运费计入采购金额');

// 4. 采购详情显示运费
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await evaluate(`document.querySelector('#purchase-table [data-action="view-purchase"]').click()`);
await waitFor(`document.querySelector('.modal')`);
const pDetail = await evaluate(`document.querySelector('.modal')?.innerText || ''`);
assert(pDetail.includes('运费'), '采购详情应显示运费');
assert(await evaluate(`Boolean(document.querySelector('[data-action="edit-purchase-freight"]'))`), '采购详情应有修改运费入口');
results.push('采购详情显示运费并带修改入口');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n运费 UI 验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
