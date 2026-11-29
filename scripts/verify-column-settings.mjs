/** 验证列设置：调整列顺序并持久化。 */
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
await send('Page.navigate', { url: `${APP}/?v=${Date.now()}#/sales` });
await sleep(1800);
if (await evaluate(`Boolean(document.querySelector('#login-form'))`)) {
  await evaluate(`(() => { const f=document.querySelector('#login-form'); const s=(n,v)=>{const e=f.querySelector('[name='+n+']');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}; s('username','fadmin'); s('password','formux2026'); f.querySelector('button[type=submit]').click(); return true })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}
await evaluate(`location.hash='#/sales'`);
await waitFor(`document.querySelector('#sale-table')`);
await sleep(600);

const headerIndex = (label) => `[...document.querySelectorAll('#sale-table thead th')].findIndex(th=>th.textContent.trim()===${JSON.stringify(label)})`;
const before = await evaluate(headerIndex('运费'));
await evaluate(`document.querySelector('[data-action="open-column-settings"]').click()`);
await waitFor(`document.querySelector('#col-setting-list')`);
await evaluate(`document.querySelector('[data-action="move-sale-column"][data-key="freight"][data-dir="up"]').click()`);
await sleep(200);
await evaluate(`document.querySelector('[data-action="save-sale-columns"]').click()`);
await sleep(500);
const after = await evaluate(headerIndex('运费'));
assert(after === before - 1, `运费列应前移一位：${before} → ${after}`);
const cells = await evaluate(`document.querySelector('#sale-table tbody tr.sale-row')?.children.length || 0`);
assert(cells === 13, `数据行应有 13 列，实际 ${cells}`);
console.log('✓ 列设置：运费列前移并保存');
assert(errors.length === 0, '页面无脚本错误：' + errors.join(' | '));
ws.close();
