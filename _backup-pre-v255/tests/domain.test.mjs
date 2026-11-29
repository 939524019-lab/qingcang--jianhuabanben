import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCustomer, addProduct, addPurchasePayment, addSalePayment, addSalePaymentsBatch, addSupplier,
  allocateCustomerAdvance, allocateReceipt, cancelReceipt, createReceipt, deleteReceipt,
  changePurchaseStatus, changeSaleStatus,
  createEmptyState, createPurchase, createSale, deleteCustomer, deleteProduct, deleteSale, saleDeleteImpact,
  generateDocumentNo, normalizeState, paymentStatus, periodStats, publicState,
  removeSalePayment, refundPrepayment, partialReturn, voidPartialReturn, customerLedger, customerBalance, customerBalanceDetail, customerBalanceEntries,
  payRefundCredit, deleteReturnOrder, voidCustomerPayout, migrateToBalanceState, autoCompleteShipped, deletePurchase, updateProduct, updatePurchaseFreight, updateSale, updateSaleFreight, updateSalePayment, updateSalesLogisticsBatch, validateState,
  voidReceiptAllocation,
  SALE_STATUS, PURCHASE_STATUS,
} from '../shared/domain.mjs';

const actor = { id: 'u_admin', name: '王明', username: 'wangming', role: 'admin' };

function base() {
  let state = createEmptyState();
  const s = addSupplier(state, { name: '杭州锦礼食品', contact: '陈经理', phone: '13800001111' }, actor);
  assert.equal(s.ok, true, s.error);
  state = s.state;
  const c = addCustomer(state, { name: '云启科技', contact: '周女士', phone: '13900002222', address: '滨江 588 号' }, actor);
  assert.equal(c.ok, true, c.error);
  state = c.state;
  const p = addProduct(state, {
    code: 'GIFT-001', name: '新春坚果礼盒', category: '礼盒', spec: '8 件套', unit: '盒',
    supplierId: state.suppliers[0].id, costPrice: 128, salePrice: 198,
  }, actor);
  assert.equal(p.ok, true, p.error);
  state = p.state;
  // 测试默认关闭自动采购，避免影响采购相关断言；自动采购有单独用例
  state.settings.autoPurchase = false;
  return state;
}

function sale(state) {
  return createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-17',
    received: 500,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor);
}

test('自动生成客户/供应商/商品编码', () => {
  const state = base();
  assert.equal(state.suppliers[0].code, 'S001');
  assert.equal(state.customers[0].code, 'C001');
  assert.equal(state.products[0].code, 'GIFT-001');
  assert.equal(state.products[0].costPrice, 128);
  assert.equal(state.products[0].salePrice, 198);
});

test('创建销售单不检查库存，自动计算金额与毛利', () => {
  const result = sale(base());
  assert.equal(result.ok, true, result.error);
  const s = result.state.sales[0];
  assert.equal(s.no, 'XS20261117-001');
  assert.equal(s.status, 'pending');
  assert.equal(s.totalQty, 10);
  assert.equal(s.totalAmount, 1980);
  assert.equal(s.totalCost, 1280);
  assert.equal(s.profit, 700);
  assert.equal(s.received, 500);
  assert.equal(paymentStatus(s.totalAmount, s.received).unpaid, 1480);
  assert.equal(result.state.audit.at(-1).action, 'sale.create');
});

test('开单收款超过金额时不再拒绝，超出部分留作客户余额', () => {
  let state = base();
  const cust = state.customers[0].id;
  const created = createSale(state, {
    customerId: cust,
    received: 99999,
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor);
  assert.equal(created.ok, true, created.error);
  assert.equal(created.state.sales[0].received, 198, '首款最多抵扣订单金额');
  assert.equal(customerBalance(created.state, cust), 99999 - 198, '超出部分留作客户余额');
});

test('收款按流水累加，超出待收部分留作客户余额', () => {
  let state = sale(base()).state;
  const cust = state.customers[0].id;
  const id = state.sales[0].id;
  let result = addSalePayment(state, id, { amount: 800, date: '2026-11-18', method: '微信' }, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.sales[0].received, 1300);

  result = addSalePayment(state, id, { amount: 680, date: '2026-11-19', method: '银行转账' }, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.sales[0].received, 1980);

  // 已收满后继续收款不再拒绝，直接增加客户余额
  const over = addSalePayment(state, id, { amount: 120, date: '2026-11-20', method: '现金' }, actor);
  assert.equal(over.ok, true, over.error);
  assert.equal(over.state.sales[0].received, 1980, '已收满不再增加本单收款');
  assert.equal(customerBalance(over.state, cust), 120, '超出部分留作余额');
});

test('删除一笔收款后累计自动回算', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  state = addSalePayment(state, id, { amount: 800, date: '2026-11-18', method: '微信' }, actor).state;
  const paymentId = state.sales[0].payments.at(-1).id;
  const removed = removeSalePayment(state, id, paymentId, actor);
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.state.sales[0].received, 500);
  assert.equal(removed.state.sales[0].payments.length, 1);
  assert.ok(removed.state.audit.some((a) => a.action === 'sale.payment.remove'));
});

test('兼容旧数据：只有 received 没有流水时自动补一条历史收款', () => {
  const raw = {
    suppliers: [{ id: 's1', code: 'S1', name: '供应商' }],
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20 }],
    sales: [{ id: 'so1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'pending', received: 15, lines: [{ productId: 'p1', qty: 1, price: 20 }] }],
  };
  const state = normalizeState(raw);
  assert.equal(state.sales[0].payments.length, 1);
  assert.equal(state.sales[0].payments[0].amount, 15);
  assert.match(state.sales[0].payments[0].note, /历史收款/);
  assert.equal(state.sales[0].received, 15);
});

test('旧接口改成减少累计收款时给出明确提示', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  const lowered = updateSalePayment(state, id, 100, actor);
  assert.equal(lowered.ok, false);
  assert.match(lowered.error, /不能直接减少累计收款/);
  const increased = updateSalePayment(state, id, 900, actor);
  assert.equal(increased.ok, true, increased.error);
  assert.equal(increased.state.sales[0].received, 900);
  assert.equal(increased.state.sales[0].payments.length, 2);
});

test('销售单可修改商品明细，但已发货后不能改', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  let result = updateSale(state, id, {
    lines: [{ productId: state.products[0].id, price: 190, qty: 12 }],
    note: '客户加单',
  }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].totalAmount, 2280);
  state = changeSaleStatus(result.state, id, 'processing', actor).state;
  state = changeSaleStatus(state, id, 'shipped', actor, { shippingCompany: '顺丰', trackingNo: 'SF1' }).state;
  result = updateSale(state, id, { lines: [{ productId: state.products[0].id, price: 1, qty: 1 }] }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /不能修改商品明细/);
});

test('销售状态流转和取消限制', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  assert.equal(changeSaleStatus(state, id, 'completed', actor).ok, false);
  let result = changeSaleStatus(state, id, 'processing', actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].status, 'processing');
  result = changeSaleStatus(result.state, id, 'shipped', actor, { shippingCompany: '顺丰', trackingNo: 'SF1' });
  assert.equal(result.state.sales[0].shippedAt !== '', true);
  result = changeSaleStatus(result.state, id, 'cancelled', actor);
  assert.equal(result.ok, false);
});

