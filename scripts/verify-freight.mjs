/** 运费 API 验证：销售/采购总额、后期修改、Excel 模板与导出列。 */
const BASE = process.env.BASE || 'http://127.0.0.1:4176';

class Api {
  constructor() { this.c = new Map(); this.csrf = ''; }
  cookie() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(p, o = {}) {
    const h = {};
    if (this.c.size) h.Cookie = this.cookie();
    if (o.body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && o.method && o.method !== 'GET') h['X-CSRF-Token'] = this.csrf;
    const r = await fetch(BASE + p, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined });
    for (const x of r.headers.getSetCookie()) { const s = x.split(';')[0]; const i = s.indexOf('='); if (i > 0) this.c.set(s.slice(0, i), s.slice(i + 1)); }
    let d = {}; try { d = await r.json(); } catch { /* ignore */ }
    return { s: r.status, d };
  }
}
const api = new Api();
const assert = (v, m) => { if (!v) throw new Error('断言失败：' + m); };

let r = await api.req('/api/bootstrap');
if (r.d.needsSetup) {
  r = await api.req('/api/setup', { method: 'POST', body: { name: '运费验证', username: 'fadmin', password: 'freight2026' } });
} else {
  r = await api.req('/api/login', { method: 'POST', body: { username: 'fadmin', password: 'freight2026' } });
  if (r.s !== 200) r = await api.req('/api/login', { method: 'POST', body: { username: 'vadmin', password: 'verify2026' } });
}
api.csrf = r.d.csrf;
const act = (type, payload) => api.req('/api/action', { method: 'POST', body: { type, payload } });

let st = r.d.state;
async function ensureMaster(kind, code, input) {
  st = (await api.req('/api/state')).d.state;
  const list = st[kind] || [];
  const found = list.find((x) => x.code === code);
  if (found) return found.id;
  await act(`${kind === 'customers' ? 'customer' : kind === 'suppliers' ? 'supplier' : 'product'}.create`, { input: { ...input, code } });
  st = (await api.req('/api/state')).d.state;
  return st[kind].find((x) => x.code === code).id;
}
const cust = await ensureMaster('customers', 'FC001', { name: '运费客户' });
const sup = await ensureMaster('suppliers', 'FS001', { name: '运费供应商' });
const prod = await ensureMaster('products', 'FREIGHT-001', { name: '运费礼盒', costPrice: 128, salePrice: 198, unit: '盒' });

// 1. 销售运费计入订单金额
let res = await act('sale.create', { input: { customerId: cust, date: '2026-11-18', freight: 30, freightCost: 20, lines: [{ productId: prod, price: 198, qty: 10 }] } });
assert(res.s === 200, res.d.error || 'create sale failed');
let sale = res.d.state.sales.at(-1);
assert(sale.goodsAmount === 1980, `商品金额 ${sale.goodsAmount}`);
assert(sale.freight === 30, `运费 ${sale.freight}`);
assert(sale.totalAmount === 2010, `订单金额 ${sale.totalAmount}`);
assert(sale.totalCost === 1300, `成本 ${sale.totalCost}`);
assert(sale.profit === 710, `毛利 ${sale.profit}`);
console.log('✓ 销售运费计入订单金额，实付运费计入成本');

// 2. 销售运费可后期修改（完成状态）
for (const s of ['processing', 'shipped', 'completed']) {
  res = await act('sale.status', { id: sale.id, status: s });
  assert(res.s === 200, res.d.error || `status ${s}`);
}
res = await act('sale.freight', { id: sale.id, input: { freight: 45, freightCost: 25 } });
assert(res.s === 200, res.d.error || 'sale.freight failed');
sale = res.d.state.sales.find((x) => x.id === sale.id);
assert(sale.totalAmount === 2025, `改后订单金额 ${sale.totalAmount}`);
assert(sale.totalCost === 1305, `改后成本 ${sale.totalCost}`);
console.log('✓ 销售单完成后仍可改运费，金额自动重算');

// 3. 采购运费计入采购金额
res = await act('purchase.create', { input: { supplierId: sup, date: '2026-11-18', freight: 20, lines: [{ productId: prod, cost: 128, qty: 10 }] } });
assert(res.s === 200, res.d.error || 'create purchase failed');
let po = res.d.state.purchases.at(-1);
assert(po.goodsAmount === 1280 && po.freight === 20 && po.totalAmount === 1300, `采购金额 ${po.totalAmount}`);
console.log('✓ 采购运费计入采购金额');

// 4. 采购运费可后期修改（到货状态）
for (const s of ['ordered', 'shipped', 'received']) {
  res = await act('purchase.status', { id: po.id, status: s, extra: {} });
  assert(res.s === 200, res.d.error || `purchase status ${s}`);
}
res = await act('purchase.freight', { id: po.id, input: { freight: 45 } });
assert(res.s === 200, res.d.error || 'purchase.freight failed');
po = res.d.state.purchases.find((x) => x.id === po.id);
assert(po.totalAmount === 1325, `改后采购金额 ${po.totalAmount}`);
console.log('✓ 采购单到货后仍可改运费');

// 5. 模板表头含运费
const ExcelJS = (await import('exceljs')).default;
const fetchBinary = async (p) => {
  const r = await fetch(BASE + p, { headers: { Cookie: api.cookie() } });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${p}`);
  return Buffer.from(await r.arrayBuffer());
};
const wb = new ExcelJS.Workbook();
await wb.xlsx.load(await fetchBinary('/api/template/sales'));
const headers = wb.worksheets[0].getRow(1).values.slice(1).map(String);
assert(headers.includes('运费（客户承担）'), `模板缺少运费列：${headers.join('|')}`);
console.log('✓ 销售模板包含运费列');

// 6. 导出含运费列
const wb2 = new ExcelJS.Workbook();
await wb2.xlsx.load(await fetchBinary('/api/export/xlsx?type=sales&from=2026-11-01&to=2026-11-30'));
const sheet = wb2.worksheets[0];
const outHeaders = sheet.getRow(1).values.slice(1).map(String);
assert(outHeaders.includes('运费（客户承担）') && outHeaders.includes('订单金额'), `导出缺少运费列：${outHeaders.join('|')}`);
console.log('✓ 销售导出包含运费列');

console.log('\n运费 API 验证全部通过');
