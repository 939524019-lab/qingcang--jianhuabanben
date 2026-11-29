const BASE = process.env.BASE || 'http://127.0.0.1:4175';
let cookie = '', csrf = '';
async function req(path, { method = 'GET', body } = {}) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
  const started = performance.now();
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  for (const c of res.headers.getSetCookie()) {
    const s = c.split(';')[0]; const i = s.indexOf('=');
    if (i > 0) {
      const k = s.slice(0, i); const v = s.slice(i + 1);
      cookie = cookie.split('; ').filter((x) => !x.startsWith(k + '=')).concat(k + '=' + v).join('; ');
    }
  }
  let data = {};
  try { data = JSON.parse(text); } catch { data = {}; }
  return { status: res.status, data, ms };
}
async function action(type, payload) {
  const r = await req('/api/action', { method: 'POST', body: { type, payload, light: 1 } });
  if (r.status !== 200 || r.data.ok === false) throw new Error(`${type}: ${r.data.error || r.status}`);
  return r;
}
async function state() { return (await req('/api/state')).data.state; }
function ok(cond, label, detail = '') { if (!cond) throw new Error(`${label}${detail ? `：${detail}` : ''}`); console.log('PASS', label); }

const login = await req('/api/login', { method: 'POST', body: { username: 'roundadmin', password: 'round2026x' } });
if (login.status !== 200) throw new Error('login failed');
csrf = login.data.csrf;
let st = await state();
const customer = st.customers[0];
const started = performance.now();
for (let i = 0; i < 80; i++) {
  await action('receipt.create', { customerId: customer.id, amount: 1, date: '2026-11-27', method: '现金', note: `批量 ${i}`, allocations: [] });
}
const writeMs = Math.round(performance.now() - started);
ok(true, `连续写入 80 张收款单，耗时 ${writeMs}ms`);

const page1 = await req('/api/list?kind=receipts&page=1&size=50');
const page2 = await req('/api/list?kind=receipts&page=2&size=50');
ok(page1.status === 200 && page1.data.total >= 80, '收款列表总数正确', String(page1.data.total));
ok(page1.data.rows.length === 50, '收款列表第一页 50 条', String(page1.data.rows.length));
ok(page2.data.page === 2 && page2.data.rows.length > 0, '收款列表第二页可翻页');
console.log('TIMING list page1', page1.ms, 'ms; page2', page2.ms, 'ms; total', page1.data.total);

const summary = await req('/api/receipts/summary');
ok(summary.status === 200 && summary.data.customers.length >= 1, '大量数据下客户收款汇总可用');
const alloc = await req('/api/receipts/allocations');
ok(alloc.status === 200 && Array.isArray(alloc.data.rows), '大量数据下核销台账可用');
const anomalies = await req('/api/receipts/anomalies');
ok(anomalies.status === 200, '大量数据下异常核对可用');
console.log('TIMING summary', summary.ms, 'ms; allocations', alloc.ms, 'ms; anomalies', anomalies.ms, 'ms');
console.log(JSON.stringify({ writeMs, total: page1.data.total, times: { list: page1.ms, summary: summary.ms, allocations: alloc.ms, anomalies: anomalies.ms } }, null, 2));