test('旧状态 purchasing/ready 迁移为 processing', () => {
  const raw = {
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20 }],
    sales: [
      { id: 's1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'purchasing', lines: [{ productId: 'p1', qty: 1, price: 20 }] },
      { id: 's2', no: 'XS2', date: '2026-11-02', customerId: 'c1', status: 'ready', lines: [{ productId: 'p1', qty: 1, price: 20 }] },
    ],
  };
  const state = normalizeState(raw);
  assert.equal(state.sales[0].status, 'processing');
  assert.equal(state.sales[1].status, 'processing');
});

test('批量收款：一次给多张单记账，金额分别累加', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  const a = createSale(state, { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor);
  const b = createSale(a.state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 2 }] }, actor);
  state = b.state;
  const [s1, s2] = state.sales;
  const result = addSalePaymentsBatch(state, [
    { id: s1.id, amount: 100 },
    { id: s2.id, amount: 200 },
  ], { date: '2026-11-19', method: '微信', note: '批量' }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].received, 100);
  assert.equal(result.state.sales[1].received, 200);
  assert.ok(result.state.audit.some((x) => x.action === 'sale.payment.batch' && /批量收款/.test(x.summary)));
});

test('批量收款：任一张超待收则整批不生效', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  const [s1, s2] = state.sales;
  const result = addSalePaymentsBatch(state, [
    { id: s1.id, amount: 100 },
    { id: s2.id, amount: 9999 },
  ], { date: '2026-11-19', method: '现金' }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /超过待收/);
});

test('批量收款：已取消的单不能收款', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  state = changeSaleStatus(state, id, 'cancelled', actor).state;
  const result = addSalePaymentsBatch(state, [{ id, amount: 10 }], { date: '2026-11-19', method: '现金' }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /已取消/);
});

test('删除销售单：无收款无采购时可删', () => {
  let state = base();
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor).state;
  const id = state.sales[0].id;
  const result = deleteSale(state, id, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales.length, 0);
  assert.ok(result.state.audit.some((a) => a.action === 'sale.delete'));
});

test('并发编辑：过期版本号被拒绝', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  const oldAt = state.sales[0].updatedAt;
  const first = updateSale(state, saleId, { expectedUpdatedAt: oldAt, customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 3 }] }, actor);
  assert.equal(first.ok, true, first.error);
  first.state.sales[0].updatedAt = new Date(Date.now() + 1000).toISOString();
  const stale = updateSale(first.state, saleId, { expectedUpdatedAt: oldAt, customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 5 }] }, actor);
  assert.equal(stale.ok, false);
  assert.match(stale.error, /其他人修改/);
  const fresh = updateSale(first.state, saleId, { expectedUpdatedAt: first.state.sales[0].updatedAt, customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 5 }] }, actor);
  assert.equal(fresh.ok, true, fresh.error);
});

test('删除含退款的销售单会冲回退款，客户余额不丢钱', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 400, lines: [{ productId: state.products[0].id, price: 200, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  state = partialReturn(state, { id: saleId, items: [{ lineId: state.sales[0].lines[0].id, qty: 1 }] }, actor).state;
  const result = deleteSale(state, saleId, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(customerLedger(result.state, cust).advance, 400, '退款应冲回，预收恢复 400');
  assert.equal(result.state.receipts.flatMap((r) => r.refunds || []).length, 0, '退款记录应清除');
});

test('删除销售单：已收款自动转为客户预收', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  const before = customerLedger(state, state.sales[0].customerId);
  const result = deleteSale(state, id, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales.length, 0);
  const after = customerLedger(result.state, before.customerId);
  assert.equal(after.advance, before.advance + 500, '已收 500 元应转为预收');
});

test('删除退货单：退货入账冲回、余额回落、已退数量恢复', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 300, lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const balanceBefore = customerBalance(state, cust); // 300 − 396 = −96
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], reason: '退一盒' }, actor).state;
  const ro = state.returnOrders[0];
  assert.equal(state.receipts.reduce((sum, r) => sum + (r.refunds || []).length, 0), 0, '退货不再产生退款');
  assert.equal(customerBalance(state, cust), balanceBefore + 198, '退货加余额');
  const result = deleteReturnOrder(state, ro.id, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.returnOrders.length, 0);
  assert.equal(result.state.sales[0].lines[0].returnedQty, 0);
  assert.equal(customerBalance(result.state, cust), balanceBefore, '删除退货单后余额回落');
});

test('删除退货单后已收恢复到退货前', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 300, lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], reason: '退一盒' }, actor).state;
  const before = state.sales[0].received;
  assert.equal(before, 300 - 198, '退货后已收应扣减退款');
  const ro = state.returnOrders[0];
  const undone = deleteReturnOrder(state, ro.id, actor);
  assert.equal(undone.ok, true, undone.error);
  assert.equal(undone.state.sales[0].received, 300, '删除退货单后已收应恢复到 300');
  assert.equal(undone.state.sales[0].totalAmount - undone.state.sales[0].received, 396 - 300);
});

test('部分退货直接增加客户余额，不扣预收也不退款', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 500, date: '2026-11-01', method: '银行' }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-10', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const balanceBefore = customerBalance(state, cust); // 500 − 396 = 104
  const result = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], reason: '先退后结' }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].received, 0, '本单未收款，退货不产生退款');
  assert.equal(customerBalance(result.state, cust), balanceBefore + 198, '退货加余额');
  assert.equal(result.state.receipts.reduce((sum, r) => sum + (r.refunds || []).length, 0), 0, '不产生退款');
});

test('退货单只有管理员能删除', () => {
  const member = { id: 'u-member-9', name: '成员甲', role: 'member' };
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 198, lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  state = partialReturn(state, { id: saleId, items: [{ lineId: state.sales[0].lines[0].id, qty: 1 }] }, actor).state;
  const ro = state.returnOrders[0];
  const denied = deleteReturnOrder(state, ro.id, member);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /管理员/);
  const allowed = deleteReturnOrder(state, ro.id, actor);
  assert.equal(allowed.ok, true, allowed.error);
});

test('退货形成正余额，可现金退款，删除退货单后余额回落', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 100, lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  state = partialReturn(state, { id: saleId, items: [{ lineId: state.sales[0].lines[0].id, qty: 1 }] }, actor).state;
  assert.equal(customerLedger(state, cust).refundCredit, 0, '不再记应退挂账');
  assert.equal(customerBalance(state, cust), 100, '退货后正余额 100');
  const paid = payRefundCredit(state, { customerId: cust, amount: 98, date: '2026-11-12', method: '微信' }, actor);
  assert.equal(paid.ok, true, paid.error);
  assert.equal(customerBalance(paid.state, cust), 2, '现金退款后余额减少');
  const ro = paid.state.returnOrders[0];
  const undone = deleteReturnOrder(paid.state, ro.id, actor);
  assert.equal(undone.ok, true, undone.error);
  assert.equal(customerBalance(undone.state, cust), 2 - 198, '删除退货单后余额回落');
});

