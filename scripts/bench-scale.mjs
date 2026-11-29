/**
 * 压测脚本：对一个已灌入大数据的实例跑登录/列表/详情/写库计时。
 *
 * 前置：先用 scripts/seed-scale.mjs 灌数据（临时 DATA_DIR），再启动实例。
 * 用法：
 *   node scripts/bench-scale.mjs --base http://127.0.0.1:4179 --user scaleadmin --pass scale2026x
 */
const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next && !next.startsWith('--')) { args.set(key.slice(2), next); i += 1; }
  else args.set(key.slice(2), '1');
}
const BASE = args.get('base') || 'http://127.0.0.1:4179';
const USER = args.get('user') || 'scaleadmin';
const PASS = args.get('pass') || 'scale2026x';

let cookie = '';
let csrf = '';
const rows = [];
async function api(path, { method = 'GET', body, label } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const ms = performance.now() - t0;
  for (const c of res.headers.getSetCookie()) {
    const s = c.split(';')[0];
    const i = s.indexOf('=');
    if (i > 0) {
      const k = s.slice(0, i);
      const v = s.slice(i + 1);
      cookie = cookie.split('; ').filter((x) => !x.startsWith(`${k}=`)).concat(`${k}=${v}`).join('; ');
    }
  }
  let data = {};
  try { data = JSON.parse(text); } catch { /* ignore */ }
  if (label) rows.push({ label, ms, bytes: text.length, status: res.status });
  return { status: res.status, data, bytes: text.length, ms };
}

const first = await api('/api/login', { method: 'POST', body: { username: USER, password: PASS }, label: '登录（第 1 次）' });
csrf = first.data.csrf;
if (!csrf) { console.error('登录失败：', JSON.stringify(first.data).slice(0, 200)); process.exit(1); }
const second = await api('/api/login', { method: 'POST', body: { username: USER, password: PASS }, label: '登录（第 2 次）' });
csrf = second.data.csrf;
const state = second.data.state;

await api('/api/state?slim=1', { label: 'GET /api/state?slim=1' });
await api('/api/state', { label: 'GET /api/state（整库，参考）' });
await api('/api/sales/page?page=1&size=50', { label: '销售列表 第1页/50' });
await api('/api/sales/page?page=1&size=50', { label: '销售列表 第1页/50（热）' });
await api('/api/sales/page?page=800&size=50', { label: '销售列表 第800页/50' });
await api(`/api/sales/page?page=1&size=50&q=${encodeURIComponent('压测客户01')}`, { label: '销售列表 关键词' });
await api('/api/sales/page?page=1&size=50&status=completed', { label: '销售列表 状态筛选' });
await api('/api/sales/page?page=1&size=50&from=2026-09-01&to=2026-09-30', { label: '销售列表 日期筛选' });
await api('/api/list?kind=receipts&page=1&size=50', { label: '收款列表 第1页' });
await api('/api/list?kind=returnOrders&page=1&size=50', { label: '退货列表 第1页' });
await api('/api/list?kind=packages&page=1&size=50', { label: '包裹列表 第1页' });
await api('/api/report?from=2026-11-01&to=2026-11-25', { label: '报表 本月' });
const sale = (await api('/api/sales/page?page=1&size=1')).data.rows[0];
if (sale) await api(`/api/doc?kind=sales&id=${encodeURIComponent(sale.id)}&with=1`, { label: '单据详情 /api/doc' });
const created = await api('/api/action', {
  method: 'POST',
  body: { type: 'sale.create', payload: { input: { customerId: state.customers[0].id, date: '2026-11-25', lines: [{ productId: state.products[0].id, price: 200, qty: 1 }] } }, light: 1 },
  label: '新建销售单（light:1）',
});
const newId = (created.data.delta?.kinds?.sales?.upsert || [])[0]?.id;
if (newId) {
  await api('/api/action', {
    method: 'POST',
    body: { type: 'sale.payment', payload: { id: newId, amount: 100, date: '2026-11-25', method: '微信' }, light: 1 },
    label: '销售记收款（light:1）',
  });
}

console.log(`\n压测对象：${BASE}`);
for (const r of rows) {
  console.log(`${r.label.padEnd(26)} ${String(Math.round(r.ms)).padStart(6)}ms ${String((r.bytes / 1024).toFixed(1)).padStart(9)}KB HTTP ${r.status}`);
}
const loginRow = rows.find((r) => r.label === '登录（第 2 次）');
if (loginRow) console.log(`\n登录体积：${(loginRow.bytes / 1024).toFixed(1)} KB（目标 < 2MB）；热登录 ${Math.round(loginRow.ms)}ms（目标 < 1s）`);
