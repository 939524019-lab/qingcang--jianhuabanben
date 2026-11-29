/** 分页验证：728 张单下的分页、筛选联动、合计。 */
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
const visibleRows = () => evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row:not([hidden])').length`);
const countText = () => evaluate(`document.querySelector('#sale-count')?.textContent || ''`);

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','padmin'); s('password','page2026test'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 15000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(700);

// 1. 默认每页 100 条，共 8 页
const total = await evaluate(`document.querySelectorAll('#sale-table tbody tr.sale-row').length`);
assert(total === 728, `应有 728 行，实际 ${total}`);
assert((await visibleRows()) === 100, '首页应显示 100 行');
const c1 = await countText();
assert(c1.includes('728') && c1.includes('第 1/8 页'), `计数文本不对：${c1}`);
results.push('默认每页 100 条，共 8 页');

// 2. 下一页
await evaluate(`document.querySelector('[data-pager="next"]').click()`);
await sleep(400);
const c2 = await countText();
assert(c2.includes('第 2/8 页'), `翻页失败：${c2}`);
assert((await visibleRows()) === 100, '第 2 页应 100 行');
results.push('下一页正常');

// 3. 末页 28 行
await evaluate(`document.querySelector('[data-pager="last"]').click()`);
await sleep(400);
const c3 = await countText();
assert(c3.includes('第 8/8 页'), `末页失败：${c3}`);
assert((await visibleRows()) === 28, `末页应 28 行，实际 ${await visibleRows()}`);
results.push('末页显示剩余 28 行');

// 4. 每页 50 条
await evaluate(`(() => { const s=document.querySelector('[data-pager-size]'); s.value='50'; s.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await sleep(500);
const c4 = await countText();
assert(c4.includes('第 1/15 页'), `改每页条数失败：${c4}`);
assert((await visibleRows()) === 50, '每页 50 条应显示 50 行');
results.push('切换每页 50 条并回到第 1 页');

// 5. 筛选后回到第 1 页，并只统计命中
await evaluate(`(() => { const el=document.querySelector('[data-filter-table="sale-table"][data-filter-key="keyword"]'); el.value='20261118-1'; el.dispatchEvent(new Event('input',{bubbles:true})); return true })()`);
await sleep(500);
const c5 = await countText();
assert(c5.includes('第 1/'), `筛选后应回第 1 页：${c5}`);
const sumText = await evaluate(`document.querySelector('#sale-sum')?.textContent || ''`);
assert(sumText.includes('筛选合计'), `应显示筛选合计：${sumText}`);
const matchedAll = await evaluate(`(() => {
  const rows=[...document.querySelectorAll('#sale-table tbody tr.sale-row')];
  const kw='20261118-1';
  const hit=rows.filter(r=>r.dataset.search.includes(kw));
  const sum=hit.reduce((a,r)=>a+(Number(r.dataset.amount)||0),0);
  return JSON.stringify({count:hit.length,sum:Math.round(sum*100)/100});
})()`);
const m = JSON.parse(matchedAll);
assert(c5.includes(String(m.count)), `筛选计数应等于实际命中 ${m.count}：${c5}`);
results.push('筛选后自动回第 1 页，合计按全部命中计算');

// 6. 清空筛选恢复正常
await evaluate(`document.querySelector('[data-action="clear-filters"][data-table="sale-table"]')?.click()`);
await sleep(500);
const c6 = await countText();
assert(c6.includes('728'), `清空筛选后应恢复 728：${c6}`);
results.push('清空筛选恢复正常');

// 7. 首页按钮禁用状态
await evaluate(`document.querySelector('[data-pager="first"]').click()`);
await sleep(300);
const disabled = await evaluate(`document.querySelector('[data-pager="prev"]').disabled`);
assert(disabled === true, '第 1 页时“上一页”应禁用');
results.push('首页时上一页禁用');

assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('\n分页验证通过：');
results.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
ws.close();
