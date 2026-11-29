const BASE = process.env.BASE || 'http://127.0.0.1:4175';
let cookie = '';
let csrf = '';
const results = [];
let stepNo = 0;

function ok(condition, label, detail = '') {
  if (!condition) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
  results.push({ label, ok: true });
  console.log(`PASS ${label}`);
}

async function request(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  for (const c of res.headers.getSetCookie()) {
    const s = c.split(';')[0]; const i = s.indexOf('=');
    if (i > 0) {
      const k = s.slice(0, i); const v = s.slice(i + 1);
      cookie = cookie.split('; ').filter((x) => !x.startsWith(k + '=')).concat(k + '=' + v).join('; ');
    }
  }
  let data = {};
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data, text };
}

async function action(type, payload = {}) {
  const res = await request('/api/action', { method: 'POST', body: { type, payload, light: 1 } });
  if (res.status !== 200 || res.data.ok === false) throw new Error(`${type} 失败：${res.data.error || res.status}`);
  return res.data;
}

async function state() {
  const res = await request('/api/state');
  if (!res.data.ok) throw new Error(`state 失败：${res.data.error}`);
  return res.data.state;
}

async function main() {
  stepNo = 1;
  const setup = await request('/api/setup', { method: 'POST', body: { name: '流程测试', username: 'e2e', password: 'e2e2026x' } });
  ok(setup.status === 200 && setup.data.ok, '初始化管理员');
  csrf = setup.data.csrf;

  await action('supplier.create', { input: { code: 'S1', name: '供应商甲' } });
  await action('supplier.create', { input: { code: 'S2', name: '供应商乙' } });
  let st = await state();
  const s1 = st.suppliers.find((x) => x.code === 'S1');
  const s2 = st.suppliers.find((x) => x.code === 'S2');
  const p1 = await action('product.create', { input: { code: 'P1', name: '礼盒甲', unit: '盒', costPrice: 50, salePrice: 100, supplierId: s1.id } });
  const p2 = await action('product.create', { input: { code: 'P2', name: '礼盒乙', unit: '盒', costPrice: 80, salePrice: 150, supplierId: s2.id } });
  st = await state();
  const product1 = st.products.find((x) => x.code === 'P1');
  const product2 = st.products.find((x) => x.code === 'P2');
  const customer = await action('customer.create', { input: { code: 'C1', name: '客户甲', address: '浙江省杭州市测试路 1 号' } });
  st = await state();
  const cust = st.customers.find((x) => x.code === 'C1');
  ok(Boolean(s1 && s2 && product1 && product2 && cust), '基础资料创建');

  await action('sale.create', { input: { customerId: cust.id, date: '2026-11-27', address: '浙江省杭州市测试路 1 号', freight: 50, lines: [
    { productId: product1.id, price: 100, qty: 2 },
    { productId: product2.id, price: 150, qty: 3 },
  ] } });
  st = await state();
  const sale = st.sales[0];
  ok(st.sales.length === 1, '多供应商销售单只生成一张母单');
  ok(sale.lines.length === 2, '母单保留两行商品');
  ok((sale.fulfillments || []).length === 2, '按供应商生成两张履约子单');
  ok(st.purchases.length === 2, '自动生成两张采购单');
  ok(sale.totalAmount === 700, '销售单金额 700', String(sale.totalAmount));
  const poA = st.purchases.find((p) => p.supplierId === s1.id);
  const poB = st.purchases.find((p) => p.supplierId === s2.id);
  ok(poA && poB, '采购单分别挂两个供应商');
  ok(poA.salesId === sale.id && poB.salesId === sale.id, '采购单关联母单');
  ok(sale.lines.reduce((n, l) => n + Number(l.remainingQty || 0), 0) === 5, '初始剩余数量 5');

  await action('sale.status', { id: sale.id, status: 'processing' });
  st = await state();
  ok(st.sales[0].status === 'processing', '销售单进入进行中');

  await action('purchase.supplierShip', { id: poA.id, input: { expressCompany: '京东', expressNo: 'JD-A-001' } });
  st = await state();
  ok(st.purchases.find((p) => p.id === poA.id).status === 'ordered', '供应商甲发货后采购状态为供应商已发');
  ok(st.packages.length === 1 && st.packages[0].status === 'shipped', '供应商甲直发生成已发货包裹');
  ok(st.sales[0].shippingCompany === '京东' && st.sales[0].trackingNo === 'JD-A-001', '客户物流写入供应商甲单号');
  ok(st.sales[0].status === 'shipped', '部分商品发出后销售单为已发货');
  ok((st.sales[0].lines.find((l) => l.productId === product1.id).remainingQty || 0) === 0, '甲商品剩余数量归零');
  ok((st.sales[0].lines.find((l) => l.productId === product2.id).remainingQty || 0) === 3, '乙商品剩余数量不变');

  await action('purchase.supplierShip', { id: poB.id, input: { expressCompany: '顺丰', expressNo: 'SF-B-001' } });
  st = await state();
  ok(st.packages.length === 2, '供应商乙直发生成第二个包裹');
  ok(st.sales[0].lines.every((l) => Number(l.remainingQty || 0) === 0), '全部商品剩余数量归零');
  ok(st.sales[0].status === 'shipped', '全部发出后仍为已发货未签收');

  for (const pkg of st.packages) await action('package.status', { id: pkg.id, status: 'signed', input: {} });
  st = await state();
  ok(st.sales[0].status === 'completed', '全部包裹签收后销售单已完成');

  await action('receipt.create', { customerId: cust.id, amount: 500, date: '2026-11-27', method: '银行转账', note: '测试收款', allocations: [] });
  st = await state();
  const receipt = st.receipts.find((r) => r.amount === 500);
  ok(Boolean(receipt), '创建 500 收款单');
  await action('receipt.allocate', { id: receipt.id, allocations: [{ saleId: sale.id, amount: 300 }], date: '2026-11-27' });
  st = await state();
  ok(st.sales[0].received === 300, '收款核销 300 到销售单', String(st.sales[0].received));
  ok(st.receipts.find((r) => r.id === receipt.id).allocations.length === 1, '收款单生成核销记录');
  ok((st.receiptAllocations || []).length === 1, '独立核销台账写入 1 条');
  const receiptAfter = st.receipts.find((r) => r.id === receipt.id);
  ok(receiptAfter.amount - receiptAfter.allocations.reduce((sum, a) => sum + a.amount, 0) === 200, '收款核销后预收余额 200');

  const lineA = st.sales[0].lines.find((l) => l.productId === product1.id);
  await action('sale.partialReturn', { id: sale.id, date: '2026-11-27', items: [{ lineId: lineA.id, qty: 1 }], freight: 0, reason: '客户退一件' });
  st = await state();
  ok(st.sales[0].lines.find((l) => l.id === lineA.id).returnedQty === 1, '客户退货数量 1');
  ok(st.sales[0].returnedAmount === 100, '客户退货金额 100');
  ok(st.sales[0].netAmount === 600, '销售净额 600');
  ok(st.purchases.find((p) => p.id === poA.id).totalAmount === 100, '客户退货不自动冲采购成本');

  await action('purchase.status', { id: poA.id, status: 'received' });
  await action('purchase.return', { id: poA.id, input: { date: '2026-11-27', items: [{ productId: product1.id, qty: 1 }], reason: '退回供应商' } });
  st = await state();
  const poA2 = st.purchases.find((p) => p.id === poA.id);
  ok(poA2.returns.length === 1 && poA2.returns[0].status === 'pending', '采购退货先待审批');
  ok(poA2.totalAmount === 100, '待审批采购退货不改采购金额');
  await action('purchase.return.approve', { id: poA.id, returnId: poA2.returns[0].id, note: '同意' });
  st = await state();
  const poA3 = st.purchases.find((p) => p.id === poA.id);
  ok(poA3.totalAmount === 50, '审批后采购金额减少 50', String(poA3.totalAmount));
  ok(poA3.returns[0].status === 'approved', '采购退货审批通过');
  ok(st.sales[0].actualCost < 390, '采购退货同步降低销售实际成本');

  const summaryRes = await request('/api/receipts/summary');
  ok(summaryRes.status === 200 && summaryRes.data.customers[0].total === 500, '客户收款汇总接口返回收款合计');
  const allocRes = await request('/api/receipts/allocations');
  ok(allocRes.status === 200 && allocRes.data.total === 1, '核销记录接口返回 1 条');
  const anomalyRes = await request('/api/receipts/anomalies');
  ok(anomalyRes.status === 200 && Array.isArray(anomalyRes.data.rows), '异常核对接口可用');
  const exportRes = await request('/api/receipts/export?kind=receipts');
  ok(exportRes.status === 200 && exportRes.text.includes('收款单号'), '收款 CSV 导出可用');

  const beforeNo = st.sales[0].no;
  await action('sale.delete', { id: sale.id });
  st = await state();
  ok(st.sales.length === 0, '删除测试销售单');
  ok((st.packages || []).length === 0, '删除销售单同步删除包裹');
  ok((st.receiptAllocations || []).length === 0, '删除销售单后没有孤儿核销');
  await action('sale.create', { input: { customerId: cust.id, date: '2026-11-27', address: '浙江省杭州市测试路 1 号', lines: [{ productId: product2.id, price: 150, qty: 1 }] } });
  st = await state();
  ok(st.sales[0].no !== beforeNo, '删除后新建销售单不使用旧号', `${beforeNo} → ${st.sales[0].no}`);

  console.log(JSON.stringify({ total: results.length, failed: 0 }, null, 2));
}

main().catch((error) => {
  console.error('FAIL', error.message);
  console.log(JSON.stringify({ total: results.length, failed: 1, error: error.message }, null, 2));
  process.exit(1);
});
