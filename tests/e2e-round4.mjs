const BASE = process.env.BASE || 'http://127.0.0.1:4175';
let cookie = '', csrf = '';
async function req(path, { method = 'GET', body } = {}) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (cookie) h.Cookie = cookie;
  if (csrf && method !== 'GET') h['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  for (const c of res.headers.getSetCookie()) {
    const s = c.split(';')[0], i = s.indexOf('=');
    if (i > 0) {
      const k = s.slice(0, i), v = s.slice(i + 1);
      cookie = cookie.split('; ').filter((x) => !x.startsWith(k + '=')).concat(k + '=' + v).join('; ');
    }
  }
  let data = {};
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data };
}
async function act(type, payload) { return req('/api/action', { method: 'POST', body: { type, payload, light: 1 } }); }
async function state() { return (await req('/api/state')).data.state; }
const out = [];
function ok(cond, label, detail = '') { if (!cond) throw new Error(`${label}${detail ? `：${detail}` : ''}`); out.push(label); console.log('PASS', label); }

const setup = await req('/api/setup', { method: 'POST', body: { name: '第四轮', username: 'r4', password: 'r4pass2026' } });
csrf = setup.data.csrf;
ok(setup.data.ok, '初始化');
await act('supplier.create', { input: { code: 'S', name: '供应商' } });
await act('customer.create', { input: { code: 'C', name: '客户' } });
let s = await state();
const sup = s.suppliers[0], cust = s.customers[0];
await act('product.create', { input: { code: 'P', name: '商品', unit: '盒', costPrice: 50, salePrice: 100, supplierId: sup.id } });
s = await state(); const prod = s.products[0];
await act('sale.create', { input: { customerId: cust.id, date: '2026-11-27', address: '地址', lines: [{ productId: prod.id, price: 100, qty: 2 }] } });
s = await state(); const sale = s.sales[0], po = s.purchases[0];
await act('purchase.supplierShip', { id: po.id, input: { expressCompany: '京东', expressNo: 'R4-1' } });
s = await state(); const pkg = s.packages[0];

ok(!(await act('sale.update', { id: sale.id, input: { lines: [{ productId: prod.id, price: 100, qty: 1 }] } })).data.ok, '已发货不能修改商品明细');
ok(!(await act('sale.status', { id: sale.id, status: 'cancelled' })).data.ok, '已发货不能直接取消');
ok(!(await act('purchase.delete', { id: po.id })).data.ok, '有包裹的采购单不能删除');
ok((await act('package.delete', { id: pkg.id, reason: '先删包裹' })).data.ok, '删除包裹');
ok((await act('purchase.delete', { id: po.id })).data.ok, '删包裹后采购单可删除');

s = await state();
ok(!(await act('sale.partialReturn', { id: sale.id, date: '2026-11-27', items: [{ lineId: sale.lines[0].id, qty: 3 }], freight: 0, reason: '超退' })).data.ok, '超数量退货被拒绝');
ok((await act('sale.partialReturn', { id: sale.id, date: '2026-11-27', items: [{ lineId: sale.lines[0].id, qty: 1 }], freight: 0, reason: '退一' })).data.ok, '部分退货成功');
s = await state();
ok((await act('sale.partialReturn.void', { id: sale.id, returnId: s.sales[0].returns[0].id })).data.ok, '撤销退货成功');

await act('receipt.create', { customerId: cust.id, amount: 10, date: '2026-11-27', method: '现金', allocations: [] });
ok(!(await act('receipt.refund', { customerId: cust.id, amount: 20, date: '2026-11-27', method: '现金' })).data.ok, '退款超余额被拒绝');

await act('sale.create', { input: { customerId: cust.id, date: '2026-11-27', address: '地址', lines: [{ productId: prod.id, price: 100, qty: 1 }] } });
s = await state(); const sale2 = s.sales.find((x) => x.id !== sale.id);
await act('sale.status', { id: sale2.id, status: 'cancelled' });
s = await state(); const receipt = s.receipts.find((x) => x.amount === 10);
ok(!(await act('receipt.allocate', { id: receipt.id, allocations: [{ saleId: sale2.id, amount: 10 }], date: '2026-11-27' })).data.ok, '不能核销到已取消销售单');

console.log(JSON.stringify({ total: out.length, failed: 0 }, null, 2));