test('删除销售单：关联手动采购单一并删除', () => {
  let state = base();
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor).state;
  const id = state.sales[0].id;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: id,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 1 }],
  }, actor).state;
  const result = deleteSale(state, id, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales.length, 0);
  assert.equal(result.state.purchases.length, 0, '关联采购单应一并删除');
});

test('批量填物流：写入单号并自动置为已发货', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  const [a, b] = state.sales;
  const result = updateSalesLogisticsBatch(state, [
    { id: a.id, trackingNo: 'SF1001', shippingCompany: '顺丰' },
    { id: b.id, trackingNo: 'JD2002', shippingCompany: '京东' },
  ], actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].status, 'shipped');
  assert.equal(result.state.sales[0].trackingNo, 'SF1001');
  assert.equal(result.state.sales[1].shippingCompany, '京东');
  assert.ok(result.state.audit.some((x) => x.action === 'sale.logistics.batch'));
});

test('批量填物流：已取消的单整批拒绝', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  state = changeSaleStatus(state, id, 'cancelled', actor).state;
  const result = updateSalesLogisticsBatch(state, [{ id, trackingNo: 'SF1' }], actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /已取消/);
});

test('报表毛利扣除采购运费（方案 C）', () => {
  let state = base();
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 30,
    freightCost: 20,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    date: '2026-11-18',
    freight: 45,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 2010);
  assert.equal(stats.salesCost, 1300);
  assert.equal(stats.grossProfit, 700);
  assert.equal(stats.purchaseFreight, 45);
  assert.equal(stats.profit, 655);
});

test('预收款：先记收款不核销，后续再核销到销售单', () => {
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  const created = createReceipt(state, { customerId: state.customers[0].id, amount: 500, date: '2026-11-18', method: '微信', note: '预收定金' }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  assert.equal(state.receipts.length, 1);
  assert.equal(state.sales[0].received, 0, '未核销不应计入已收');
  const alloc = allocateReceipt(state, state.receipts[0].id, [{ saleId, amount: 300 }], actor);
  assert.equal(alloc.ok, true, alloc.error);
  state = alloc.state;
  assert.equal(state.sales[0].received, 300);
  assert.equal(state.receipts[0].allocations.length, 1);
  const over = allocateReceipt(state, state.receipts[0].id, [{ saleId, amount: 300 }], actor);
  assert.equal(over.ok, false, '超出余额应拒绝');
});

test('作废收款单后销售单已收自动回退', () => {
  let state = sale(base()).state; // received 500
  assert.equal(state.sales[0].received, 500);
  const receiptId = state.receipts[0].id;
  const result = cancelReceipt(state, receiptId, '客户退款', actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].received, 0);
  assert.equal(result.state.receipts[0].cancelledAt !== '', true);
});

test('批量收款生成一张收款单并核销多张单', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 2 }] }, actor).state;
  const [a, b] = state.sales;
  const result = addSalePaymentsBatch(state, [{ id: a.id, amount: 198 }, { id: b.id, amount: 396 }], { date: '2026-11-19', method: '银行转账' }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.receipts.length, 1, '应只生成一张收款单');
  assert.equal(result.state.receipts[0].allocations.length, 2);
  assert.equal(result.state.receipts[0].amount, 594);
  assert.equal(result.state.sales[0].received, 198);
});

test('批量收款跨客户时拒绝', () => {
  let state = base();
  state = addCustomer(state, { name: '第二个客户' }, actor).state;
  const prod = state.products[0].id;
  const s1 = createSale(state, { customerId: state.customers[0].id, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor);
  state = s1.state;
  const s2 = createSale(state, { customerId: state.customers[1].id, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor);
  state = s2.state;
  const result = addSalePaymentsBatch(state, [{ id: state.sales[0].id, amount: 10 }, { id: state.sales[1].id, amount: 10 }], { date: '2026-11-19', method: '微信' }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /同一客户/);
});

test('旧收款流水迁移为收款单', () => {
  const raw = {
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20 }],
    sales: [{
      id: 's1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'pending', received: 15,
      payments: [{ id: 'pay1', date: '2026-11-01', amount: 15, method: '微信', note: '首款' }],
      lines: [{ productId: 'p1', qty: 1, price: 20 }],
    }],
  };
  const state = normalizeState(raw);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0].amount, 15);
  assert.equal(state.receipts[0].allocations[0].saleId, 's1');
  assert.equal(state.sales[0].received, 15);
  assert.equal(state.sales[0].payments.length, 1);
});

test('新增收款单金额必须大于 0', () => {
  const state = base();
  const result = createReceipt(state, { customerId: state.customers[0].id, amount: 0, date: '2026-11-18', method: '微信' }, actor);
  assert.equal(result.ok, false);
});

test('作废收款单后，销售单仍可删除（清理历史核销）', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = cancelReceipt(state, state.receipts[0].id, '', actor).state;
  const result = deleteSale(state, saleId, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales.length, 0);
  assert.equal((result.state.receipts[0].allocations || []).length, 0);
});

test('收款单可删除，余额随之减少；现金退款独立不阻塞删除', () => {
  let state = sale(base()).state;
  const removed = deleteReceipt(state, state.receipts[0].id, actor);
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.state.receipts.length, 0);
  assert.equal(removed.state.sales[0].received, 0, '删除收款单后已收归零');

  // 现金退款是独立支出，不再挂在收款单下，删除收款单不会被它阻塞
  let state2 = base();
  const cust = state2.customers[0].id;
  state2 = createReceipt(state2, { customerId: cust, amount: 200, date: '2026-11-10', method: '微信' }, actor).state;
  state2 = refundPrepayment(state2, { customerId: cust, amount: 50, date: '2026-11-11', method: '微信' }, actor).state;
  const deleted = deleteReceipt(state2, state2.receipts[0].id, actor);
  assert.equal(deleted.ok, true, deleted.error);
  assert.equal(customerBalance(deleted.state, cust), -50, '删除收款单后余额减少，退款支出保留');
});

test('已作废收款单的悬空核销不影响校验', () => {
  const raw = {
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20 }],
    sales: [{ id: 's1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'pending', lines: [{ productId: 'p1', qty: 1, price: 20 }] }],
    receipts: [{
      id: 'r1', no: 'SK1', customerId: 'c1', date: '2026-11-01', amount: 20, method: '微信',
      allocations: [{ id: 'a1', saleId: 'deleted-sale', saleNo: 'XS999', amount: 20 }],
      cancelledAt: '2026-11-02T00:00:00.000Z',
    }],
  };
  const state = normalizeState(raw);
  assert.deepEqual(validateState(state), []);
});

test('取消已收款订单：款项自动转为客户预收', () => {
  let state = sale(base()).state; // received 500
  const saleId = state.sales[0].id;
  const result = changeSaleStatus(state, saleId, 'cancelled', actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.sales[0].received, 0, '取消后不应再挂已收');
  const receipt = state.receipts.find((r) => !r.cancelledAt);
  assert.equal(receipt.allocations.length, 0, '核销应解除');
  assert.equal(receipt.amount, 500, '款项应留在收款单作为预收');
  assert.match(result.state.audit.at(-1).summary, /转为客户预收/);
});

