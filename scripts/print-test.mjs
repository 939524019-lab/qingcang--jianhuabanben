/** 检查礼盒版打印样式并生成 PDF。用法：node scripts/print-test.mjs */
import fs from 'node:fs/promises';

const CDP = 'http://127.0.0.1:9223';
const APP = 'http://127.0.0.1:4178';
const targets = await fetch(`${CDP}/json/list`).then((r) => r.json());
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('没有页面');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => reject(new Error(`timeout ${method}`)), 15000);
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1416, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `${APP}/?print=1#/sales` });
await sleep(1200);
await evaluate(`window.print = () => {}; document.querySelector('[data-action="print-sale"]').click(); true`);
await sleep(400);
await send('Emulation.setEmulatedMedia', { media: 'print' });
await sleep(200);
const check = await evaluate(`JSON.stringify((() => {
  const app = document.querySelector('.app-shell');
  const area = document.querySelector('#print-area');
  const doc = document.querySelector('.print-doc');
  const table = document.querySelector('.print-doc .doc-table');
  return {
    appDisplay: getComputedStyle(app).display,
    areaDisplay: getComputedStyle(area).display,
    docHeight: doc ? Math.round(doc.getBoundingClientRect().height) : 0,
    tableHeight: table ? Math.round(table.getBoundingClientRect().height) : 0,
    docText: doc ? doc.innerText.slice(0, 100) : '',
  };
})())`);
console.log(check);
const info = JSON.parse(check);
if (info.appDisplay !== 'none') throw new Error('打印时应用界面应隐藏');
if (info.areaDisplay === 'none') throw new Error('打印区域应显示');
if (info.docHeight < 300) throw new Error('打印内容高度异常');
if (!info.docText.replace(/\s+/g, '').includes('销售单')) throw new Error('打印内容缺少销售单');

const pdf = await send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, paperWidth: 8.27, paperHeight: 11.69 });
await fs.writeFile('_print-test.pdf', Buffer.from(pdf.data, 'base64'));
console.log('打印测试通过，已生成 _print-test.pdf');
ws.close();
