/** 浏览器端 Excel 导入/导出测试。前置：4176 服务、9223 Edge、已登录或脚本内登录。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import ExcelJS from 'exceljs';
import { buildTemplate } from '../server/xlsx.mjs';

const APP = process.env.TEST_BASE || 'http://127.0.0.1:4176';
const TEST_USER = process.env.TEST_USER || 'ieadmin';
const TEST_PASS = process.env.TEST_PASS || 'test2026';
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const downloadDir = path.join(os.tmpdir(), `giftbox-download-${Date.now()}`);
await fs.mkdir(downloadDir, { recursive: true });

// 用真实模板生成一个待导入文件
const templateBuffer = await buildTemplate('products');
const inputWb = new ExcelJS.Workbook();
await inputWb.xlsx.load(Buffer.from(templateBuffer));
inputWb.worksheets[0].addRow(['BROWSER-001', '浏览器导入礼盒', '礼盒', '6件套', '盒', 'S001', 88, 138, '来自 Excel', '在售']);
const uploadPath = path.join(downloadDir, 'browser-import.xlsx');
await inputWb.xlsx.writeFile(uploadPath);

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
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 20000);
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
    await sleep(120);
  }
  throw new Error(`等待超时：${expression}`);
}
function assert(value, message) { if (!value) throw new Error(`断言失败：${message}`); }

await send('Page.enable');
await send('Runtime.enable');
await send('DOM.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });

// 登录（若已在登录页）
await send('Page.navigate', { url: `${APP}/?xlsx=${Date.now()}#/products` });
await sleep(1200);
const loginNeeded = await evaluate(`Boolean(document.querySelector('#login-form'))`);
if (loginNeeded) {
  await evaluate(`(() => {
    const f = document.querySelector('#login-form');
    const set = (n, v) => { const e = f.querySelector('[name=' + n + ']'); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    set('username', TEST_USER); set('password', TEST_PASS);
    f.querySelector('button[type=submit]').click();
    return true;
  })()`);
  await waitFor(`document.querySelector('.topbar')`, 12000);
}

// 确保在商品库
await evaluate(`location.hash='#/products'`);
await waitFor(`document.querySelector('[data-action="import-products"]')`);
await evaluate(`document.querySelector('[data-action="import-products"]').click()`);
await waitFor(`document.querySelector('#excel-file')`);

const doc = await send('DOM.getDocument', { depth: -1, pierce: true });
const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#excel-file' });
assert(node.nodeId, '找不到文件输入框');
await send('DOM.setFileInputFiles', { files: [uploadPath], nodeId: node.nodeId });
await sleep(400);
const fileText = await evaluate(`document.querySelector('#import-file-name')?.textContent || ''`);
assert(fileText.includes('browser-import.xlsx'), '文件名应显示');
const runEnabled = await evaluate(`!document.querySelector('#run-excel-import')?.disabled`);
assert(runEnabled, '开始导入按钮应启用');
await evaluate(`document.querySelector('#run-excel-import').click()`);
await waitFor(`document.querySelector('.modal')?.innerText.includes('导入商品库完成')`, 12000);
const resultText = await evaluate(`document.querySelector('.modal')?.innerText || ''`);
assert(resultText.includes('新增/导入'), '结果应显示导入数量');
await evaluate(`document.querySelector('.modal [data-action="close-modal"]').click()`);
await sleep(600);
const hasProduct = await evaluate(`fetch('/api/state').then(r=>r.json()).then(d=>d.state.products.some(p=>p.code==='BROWSER-001'))`);
assert(hasProduct, '导入的商品应写入数据库');

// 导出商品 Excel
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir }).catch(() => {});
await evaluate(`document.querySelector('[data-action="export-products"]').click()`);
let exported = '';
for (let i = 0; i < 60; i += 1) {
  await sleep(250);
  const files = (await fs.readdir(downloadDir)).filter((f) => f.endsWith('.xlsx') && !f.startsWith('browser-import'));
  if (files.length) { exported = files[0]; break; }
}
assert(exported, '浏览器应下载导出的 xlsx 文件（而不是只有导入用的文件）');
const filePath = path.join(downloadDir, exported);
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(await fs.readFile(filePath));
const sheet = wb.worksheets[0];
assert(sheet.getRow(1).getCell(1).value === '商品编码', '下载文件应是商品库 Excel');
const codes = [];
for (let row = 2; row <= sheet.rowCount; row += 1) {
  const v = sheet.getRow(row).getCell(1).value;
  if (v) codes.push(String(v));
}
assert(codes.includes('BROWSER-001'), '导出的 Excel 应包含刚导入的商品');

assert(errors.length === 0, `页面脚本错误：${errors.join(' | ')}`);
console.log(`Excel 浏览器测试通过：文件选择、导入结果、数据库写入、导出 .xlsx（${exported}，${codes.length} 个商品）`);
ws.close();