test('批量填物流：单号格式与重复校验', () => {
  let state = base();
  const prod = state.products[0].id;
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  const [a, b] = state.sales;
  const bad = updateSalesLogisticsBatch(state, [{ id: a.id, trackingNo: 'SF1' }], actor);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /格式/);
  const dup = updateSalesLogisticsBatch(state, [{ id: a.id, trackingNo: 'SF123456' }, { id: b.id, trackingNo: 'SF123456' }], actor);
  assert.equal(dup.ok, false);
  assert.match(dup.error, /重复/);
});

test('批量填物流：可只填单号不改状态', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  const result = updateSalesLogisticsBatch(state, [{ id, trackingNo: 'SF20260001' }], actor, { markShipped: false });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].status, 'pending');
  assert.equal(result.state.sales[0].trackingNo, 'SF20260001');
});

test('删除核销时若收款单还有余额，保留为预收', () => {
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  // 收 300，核销 200，留 100 预收
  state = createReceipt(state, { customerId: state.customers[0].id, amount: 300, date: '2026-11-18', method: '微信' }, actor).state;
  const rid = state.receipts[0].id;
  state = allocateReceipt(state, rid, [{ saleId, amount: 200 }], actor).state;
  assert.equal(state.sales[0].received, 200);
  const paymentId = state.sales[0].payments[0].id;
  const removed = removeSalePayment(state, saleId, paymentId, actor);
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.state.receipts.length, 1, '收款单应保留');
  assert.equal(removed.state.sales[0].received, 0);
});

test('合并核销：多张预收一次核销到多张销售单', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-17', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 2 }] }, actor).state;
  const [a, b] = state.sales;
  state = createReceipt(state, { customerId: cust, amount: 100, date: '2026-11-10', method: '微信' }, actor).state;
  state = createReceipt(state, { customerId: cust, amount: 150, date: '2026-11-12', method: '支付宝' }, actor).state;
  const result = allocateCustomerAdvance(state, cust, [{ saleId: a.id, amount: 198 }, { saleId: b.id, amount: 52 }], actor);
  assert.equal(result.ok, true, result.error);
  const after = result.state;
  assert.equal(after.sales[0].received, 198);
  assert.equal(after.sales[1].received, 52);
  const remaining = after.receipts.reduce((sum, r) => sum + r.amount - r.allocations.reduce((x, y) => x + y.amount, 0), 0);
  assert.equal(round2Like(remaining), 0);
});

test('合并核销：余额不足时整批拒绝', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = createReceipt(state, { customerId: cust, amount: 50, date: '2026-11-18', method: '微信' }, actor).state;
  const result = allocateCustomerAdvance(state, cust, [{ saleId, amount: 100 }], actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /超过预收余额/);
});

test('合并核销：不能核销到其他客户的单', () => {
  let state = base();
  state = addCustomer(state, { name: '另一个客户' }, actor).state;
  const prod = state.products[0].id;
  state = createSale(state, { customerId: state.customers[1].id, date: '2026-11-18', lines: [{ productId: prod, price: 198, qty: 1 }] }, actor).state;
  state = createReceipt(state, { customerId: state.customers[0].id, amount: 100, date: '2026-11-18', method: '微信' }, actor).state;
  const result = allocateCustomerAdvance(state, state.customers[0].id, [{ saleId: state.sales[0].id, amount: 50 }], actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /不属于该客户/);
});

function round2Like(value) {
  return Math.round(value * 100) / 100;
}

test('撤销核销：金额回到预收余额，销售单待收恢复', () => {
  let state = sale(base()).state; // 收 500
  const saleId = state.sales[0].id;
  const receipt = state.receipts[0];
  const allocId = receipt.allocations[0].id;
  const result = voidReceiptAllocation(state, receipt.id, allocId, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.sales[0].received, 0);
  assert.equal(state.receipts[0].allocations.length, 0);
  assert.equal(state.receipts[0].amount, 500, '金额应保留在收款单');
  assert.ok(state.audit.some((a) => a.action === 'receipt.allocation.void'));
});

test('撤销核销：已作废收款单拒绝', () => {
  let state = sale(base()).state;
  const receipt = state.receipts[0];
  state = cancelReceipt(state, receipt.id, '', actor).state;
  const result = voidReceiptAllocation(state, receipt.id, receipt.allocations[0].id, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /已作废/);
});

test('已发货订单退货：状态变已退货，款项转预收，报表剔除', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { shippingCompany: '顺丰', trackingNo: 'SF123456' }).state;
  const result = changeSaleStatus(state, saleId, 'returned', actor, { reason: '客户拒收' });
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.sales[0].status, 'returned');
  assert.equal(state.sales[0].returnedAt !== '', true);
  assert.equal(state.sales[0].received, 0);
  assert.equal(state.receipts[0].allocations.length, 0);
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 0, '退货单不计入销售额');
  assert.equal(stats.salesCount, 0);
});

test('待确认订单可以直接退货（生成退货单）', () => {
  const state = sale(base()).state;
  const result = changeSaleStatus(state, state.sales[0].id, 'returned', actor, {});
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].status, 'returned');
  assert.equal(result.state.returnOrders.length, 1);
});

test('已发货满 3 天自动确认收货', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF111222333' }).state;
  state.sales[0].shippedAt = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  const changed = autoCompleteShipped(state);
  assert.equal(changed, 1);
  assert.equal(state.sales[0].status, 'completed');
  const fresh = sale(base()).state;
  fresh.sales[0].status = 'shipped';
  fresh.sales[0].shippedAt = new Date().toISOString();
  assert.equal(autoCompleteShipped(fresh), 0, '未满 3 天不自动完成');
});

test('核销明细记录时间与操作人', () => {
  let state = sale(base()).state;
  const alloc = state.receipts[0].allocations[0];
  assert.equal(typeof alloc.at, 'string');
  assert.equal(alloc.at.length > 0, true);
  assert.equal(alloc.by, actor.name);
});

test('现金退款：从客户余额扣减并记录 refundPayouts', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 300, date: '2026-11-10', method: '微信' }, actor).state;
  const result = refundPrepayment(state, { customerId: cust, amount: 100, date: '2026-11-20', method: '微信', note: '退货退款' }, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.refundPayouts.length, 1);
  assert.equal(state.refundPayouts[0].amount, 100);
  assert.equal(state.refundPayouts[0].note, '退货退款');
  assert.equal(customerBalance(state, cust), 200);
  const over = refundPrepayment(state, { customerId: cust, amount: 999, date: '2026-11-20', method: '微信' }, actor);
  assert.equal(over.ok, false);
  assert.match(over.error, /客户当前余额/);
});

test('撤销退货：恢复已发货并尽量重新核销预收', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF55550001' }).state;
  state = changeSaleStatus(state, saleId, 'returned', actor, { reason: '拒收' }).state;
  assert.equal(state.sales[0].received, 0);
  const undo = changeSaleStatus(state, saleId, 'shipped', actor, {});
  assert.equal(undo.ok, true, undo.error);
  const restored = undo.state.sales[0];
  assert.equal(restored.status, 'shipped');
  assert.equal(restored.returnedAt, '');
  assert.equal(restored.received, 500, '应把预收余额重新核销回来');
});

