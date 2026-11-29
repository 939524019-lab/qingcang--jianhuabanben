/** 验证已付款采购单可查询、可单删/批量删。 */
const CDP = 'http://127.0.0.1:9223';
const APP = 'http://127.0.0.1:4176';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };
await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/dashboard` });
await sleep(1600);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','payadmin'); s('password','pay2026xx'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/purchases'`);
await waitFor(`document.querySelector('#purchase-table')`);
await sleep(500);
// 已付款快捷筛选
await evaluate(`document.querySelector('[data-action="purchase-filter-paid"]').click()`);
await sleep(500);
const rows = await evaluate(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length`);
assert(rows >= 1, `已付款筛选应有结果，实际 ${rows}`);
// 勾选并批量删除
await evaluate(`(() => { const b=document.querySelector('.purchase-select'); b.checked=true; b.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
await waitFor(`!document.querySelector('#purchase-batch-bar').hidden`);
await evaluate(`document.querySelector('[data-action="purchase-batch-delete"]').click()`);
await waitFor(`document.querySelector('.modal')`);
const text = await evaluate(`document.querySelector('.modal-body').innerText`);
assert(text.includes('已付款合计') && text.includes('200'), `删除弹窗应显示已付款合计：${text}`);
await evaluate(`document.querySelector('.modal-foot [data-action="run-confirm"]').click()`);
await sleep(900);
const left = await evaluate(`document.querySelectorAll('#purchase-table tbody tr.purchase-row').length`);
assert(left === 0, `已付款采购单应删除，剩 ${left}`);
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
console.log('已付款采购单查询+批量删除验证通过');
ws.close();