test('现金退款单号按月递增，跨天不重置', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 500, date: '2026-11-10', method: '微信' }, actor).state;
  state = refundPrepayment(state, { customerId: cust, amount: 100, date: '2026-11-20', method: '微信' }, actor).state;
  state = refundPrepayment(state, { customerId: cust, amount: 50, date: '2026-11-20', method: '微信' }, actor).state;
  const nos = state.refundPayouts.map((p) => p.no);
  assert.equal(nos[0], 'XJ202611-001');
  assert.equal(nos[1], 'XJ202611-002');
});

test('撤销现金退款：金额回到客户余额', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 300, date: '2026-11-10', method: '微信' }, actor).state;
  state = refundPrepayment(state, { customerId: cust, amount: 100, date: '2026-11-20', method: '微信' }, actor).state;
  const payoutId = state.refundPayouts[0].id;
  const result = voidCustomerPayout(state, payoutId, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.refundPayouts.length, 0);
  assert.equal(customerBalance(result.state, cust), 300, '撤销后退款金额回到客户余额');
});

test('对外状态只带最近 60 条审计', () => {
  let state = base();
  for (let i = 0; i < 80; i += 1) {
    state = addCustomer(state, { name: `客户${i}` }, actor).state;
  }
  const pub = publicState(state);
  assert.equal(pub.audit.length, 60);
  assert.ok(state.audit.length > 60);
});

test('退货并取消关联采购后，报表不再计入该采购运费', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: saleId,
    date: '2026-11-18',
    freight: 50,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF123456' }).state;
  state = changeSaleStatus(state, saleId, 'returned', actor, { reason: '拒收' }).state;
  state = changePurchaseStatus(state, poId, 'cancelled', actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 0);
  assert.equal(stats.purchaseFreight, 0);
});

test('现金退款可关联销售单，且不能关联别家客户的单', () => {
  let state = base();
  const cust = state.customers[0].id;
  const created = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  const saleId = state.sales[0].id;
  state = createReceipt(state, { customerId: cust, amount: 300, date: '2026-11-10', method: '微信' }, actor).state;
  const ok = refundPrepayment(state, { customerId: cust, amount: 100, date: '2026-11-20', method: '微信', saleId }, actor);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.state.refundPayouts[0].saleNo, state.sales[0].no);
  const withOther = addCustomer(ok.state, { name: '别家客户' }, actor);
  const otherCustomer = withOther.state.customers[1].id;
  const bad = refundPrepayment(withOther.state, { customerId: otherCustomer, amount: 10, date: '2026-11-20', method: '微信', saleId }, actor);
  assert.equal(bad.ok, false);
});

test('整单退货：退货入账，不再自动退款', () => {
  let state = sale(base()).state; // 收 500
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF90000001' }).state;
  const result = changeSaleStatus(state, saleId, 'returned', actor, { reason: '拒收' });
  assert.equal(result.ok, true, result.error);
  state = result.state;
  const saleAfter = state.sales[0];
  assert.equal(saleAfter.status, 'returned');
  assert.equal(saleAfter.received, 0);
  assert.equal(state.receipts.flatMap((r) => r.refunds || []).length, 0, '不再自动生成退款');
  assert.equal(state.returnOrders.length, 1, '生成负数退货单');
  assert.equal(customerBalance(state, saleAfter.customerId), 500, '退货加余额，原已收转为客户余额');
});

test('整单退货不再校验退款金额，refundAmount 参数被忽略', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF90000002' }).state;
  const result = changeSaleStatus(state, saleId, 'returned', actor, { refundAmount: 9999 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.receipts.flatMap((r) => r.refunds || []).length, 0, '退款金额不再自动执行');
});

test('退货填 0 元退款时保留为预收', () => {
  let state = sale(base()).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF90000003' }).state;
  const result = changeSaleStatus(state, saleId, 'returned', actor, { refundAmount: 0 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.receipts[0].refunds.length, 0);
  assert.equal(result.state.receipts[0].allocations.length, 0);
});

test('部分退货：只退一盒 + 运费，余额增加、订单状态不变', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 2000, lines: [{ productId: state.products[0].id, price: 200, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, { trackingNo: 'SF80000001' }).state;
  const lineId = state.sales[0].lines[0].id;
  const balanceBefore = customerBalance(state, cust); // 2000 − 2030 = −30
  const result = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], freight: 30, reason: '只退一盒' }, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  const sale = state.sales[0];
  assert.equal(sale.status, 'shipped', '部分退货不改整单状态');
  assert.equal(sale.lines[0].returnedQty, 1);
  assert.equal(sale.returnedAmount, 230);
  assert.equal(customerBalance(state, cust), balanceBefore + 230, '余额增加 230');
  assert.equal(state.receipts.flatMap((r) => r.refunds || []).length, 0, '不生成退款');
});

test('部分退货：只退运费', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 25, received: 400, lines: [{ productId: state.products[0].id, price: 200, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const result = partialReturn(state, { id: saleId, items: [], freight: 25 }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].returnedAmount, 25);
  assert.equal(result.state.sales[0].lines[0].returnedQty, 0);
});

test('部分退货：数量超限被拒绝，退运费直接加余额', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 400, lines: [{ productId: state.products[0].id, price: 200, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const tooMany = partialReturn(state, { id: saleId, items: [{ lineId, qty: 5 }] }, actor);
  assert.equal(tooMany.ok, false);
  const balanceBefore = customerBalance(state, cust); // 400 − 400 = 0
  const tooMuchFreight = partialReturn(state, { id: saleId, items: [], freight: 999 }, actor);
  assert.equal(tooMuchFreight.ok, true, tooMuchFreight.error);
  assert.equal(customerBalance(tooMuchFreight.state, cust), balanceBefore + 999, '退运费直接加余额，不再记应退挂账');
});

test('部分退货退完全部数量后订单转为已退货', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 400, lines: [{ productId: state.products[0].id, price: 200, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const result = partialReturn(state, { id: saleId, items: [{ lineId, qty: 2 }] }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].status, 'returned');
});

test('部分退货后报表按净额统计', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 1000, lines: [{ productId: state.products[0].id, price: 200, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], freight: 30 }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 1800, '销售额应为 2030 - 230');
  const sale = state.sales[0];
  assert.equal(sale.netAmount, 1800);
  assert.equal(sale.netCost, round2Like(sale.totalCost - sale.returnedCost));
  assert.equal(sale.received, 770, '退款后已收应减少');
});

test('撤销部分退货：退款冲回、已退数量恢复', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 1000, lines: [{ productId: state.products[0].id, price: 200, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const returned = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], freight: 30 }, actor);
  assert.equal(returned.ok, true, returned.error);
  state = returned.state;
  const returnId = state.sales[0].returns[0].id;
  assert.equal(state.sales[0].received, 770);
  const undone = voidPartialReturn(state, saleId, returnId, actor);
  assert.equal(undone.ok, true, undone.error);
  state = undone.state;
  const sale = state.sales[0];
  assert.equal(sale.lines[0].returnedQty, 0);
  assert.equal(sale.returnedAmount, 0);
  assert.equal(sale.returns.length, 0);
  assert.equal(sale.received, 1000, '撤销后已收应恢复');
  assert.equal(state.receipts[0].refunds.length, 0, '退款应冲回');
});

test('退运费可以超过本单运费', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 20, received: 400, lines: [{ productId: state.products[0].id, price: 200, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const result = partialReturn(state, { id: saleId, items: [], freight: 100 }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].returnedAmount, 100);
});

test('整单退货会合并已有部分退货，并标记剩余数量', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 1000, lines: [{ productId: state.products[0].id, price: 200, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }], freight: 0 }, actor).state;
  const whole = changeSaleStatus(state, saleId, 'returned', actor, { refundAmount: 800 });
  assert.equal(whole.ok, true, whole.error);
  const sale = whole.state.sales[0];
  assert.equal(sale.status, 'returned');
  assert.equal(sale.lines[0].returnedQty, 10, '剩余数量应全部标记已退');
  assert.equal(sale.returns.length, 2, '应补一条整单退货记录');
});

test('商品维毛利不扣运费（运费客户承担，不垫付）', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, {
    customerId: cust,
    date: '2026-11-18',
    freight: 50,
    received: 100,
    lines: [{ productId: state.products[0].id, price: 200, qty: 10 }],
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  const row = stats.topProducts.find((p) => p.productId === state.products[0].id);
  const expected = 10 * (200 - state.products[0].costPrice);
  assert.equal(row.profit, expected, '商品毛利不应被运费扣减');
  // 订单层面：运费收入 50 与实付运费 0 的差额才影响毛利；没垫付时毛利 = 商品毛利
  const sale = state.sales[0];
  assert.equal(sale.profit, expected);
});

test('普通成员只能删除自己创建的单据', () => {
  const member = { id: 'u-member-1', name: '成员甲', role: 'member' };
  const other = { id: 'u-member-2', name: '成员乙', role: 'member' };
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, member).state;
  const saleId = state.sales[0].id;
  const denied = deleteSale(state, saleId, other);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /只能删除自己创建/);
  const ok = deleteSale(state, saleId, member);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.state.sales.length, 0);
});

test('采购单删除：有付款也可删，付款记录一并删除', () => {
  let state = base();
  state = createPurchase(state, { supplierId: state.suppliers[0].id, date: '2026-11-18', lines: [{ productId: state.products[0].id, cost: 100, qty: 2 }] }, actor).state;
  const poId = state.purchases[0].id;
  state = addPurchasePayment(state, poId, { amount: 50, date: '2026-11-18', method: '微信' }, actor).state;
  const removed = deletePurchase(state, poId, actor);
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.state.purchases.length, 0);
  assert.equal(customerLedger(removed.state, removed.state.customers[0].id).advance, 0);
});

test('现金退款单号跨月递增', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 800, date: '2026-11-10', method: '微信' }, actor).state;
  state = refundPrepayment(state, { customerId: cust, amount: 100, date: '2026-11-25', method: '微信' }, actor).state;
  state = refundPrepayment(state, { customerId: cust, amount: 60, date: '2026-12-05', method: '微信' }, actor).state;
  const nos = state.refundPayouts.map((p) => p.no);
  assert.equal(nos[0], 'XJ202611-001');
  assert.equal(nos[1], 'XJ202612-001');
});

test('退货生成负数退货单，撤销部分退货会删除对应退货单', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 1000, lines: [{ productId: state.products[0].id, price: 198, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  const partial = partialReturn(state, { id: saleId, items: [{ lineId, qty: 2 }], freight: 10, reason: '退两盒' }, actor);
  assert.equal(partial.ok, true, partial.error);
  state = partial.state;
  assert.equal(state.returnOrders.length, 1);
  const ro = state.returnOrders[0];
  assert.equal(ro.amount, -406, '退货单金额应为负数（2×198+10）');
  assert.equal(ro.originalSaleNo, state.sales[0].no);
  assert.equal(ro.no.startsWith('TH'), true);
  const returnId = state.sales[0].returns[0].id;
  assert.equal(state.sales[0].returns[0].returnOrderId, ro.id);
  const undone = voidPartialReturn(state, saleId, returnId, actor);
  assert.equal(undone.ok, true, undone.error);
  assert.equal(undone.state.returnOrders.length, 0, '撤销后退货单应删除');
});

test('客户余额汇总：收款 + 退货 − 销售 − 退款', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', received: 300, lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  const lineId = state.sales[0].lines[0].id;
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }] }, actor).state;
  const ledger = customerLedger(state, cust);
  const detail = customerBalanceDetail(state, cust);
  assert.equal(ledger.salesCount, 1);
  assert.equal(ledger.salesAmount, 198, '销售合计为退货后净额');
  assert.equal(ledger.returnedAmount, 198);
  assert.equal(detail.receipts, 300);
  assert.equal(detail.returns, 198);
  assert.equal(detail.sales, 396);
  assert.equal(detail.refunds, 0);
  assert.equal(detail.balance, 102, '余额 = 300 + 198 − 396');
  assert.equal(ledger.balance, 102);
});

test('客户余额总账迁移：写入期初余额且幂等', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createReceipt(state, { customerId: cust, amount: 500, date: '2026-11-10', method: '微信' }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-10', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const result = migrateToBalanceState(state, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.ledgerMigrated, true);
  assert.equal(result.state.customers[0].openingBalance, 104, '500 − 396');
  assert.equal(result.total, 104);
  const again = migrateToBalanceState(result.state, actor);
  assert.equal(again.changed, 0, '重复迁移不生效');
  assert.equal(again.total, 104);
});

test('旧数据兼容：内联退货（无退货单）计入客户余额与流水', () => {
  const raw = {
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20 }],
    sales: [
      {
        id: 's1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'pending', received: 10,
        lines: [{ id: 'l1', productId: 'p1', qty: 2, price: 20 }],
        returns: [{ id: 'r1', date: '2026-11-02', items: [{ lineId: 'l1', name: '礼盒', qty: 1, unitPrice: 20, amount: 20 }], amount: 20 }],
        returnedAmount: 20,
      },
      {
        id: 's2', no: 'XS2', date: '2026-11-01', customerId: 'c1', status: 'returned', received: 20,
        lines: [{ id: 'l2', productId: 'p1', qty: 1, price: 20 }],
        returnedAmount: 20,
      },
    ],
  };
  const state = normalizeState(raw);
  // 收款 10+20=30，销售 40+20=60，退货 20（部分）+ 20（整单）=40 → 余额 10
  assert.equal(customerBalance(state, 'c1'), 10);
  const entries = customerBalanceEntries(state, 'c1').entries;
  assert.equal(entries.reduce((s, e) => s + e.amount, 0), 10, '流水合计应等于余额');
  assert.ok(entries.some((e) => e.type === '退货（历史）'), '应补出历史退货流水');
});

test('删除销售单影响包含旧版内联退货', () => {
  const raw = {
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 100 }],
    sales: [{
      id: 's1', no: 'XS1', date: '2026-11-01', customerId: 'c1', status: 'pending', received: 50,
      lines: [{ id: 'l1', productId: 'p1', qty: 1, price: 100 }],
      returnedAmount: 40,
      returns: [{ id: 'r1', date: '2026-11-02', items: [{ lineId: 'l1', name: '礼盒', qty: 0, unitPrice: 100, amount: 0 }], amount: 40 }],
    }],
  };
  const state = normalizeState(raw);
  assert.equal(customerBalance(state, 'c1'), -10, '50 收款 + 40 退货 − 100 销售');
  const impact = saleDeleteImpact(state, 's1');
  assert.equal(impact.returnedAmount, 40, '影响评估应包含内联退货');
  assert.equal(impact.balanceChange, 60, '删除后余额应增加 60');
  const deleted = deleteSale(state, 's1', actor);
  assert.equal(deleted.ok, true, deleted.error);
  assert.equal(customerBalance(deleted.state, 'c1'), 50, '删除后只剩 50 收款');
});

test('删除退货单后恢复退货前状态（待确认不会变已发货）', () => {
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-10', lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'returned', actor, { reason: '整单退' }).state;
  assert.equal(state.sales[0].status, 'returned');
  const undone = deleteReturnOrder(state, state.returnOrders[0].id, actor);
  assert.equal(undone.ok, true, undone.error);
  assert.equal(undone.state.sales[0].status, 'pending', '待确认单删除退货单应回到待确认');
  assert.equal(undone.state.sales[0].returnedAt, '', '退货时间应清空');

  let shipped = base();
  shipped = createSale(shipped, { customerId: shipped.customers[0].id, date: '2026-11-10', lines: [{ productId: shipped.products[0].id, price: 198, qty: 1 }] }, actor).state;
  const sid = shipped.sales[0].id;
  shipped = changeSaleStatus(shipped, sid, 'processing', actor).state;
  shipped = changeSaleStatus(shipped, sid, 'shipped', actor, { trackingNo: 'SF123456' }).state;
  shipped = changeSaleStatus(shipped, sid, 'returned', actor, { reason: '拒收' }).state;
  const undone2 = deleteReturnOrder(shipped, shipped.returnOrders[0].id, actor);
  assert.equal(undone2.ok, true, undone2.error);
  assert.equal(undone2.state.sales[0].status, 'shipped', '已发货单删除退货单应回到已发货');
});

test('部分退货同一行重复提交不会退超', () => {
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-10', lines: [{ productId: state.products[0].id, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  const lineId = state.sales[0].lines[0].id;
  const over = partialReturn(state, { id: saleId, items: [{ lineId, qty: 2 }, { lineId, qty: 2 }], date: '2026-11-11' }, actor);
  assert.equal(over.ok, false, '同一行重复提交不能超过可退数量');
  assert.match(over.error, /最多还能退/);
  const split = partialReturn(state, { id: saleId, items: [{ lineId, qty: 1 }, { lineId, qty: 1 }], date: '2026-11-11' }, actor);
  assert.equal(split.ok, true, split.error);
  assert.equal(split.state.sales[0].lines[0].returnedQty, 2);
  assert.equal(split.state.sales[0].returnedAmount, 396);
});

test('20000 例子全流程：预收 → 开单 → 补款 → 退货 → 现金退款', () => {
  let state = base();
  const cust = state.customers[0].id;
  const prod = state.products[0].id;
  state = createReceipt(state, { customerId: cust, amount: 20000, date: '2026-11-10', method: '银行转账' }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-10', lines: [{ productId: prod, price: 1000, qty: 8 }] }, actor).state;
  state = createSale(state, { customerId: cust, date: '2026-11-10', lines: [{ productId: prod, price: 1000, qty: 15 }] }, actor).state;
  assert.equal(customerBalance(state, cust), -3000);

  state = addSalePayment(state, state.sales[1].id, { amount: 3000, date: '2026-11-10', method: '微信' }, actor).state;
  assert.equal(customerBalance(state, cust), 0);

  const firstSaleId = state.sales[0].id;
  const lineId = state.sales[0].lines[0].id;
  state = partialReturn(state, { id: firstSaleId, items: [{ lineId, qty: 2 }], date: '2026-11-11', reason: '退两盒' }, actor).state;
  assert.equal(customerBalance(state, cust), 2000);

  state = refundPrepayment(state, { customerId: cust, amount: 2000, date: '2026-11-11', method: '微信' }, actor).state;
  assert.equal(customerBalance(state, cust), 0);

  // 撤销现金退款，余额回到 2000
  const payoutId = state.refundPayouts[0].id;
  state = voidCustomerPayout(state, payoutId, actor).state;
  assert.equal(customerBalance(state, cust), 2000);
});

test('新建销售单自动生成采购单（可关闭）', () => {
  const state0 = base();
  state0.settings.autoPurchase = true;
  const cust = state0.customers[0].id;
  const created = createSale(state0, { customerId: cust, date: '2026-11-18', lines: [{ productId: state0.products[0].id, price: 198, qty: 2 }] }, actor);
  assert.equal(created.ok, true, created.error);
  let state = created.state;
  assert.equal(state.purchases.length, 1);
  const po = state.purchases[0];
  assert.equal(po.salesId, state.sales[0].id);
  assert.equal(po.lines[0].qty, 2);
  assert.equal(po.lines[0].cost, 128);
  assert.equal(state.suppliers.some((s) => s.code === 'AUTO'), true);
  state.settings.autoPurchase = false;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor).state;
  assert.equal(state.purchases.length, 1, '关闭开关后不再自动生成');
});

test('销售运费由客户承担：计入订单金额和待收', () => {
  let state = base();
  const result = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 30,
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor);
  assert.equal(result.ok, true, result.error);
  const created = result.state.sales[0];
  assert.equal(created.goodsAmount, 198);
  assert.equal(created.freight, 30);
  assert.equal(created.totalAmount, 228);
  assert.equal(paymentStatus(created.totalAmount, created.received).unpaid, 228);
});

test('销售运费不进毛利（客户承担、不垫付）', () => {
  const state = base();
  const result = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 30,
    freightCost: 20,
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor);
  assert.equal(result.ok, true, result.error);
  const created = result.state.sales[0];
  assert.equal(created.totalAmount, 228);
  // 商品成本 128 + 实付运费 20（运费仍挂在订单成本里用于对账）
  assert.equal(created.totalCost, 148);
  // 毛利只算货品：198 - 128 = 70，运费由客户承担不计入毛利
  assert.equal(created.profit, 70);
});

test('销售运费可后期单独修改，不受已完成状态限制', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  state = changeSaleStatus(state, id, 'processing', actor).state;
  state = changeSaleStatus(state, id, 'shipped', actor).state;
  state = changeSaleStatus(state, id, 'completed', actor).state;
  assert.equal(state.sales[0].status, 'completed');
  const result = updateSaleFreight(state, id, { freight: 35, freightCost: 25 }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].freight, 35);
  assert.equal(result.state.sales[0].totalAmount, 2015);
  assert.equal(result.state.sales[0].totalCost, 1305);
});

test('运费改小导致已收款超过订单金额时拒绝', () => {
  let state = base();
  const created = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  const id = state.sales[0].id;
  state = addSalePayment(state, id, { amount: 2050, date: '2026-11-18', method: '微信' }, actor).state;
  assert.equal(state.sales[0].totalAmount, 2080);
  assert.equal(state.sales[0].received, 2050);
  // 运费降到 10 后总额 1990，已收 2050 超额，应拒绝
  const result = updateSaleFreight(state, id, { freight: 10 }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /已收款/);
});

test('采购运费由我方承担：计入采购金额和待付', () => {
  let state = sale(base()).state;
  const result = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    date: '2026-11-18',
    freight: 20,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor);
  assert.equal(result.ok, true, result.error);
  const po = result.state.purchases[0];
  assert.equal(po.goodsAmount, 1280);
  assert.equal(po.freight, 20);
  assert.equal(po.totalAmount, 1300);
});

test('采购运费可后期单独修改，不受已到货状态限制', () => {
  let state = sale(base()).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const id = state.purchases[0].id;
  state = changePurchaseStatus(state, id, 'ordered', actor).state;
  state = changePurchaseStatus(state, id, 'shipped', actor).state;
  state = changePurchaseStatus(state, id, 'received', actor).state;
  assert.equal(state.purchases[0].status, 'received');
  const result = updatePurchaseFreight(state, id, { freight: 45 }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.purchases[0].freight, 45);
  assert.equal(result.state.purchases[0].totalAmount, 1325);
});

test('采购单可关联销售单，并自动计算采购金额和待付款', () => {
  let state = sale(base()).state;
  const result = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: state.sales[0].id,
    date: '2026-11-17',
    paid: 1000,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor);
  assert.equal(result.ok, true, result.error);
  const po = result.state.purchases[0];
  assert.equal(po.no, 'CG20261117-001');
  assert.equal(po.salesNo, state.sales[0].no);
  assert.equal(po.totalAmount, 1280);
  assert.equal(po.paid, 1000);
  assert.equal(po.status, 'pending');
});

test('采购状态流转与到货付款', () => {
  let state = sale(base()).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const id = state.purchases[0].id;
  let result = changePurchaseStatus(state, id, 'ordered', actor);
  assert.equal(result.ok, true, result.error);
  result = changePurchaseStatus(result.state, id, 'shipped', actor, { shippingCompany: '德邦', trackingNo: 'DB1' });
  assert.equal(result.ok, true, result.error);
  result = changePurchaseStatus(result.state, id, 'received', actor, { paid: 1280 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.purchases[0].status, PURCHASE_STATUS.received.label ? 'received' : '');
  assert.equal(result.state.purchases[0].paid, 1280);
});

test('收款/付款更新不能超过总额', () => {
  let state = sale(base()).state;
  const sid = state.sales[0].id;
  assert.equal(updateSalePayment(state, sid, 9999, actor).ok, false);
  const result = updateSalePayment(state, sid, 1980, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(paymentStatus(result.state.sales[0].totalAmount, result.state.sales[0].received).unpaid, 0);
});

test('商品编码唯一，修改商品不影响历史单据金额', () => {
  let state = sale(base()).state;
  const product = state.products[0];
  const before = state.sales[0].totalAmount;
  const dup = addProduct(state, { name: '重复', code: 'gift-001', costPrice: 1 }, actor);
  assert.equal(dup.ok, false);
  const result = updateProduct(state, product.id, {
    code: 'GIFT-002', name: '新春坚果礼盒（升级）', category: '礼盒', spec: '10 件套', unit: '盒',
    supplierId: state.suppliers[0].id, costPrice: 140, salePrice: 218,
  }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales[0].totalAmount, before);
  assert.equal(result.state.sales[0].lines[0].cost, 1280, '历史成本快照不随商品成本变化');
});

test('有销售记录的商品/客户不能删除', () => {
  const state = sale(base()).state;
  assert.equal(deleteProduct(state, state.products[0].id, actor).ok, false);
  assert.equal(deleteCustomer(state, state.customers[0].id, actor).ok, false);
});

test('报表统计销售、采购、毛利和应收应付', () => {
  let state = sale(base()).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: state.sales[0].id,
    date: '2026-11-17',
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
    paid: 800,
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 1980);
  assert.equal(stats.salesCost, 1280);
  assert.equal(stats.profit, 700);
  assert.equal(stats.purchaseAmount, 1280);
  assert.equal(stats.receivable, 1480);
  assert.equal(stats.payable, 480);
  assert.equal(stats.daily[0].date, '2026-11-17');
  assert.equal(stats.topCustomers[0].name, '云启科技');
});

test('取消的销售单不计入报表应收', () => {
  let state = sale(base()).state;
  const id = state.sales[0].id;
  state = changeSaleStatus(state, id, 'cancelled', actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 0);
  assert.equal(stats.receivable, 0);
});

test('审计记录操作人、动作和单号', () => {
  const state = sale(base()).state;
  const entry = state.audit.at(-1);
  assert.equal(entry.userId, actor.id);
  assert.equal(entry.userName, actor.name);
  assert.equal(entry.action, 'sale.create');
  assert.equal(entry.targetNo, 'XS20261117-001');
  assert.match(entry.summary, /新建销售单/);
});

test('单号按日期和类型递增', () => {
  let state = sale(base()).state;
  assert.equal(generateDocumentNo(state, 'sale', '2026-11-17'), 'XS20261117-002');
  assert.equal(generateDocumentNo(state, 'purchase', '2026-11-17'), 'CG20261117-001');
});

test('对外状态不包含密码散列', () => {
  const state = createEmptyState();
  state.users.push({
    id: 'u1', username: 'admin', name: '管理员', role: 'admin', active: true,
    passwordHash: 'secret-hash', passwordSalt: 'secret-salt', createdAt: '', updatedAt: '', lastLoginAt: '',
  });
  const safe = publicState(state);
  assert.equal(safe.users[0].passwordHash, undefined);
  assert.equal(safe.users[0].passwordSalt, undefined);
  assert.equal(safe.users[0].username, 'admin');
});

test('同一商品重复填写会自动合并数量', () => {
  const state = base();
  const result = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [
      { productId: state.products[0].id, price: 198, qty: 1 },
      { productId: state.products[0].id, price: 198, qty: 2 },
    ],
  }, actor);
  assert.equal(result.ok, true, result.error);
  const sale = result.state.sales[0];
  assert.equal(sale.lines.length, 1);
  assert.equal(sale.lines[0].qty, 3);
});

test('导入数据会重算金额并拒绝无效引用', () => {
  const raw = {
    suppliers: [{ id: 's1', code: 'S1', name: '供应商' }],
    customers: [{ id: 'c1', code: 'C1', name: '客户' }],
    products: [{ id: 'p1', code: 'P1', name: '礼盒', costPrice: 10, salePrice: 20, supplierId: 's1' }],
    sales: [{ id: 'so1', no: 'XS1', customerId: 'c1', status: 'pending', lines: [{ productId: 'p1', qty: 2, price: 20 }] }],
  };
  const state = normalizeState(raw);
  assert.equal(state.sales[0].totalAmount, 40);
  assert.equal(state.sales[0].totalCost, 20);
  assert.equal(validateState(state).length, 0);
  raw.sales[0].lines[0].productId = 'missing';
  const bad = normalizeState(raw);
  assert.ok(validateState(bad).some((e) => e.includes('商品不存在')));
});
















