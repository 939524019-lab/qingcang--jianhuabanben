import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCustomer, addProduct, addPurchasePayment, addSalePayment, addSalePaymentsBatch, addSupplier,
  allocateCustomerAdvance, allocateReceipt, cancelReceipt, createReceipt, deleteReceipt,
  changePurchaseStatus, changeSaleStatus,
  batchChangePurchaseStatus, supplierLedger, supplierBalances,
  createEmptyState, createPurchase, createSale, deleteCustomer, deleteProduct, deleteSale, saleDeleteImpact,
  generateDocumentNo, normalizeState, paymentStatus, periodStats, publicState,
  removeSalePayment, refundPrepayment, partialReturn, voidPartialReturn, customerLedger, customerBalance, customerBalanceDetail, customerBalanceEntries,
  payRefundCredit, deleteReturnOrder, undoSaleReturn, voidCustomerPayout, migrateToBalanceState, autoCompleteShipped, deletePurchase, updateProduct, updatePurchase, updatePurchaseFreight, updateSale, updateSaleFreight, updateSalePayment, updateSalesLogisticsBatch, validateState,
  voidReceiptAllocation,
  createQuote, confirmQuote, convertQuote, orderGroupSummaries, purchaseViewList,
  issueH5Token, revokeH5Token, splitSale, createSeason, closeSeason, reopenSeason, activateSeason, createPackagesFromAddresses, changePackageStatus, batchUpdatePackageLogistics, closeSaleRemaining, packageAddressGroups,
  shipSaleOrder, shipPurchaseOrder,
  addPurchaseViewPayment, updatePriceLockActual, supplierReconciliation, customerReconciliation,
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

test('报表毛利按销售总额−实际成本（关联采购，方案 C）', () => {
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
    salesId: state.sales[0].id,
    date: '2026-11-18',
    freight: 45,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.salesAmount, 2010);
  // 实际成本 = 采购商品 1280 + 采购运费 45
  assert.equal(stats.salesCost, 1325);
  assert.equal(stats.actualCost, 1325);
  assert.equal(stats.grossProfit, 700);
  assert.equal(stats.freightRevenue, 30);
  assert.equal(stats.freightCost, 45);
  assert.equal(stats.freightNet, -15);
  assert.equal(stats.purchaseFreight, 45);
  // 毛利 = 销售总额 2010 − 实际成本 1325
  assert.equal(stats.profit, 685);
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

test('商品维毛利不摊运费；销售单毛利含客户运费收入', () => {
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
  assert.equal(row.profit, expected, '商品维毛利不应被运费扣减');
  // 订单层面：客户运费 50 是收入，实付运费 0；毛利 = 商品毛利 720 + 50
  const sale = state.sales[0];
  assert.equal(sale.profit, expected + 50);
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

test('一键发货：销售单生成包裹，采购单只发自己供应商的货', () => {
  let state = base();
  state = createSale(state, { customerId: state.customers[0].id, date: '2026-11-24', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  let shipped = shipSaleOrder(state, saleId, { expressCompany: '顺丰', expressNo: 'SF-SALE-1' }, actor);
  assert.equal(shipped.ok, true, shipped.error);
  state = shipped.state;
  assert.equal(state.packages.length, 1);
  assert.equal(state.packages[0].status, 'shipped');
  assert.equal(state.packages[0].expressNo, 'SF-SALE-1');
  assert.equal(state.sales[0].status, 'shipped');
  assert.equal(state.sales[0].lines[0].remainingQty, 0);

  let pstate = base();
  pstate.settings.autoPurchase = true;
  pstate = createSale(pstate, { customerId: pstate.customers[0].id, date: '2026-11-24', lines: [{ productId: pstate.products[0].id, price: 198, qty: 1 }] }, actor).state;
  const po = pstate.purchases[0];
  const purchaseShipped = shipPurchaseOrder(pstate, po.id, { expressCompany: '京东', expressNo: 'JD-PO-1' }, actor);
  assert.equal(purchaseShipped.ok, true, purchaseShipped.error);
  pstate = purchaseShipped.state;
  assert.equal(pstate.purchases[0].status, 'ordered');
  assert.equal(pstate.purchases[0].trackingNo, 'JD-PO-1');
  assert.equal(pstate.packages.length, 1);
  assert.equal(pstate.sales[0].status, 'shipped');
});

test('包裹状态自动推导销售状态：已发货→已完成（部分发货用剩余数量表示）', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-24', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const sale = state.sales[0];
  const line = sale.lines[0];
  state = changeSaleStatus(state, sale.id, 'processing', actor).state;
  const imported = createPackagesFromAddresses(state, {
    salesOrderId: sale.id,
    rows: [
      { salesOrderId: sale.id, lineId: line.id, qty: 1, receiver: '甲', phone: '13800000001', region: '杭州', address: '测试路 1 号' },
      { salesOrderId: sale.id, lineId: line.id, qty: 1, receiver: '乙', phone: '13800000002', region: '杭州', address: '测试路 2 号' },
    ],
  }, actor);
  assert.equal(imported.ok, true, imported.error);
  state = imported.state;
  assert.equal(state.sales[0].status, 'processing');
  state = changePackageStatus(state, state.packages[0].id, 'shipped', { expressCompany: '顺丰', expressNo: 'SF001' }, actor).state;
  assert.equal(state.sales[0].status, 'shipped', '一个包裹发出仍是已发货，进度用剩余数量表示');
  state = changePackageStatus(state, state.packages[1].id, 'shipped', { expressCompany: '顺丰', expressNo: 'SF002' }, actor).state;
  assert.equal(state.sales[0].status, 'shipped');
  state = changePackageStatus(state, state.packages[0].id, 'signed', {}, actor).state;
  assert.equal(state.sales[0].status, 'shipped');
  state = changePackageStatus(state, state.packages[1].id, 'signed', {}, actor).state;
  assert.equal(state.sales[0].status, 'completed', '全部签收自动完成');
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
  assert.equal(po.supplierId, state.suppliers.find((s) => s.id === state.products[0].supplierId).id);
  assert.equal(po.customerId, cust);
  assert.equal(po.customerName, state.customers[0].name);
  state.settings.autoPurchase = false;
  state = createSale(state, { customerId: cust, date: '2026-11-18', lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor).state;
  assert.equal(state.purchases.length, 1, '关闭开关后不再自动生成');
});

test('多供应商销售自动拆采购单：客户/运费分摊/改价/删除回退', () => {
  let state = base();
  state.settings.autoPurchase = true;
  const cust = state.customers[0].id;
  state = addSupplier(state, { name: '第二供应商' }, actor).state;
  const supplierB = state.suppliers.find((s) => s.name === '第二供应商');
  state = addProduct(state, { name: '第二商品', supplierId: supplierB.id, costPrice: 50, salePrice: 80 }, actor).state;
  const created = createSale(state, {
    customerId: cust,
    date: '2026-11-24',
    freight: 30,
    lines: [
      { productId: state.products[0].id, price: 200, qty: 2 },
      { productId: state.products[1].id, price: 80, qty: 3 },
    ],
  }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  assert.equal(state.purchases.length, 2, '按两个供应商拆成两张采购单');
  assert.equal(state.purchases.map((p) => p.customerId).every((id) => id === cust), true);
  assert.equal(state.purchases.reduce((sum, p) => sum + p.freight, 0), 0, '客户运费不摊到采购运费');
  const goodsCost = state.sales[0].lines.reduce((sum, line) => sum + line.unitCost * line.qty, 0);
  assert.equal(state.purchases.reduce((sum, p) => sum + p.totalAmount, 0), goodsCost);
  const first = state.purchases.find((p) => p.supplierId === state.products[0].supplierId);
  const edited = updatePurchase(state, first.id, { lines: [{ productId: state.products[0].id, cost: 120, qty: 2 }] }, actor);
  assert.equal(edited.ok, true, edited.error);
  state = edited.state;
  assert.equal(state.sales[0].lines[0].unitCost, 120, '改采购价回写销售成本');
  const deleted = deletePurchase(state, first.id, actor);
  assert.equal(deleted.ok, true, deleted.error);
  state = deleted.state;
  assert.equal(state.purchases.length, 1);
  assert.equal(state.sales[0].lines[0].unitCost, 128, '删除采购单后成本回退商品库');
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

test('销售运费按收入、实付运费按成本计入毛利', () => {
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
  // 毛利 = 销售总额 228 − 实际成本 148 = 80（商品毛利 70 + 运费净额 10）
  assert.equal(created.profit, 80);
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

test('自动采购带入实付运费：采购总额=商品成本+运费（加价）', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const po = state.purchases.find((p) => p.salesId === state.sales[0].id);
  assert.ok(po, '应自动生成采购单');
  assert.equal(po.goodsAmount, 1280);
  assert.equal(po.freight, 80);
  assert.equal(po.totalAmount, 1360);
  assert.equal(po.autoGenerated, true);
  assert.equal(po.freightAuto, true);
  const sale = state.sales[0];
  assert.equal(sale.totalAmount, 2080);
  assert.equal(sale.actualCost, 1360);
  assert.equal(sale.profit, 720, '商品毛利 700 + 运费加价 20');
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.profit, 720);
  assert.equal(stats.freightRevenue, 100);
  assert.equal(stats.freightCost, 80);
  assert.equal(stats.freightNet, 20);
});

test('自动采购不把客户运费当成供应商实际运费', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const po = state.purchases[0];
  assert.equal(po.freight, 0, '客户运费不写入采购运费');
  assert.equal(po.totalAmount, 1280);
  assert.equal(state.sales[0].freightCost, 0, '没填供应商实际运费时成本为 0');
  assert.equal(state.sales[0].totalCost, 1280);
  assert.equal(state.sales[0].actualCost, 1280);
  assert.equal(state.sales[0].profit, 800, '客户运费是收入，不抵供应商成本');
});

test('包邮：客户运费 0，实际运费仍进采购成本', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 0,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const po = state.purchases[0];
  assert.equal(po.freight, 80);
  assert.equal(po.totalAmount, 1360);
  assert.equal(state.sales[0].totalAmount, 1980);
  assert.equal(state.sales[0].profit, 620, '商品毛利 700 − 实际运费 80');
});

test('手工采购关联销售单时默认带入实付运费', () => {
  let state = base();
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 50,
    freightCost: 40,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: state.sales[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const po = state.purchases[0];
  assert.equal(po.freight, 40);
  assert.equal(po.totalAmount, 1320);
  assert.equal(po.freightAuto, true);
  assert.equal(po.autoGenerated, false);
});

test('改销售报价不回写采购运费；改采购运费后回写标记关闭', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const saleId = state.sales[0].id;
  const poId = state.purchases[0].id;
  state = updateSaleFreight(state, saleId, { freight: 120 }, actor).state;
  assert.equal(state.purchases[0].freight, 80, '改销售报价不应改采购成本');
  assert.equal(state.sales[0].totalAmount, 2100);
  assert.equal(state.sales[0].profit, 740, '商品毛利 700 + 加价 40');
  state = updateSaleFreight(state, saleId, { freightCost: 95 }, actor).state;
  assert.equal(state.purchases[0].freight, 95, '改实际采购运费应同步自动采购单');
  assert.equal(state.purchases[0].totalAmount, 1375);
  assert.equal(state.sales[0].profit, 725);
  state = updatePurchaseFreight(state, poId, { freight: 90 }, actor).state;
  assert.equal(state.purchases[0].freight, 90);
  assert.equal(state.purchases[0].freightAuto, false);
  assert.equal(state.purchases[0].totalAmount, 1370);
  assert.equal(state.sales[0].actualCost, 1370);
  assert.equal(state.sales[0].profit, 730);
});

test('改销售实际运费不能把自动采购金额降到已付款以下', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const saleId = state.sales[0].id;
  const poId = state.purchases[0].id;
  state = addPurchasePayment(state, poId, { amount: 1300, date: '2026-11-18', method: '微信' }, actor).state;
  assert.equal(state.purchases[0].totalAmount, 1360);
  assert.equal(state.purchases[0].paid, 1300);

  const reduced = updateSaleFreight(state, saleId, { freightCost: 10 }, actor);
  assert.equal(reduced.ok, false);
  assert.match(reduced.error, /已付款/);
  assert.equal(state.sales[0].freightCost, 80, '失败后不应改销售单');
  assert.equal(state.purchases[0].totalAmount, 1360, '失败后不应改采购单');

  const edited = updateSale(state, saleId, { freightCost: 10 }, actor);
  assert.equal(edited.ok, false);
  assert.match(edited.error, /已付款/);

  const zero = updateSaleFreight(state, saleId, { freightCost: 0 }, actor);
  assert.equal(zero.ok, false);
  assert.match(zero.error, /已付款/);

  // 降运费但改后采购金额仍不低于已付款：允许
  const allowed = updateSaleFreight(state, saleId, { freightCost: 30 }, actor);
  assert.equal(allowed.ok, true, allowed.error);
  assert.equal(allowed.state.purchases[0].totalAmount, 1310);
  assert.equal(allowed.state.sales[0].freightCost, 30);

  // 只改客户报价、不改实际运费：不受已付款限制
  const quoteOnly = updateSaleFreight(allowed.state, saleId, { freight: 120 }, actor);
  assert.equal(quoteOnly.ok, true, quoteOnly.error);
  assert.equal(quoteOnly.state.purchases[0].totalAmount, 1310);
});

test('自动采购改实际运费回写销售单成本', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = updatePurchaseFreight(state, poId, { freight: 90 }, actor).state;
  const sale = state.sales[0];
  assert.equal(state.purchases[0].freight, 90);
  assert.equal(state.purchases[0].totalAmount, 1370);
  assert.equal(sale.freightCost, 90, '采购运费应回写销售单实付运费');
  assert.equal(sale.totalCost, 1370, '销售成本 = 商品实际成本 1280 + 实际运费 90');
  assert.equal(sale.actualCost, 1370);
  assert.equal(sale.profit, 710);
});

test('自动采购改实际单价回写销售单成本', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = updatePurchase(state, poId, {
    lines: [{ productId: state.products[0].id, cost: 130, qty: 10 }],
  }, actor).state;
  const sale = state.sales[0];
  assert.equal(state.purchases[0].goodsAmount, 1300);
  assert.equal(state.purchases[0].totalAmount, 1380);
  assert.equal(sale.lines[0].unitCost, 130, '采购单价应回写销售单成本价');
  assert.equal(sale.totalCost, 1380);
  assert.equal(sale.actualCost, 1380);
  assert.equal(sale.profit, 700);
});

test('手工采购不回写销售单成本', () => {
  let state = base();
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 0,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: state.sales[0].id,
    date: '2026-11-18',
    freight: 50,
    lines: [{ productId: state.products[0].id, cost: 130, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = updatePurchaseFreight(state, poId, { freight: 60 }, actor).state;
  const sale = state.sales[0];
  assert.equal(sale.freightCost, 0, '手工采购不回写销售单实付运费');
  assert.equal(sale.lines[0].unitCost, 128, '手工采购不回写销售单成本价');
  assert.equal(state.purchases[0].totalAmount, 1360);
  assert.equal(sale.actualCost, 1360, '销售成本仍以关联采购总额为准');
  assert.equal(sale.profit, 620);
});

test('采购已付款超过改后总额时拒绝', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = addPurchasePayment(state, poId, { amount: 1300, date: '2026-11-18', method: '微信' }, actor).state;
  const result = updatePurchaseFreight(state, poId, { freight: 0 }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /已付款/);
});

test('编辑销售单保留已退数量和实际采购成本', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const saleId = state.sales[0].id;
  const lineId = state.sales[0].lines[0].id;
  const poId = state.purchases[0].id;
  state = updatePurchase(state, poId, { lines: [{ productId: state.products[0].id, cost: 130, qty: 10 }] }, actor).state;
  state = partialReturn(state, { id: saleId, items: [{ lineId, qty: 2 }], freight: 0 }, actor).state;
  const beforeId = state.sales[0].lines[0].id;
  state = updateSale(state, saleId, {
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
    note: '只改备注',
  }, actor).state;
  const sale = state.sales[0];
  assert.equal(sale.lines[0].returnedQty, 2, '编辑销售单不能重置已退数量');
  assert.equal(sale.lines[0].id, beforeId, '编辑销售单应保留原行 id');
  assert.equal(sale.lines[0].unitCost, 130, '编辑销售单应保留采购回写的实际成本');
  assert.equal(sale.returns.length, 1);
  const bad = updateSale(state, saleId, { lines: [{ productId: state.products[0].id, price: 198, qty: 1 }] }, actor);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /已退/);
});

test('编辑销售单不能删除有退货记录的商品', () => {
  let state = base();
  state.settings.autoPurchase = false;
  const p2 = addProduct(state, { code: 'P2', name: '单品', costPrice: 50, salePrice: 80, unit: '个' }, actor);
  assert.equal(p2.ok, true, p2.error);
  state = p2.state;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 0,
    lines: [
      { productId: state.products[0].id, price: 198, qty: 2 },
      { productId: state.products[1].id, price: 80, qty: 1 },
    ],
  }, actor).state;
  const saleId = state.sales[0].id;
  const line1 = state.sales[0].lines.find((l) => l.productId === state.products[0].id);
  state = partialReturn(state, { id: saleId, items: [{ lineId: line1.id, qty: 1 }], freight: 0 }, actor).state;
  const result = updateSale(state, saleId, {
    lines: [{ productId: state.products[1].id, price: 80, qty: 1 }],
  }, actor);
  assert.equal(result.ok, false);
  assert.match(result.error, /退货记录/);
});

test('取消自动采购单回退销售单实际成本', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = updatePurchase(state, poId, { lines: [{ productId: state.products[0].id, cost: 130, qty: 10 }] }, actor).state;
  state = changePurchaseStatus(state, poId, 'cancelled', actor).state;
  const sale = state.sales[0];
  assert.equal(sale.freightCost, 0, '取消采购后应清空回写的销售运费');
  assert.equal(sale.lines[0].unitCost, 128, '取消采购后成本价回到商品库');
  assert.equal(sale.actualCost, 1280);
});

test('旧自动采购运费为0时用销售实付运费兜底，且编辑采购不抹掉', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 0,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  // 模拟 v2.54 旧数据：采购运费 0、销售单自己填了实付 60
  state.purchases[0].freight = 0;
  state.purchases[0].freightAuto = false;
  state.sales[0].freightCost = 60;
  const result = updatePurchase(state, poId, { lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }] }, actor);
  assert.equal(result.ok, true, result.error);
  const sale = result.state.sales[0];
  assert.equal(sale.freightCost, 60, '旧数据编辑采购不应抹掉销售实付运费');
  assert.equal(sale.actualFreightCost, 60);
  assert.equal(sale.actualCost, 1340);
  assert.equal(sale.profit, 740);
});

test('手工采购实际价不同时商品毛利与运费差额能勾稽', () => {
  let state = base();
  state.settings.autoPurchase = false;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 0,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    salesId: state.sales[0].id,
    date: '2026-11-18',
    freight: 60,
    lines: [{ productId: state.products[0].id, cost: 130, qty: 10 }],
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.actualCost, 1360);
  assert.equal(stats.grossProfit, 680);
  assert.equal(stats.freightCost, 60);
  assert.equal(stats.freightNet, -60);
  assert.equal(stats.profit, 620);
  assert.equal(stats.grossProfit + stats.freightNet, stats.profit);
});

test('未关联采购单不计入毛利，报表单独返回提示数据', () => {
  let state = base();
  state.settings.autoPurchase = false;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 0,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    date: '2026-11-18',
    freight: 100,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  assert.equal(stats.unlinkedPurchaseCount, 1);
  assert.equal(stats.unlinkedPurchaseAmount, 1380);
  assert.equal(stats.unlinkedPurchaseFreight, 100);
  assert.equal(stats.profit, 700);
});

test('实际运费改成0会同步采购运费（未付款时）', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const saleId = state.sales[0].id;
  const result = updateSaleFreight(state, saleId, { freightCost: 0 }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.purchases[0].freight, 0);
  assert.equal(result.state.purchases[0].totalAmount, 1280);
  assert.equal(result.state.sales[0].freightCost, 0);
  assert.equal(result.state.sales[0].actualCost, 1280);
  assert.equal(result.state.sales[0].profit, 800);
});

test('采购单实际运费改成0也会同步销售实付', () => {
  let state = base();
  state.settings.autoPurchase = true;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    freight: 100,
    freightCost: 80,
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor).state;
  const poId = state.purchases[0].id;
  state = updatePurchaseFreight(state, poId, { freight: 0 }, actor).state;
  assert.equal(state.sales[0].freightCost, 0);
  assert.equal(state.purchases[0].totalAmount, 1280);
  assert.equal(state.sales[0].actualCost, 1280);
  assert.equal(state.sales[0].profit, 800);
});

test('供应商总账：采购、已付、未付、取消单', () => {
  let state = base();
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    date: '2026-11-18',
    freight: 20,
    lines: [{ productId: state.products[0].id, cost: 128, qty: 10 }],
  }, actor).state;
  const po1 = state.purchases[0];
  state = addPurchasePayment(state, po1.id, { amount: 500, date: '2026-11-18', method: '微信' }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id,
    date: '2026-11-18',
    freight: 0,
    lines: [{ productId: state.products[0].id, cost: 100, qty: 1 }],
  }, actor).state;
  const po2 = state.purchases[1];
  state = changePurchaseStatus(state, po2.id, 'cancelled', actor).state;
  const ledger = supplierLedger(state, state.suppliers[0].id);
  assert.equal(ledger.purchaseCount, 1);
  assert.equal(ledger.purchaseAmount, 1300);
  assert.equal(ledger.paid, 500);
  assert.equal(ledger.unpaid, 800);
  assert.equal(ledger.cancelledCount, 1);
  const row = supplierBalances(state).find((s) => s.id === state.suppliers[0].id);
  assert.equal(row.purchaseAmount, 1300);
  assert.equal(row.unpaid, 800);
});

test('批量转换采购状态（跨状态，整批失败不生效）', () => {
  let state = base();
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id, date: '2026-11-18',
    lines: [{ productId: state.products[0].id, cost: 128, qty: 1 }],
  }, actor).state;
  state = createPurchase(state, {
    supplierId: state.suppliers[0].id, date: '2026-11-18',
    lines: [{ productId: state.products[0].id, cost: 128, qty: 2 }],
  }, actor).state;
  const ids = state.purchases.map((p) => p.id);
  let result = batchChangePurchaseStatus(state, ids, 'shipped', actor);
  assert.equal(result.ok, true, result.error);
  assert.ok(result.state.purchases.every((p) => p.status === 'shipped'));
  result = batchChangePurchaseStatus(result.state, ids, 'received', actor);
  assert.equal(result.ok, true, result.error);
  assert.ok(result.state.purchases.every((p) => p.status === 'received' && p.receivedAt));
  const bad = batchChangePurchaseStatus(result.state, [...ids, 'missing-po'], 'ordered', actor);
  assert.equal(bad.ok, false);
  assert.ok(result.state.purchases.every((p) => p.status === 'received'), '失败后原状态不变');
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

test('v4 报价单按供应商拆分、强制锁价、订单组和采购汇总', () => {
  let state = createEmptyState();
  state = addSupplier(state, { name: '供应商甲' }, actor).state;
  state = addSupplier(state, { name: '供应商乙' }, actor).state;
  state = addProduct(state, { name: '礼盒甲', supplierId: state.suppliers[0].id, costPrice: 100, salePrice: 200 }, actor).state;
  state = addProduct(state, { name: '礼盒乙', supplierId: state.suppliers[1].id, costPrice: 50, salePrice: 120 }, actor).state;
  state = addCustomer(state, { name: '客户甲' }, actor).state;
  const quote = createQuote(state, {
    customerId: state.customers[0].id,
    validUntil: '2099-12-31',
    freight: 30,
    items: [
      { productId: state.products[0].id, qty: 2, unitPrice: 200, costPrice: 100 },
      { productId: state.products[1].id, qty: 3, unitPrice: 120, costPrice: 50 },
    ],
  }, actor);
  assert.equal(quote.ok, true, quote.error);
  state = quote.state;
  const confirmed = confirmQuote(state, state.quotes[0].id, actor);
  assert.equal(confirmed.ok, true, confirmed.error);
  state = confirmed.state;
  const converted = convertQuote(state, state.quotes[0].id, { splitBySupplier: true }, actor);
  assert.equal(converted.ok, true, converted.error);
  state = converted.state;
  assert.equal(state.sales.length, 2);
  assert.equal(new Set(state.sales.map((s) => s.orderGroupNo)).size, 1);
  assert.ok(state.sales[0].orderGroupNo.startsWith('DD'));
  assert.equal(state.sales[0].supplierId, state.suppliers[0].id);
  assert.equal(state.sales[1].supplierId, state.suppliers[1].id);
  assert.equal(state.priceLocks.length, 2);
  assert.equal(state.purchaseViews.length, 2);
  assert.equal(state.quotes[0].status, 'converted');
  assert.equal(state.quotes[0].convertedSaleIds.length, 2);
  for (const sale of state.sales) {
    for (const line of sale.lines) {
      assert.equal(line.remainingQty, line.qty);
      assert.equal(line.closedRemainingQty, 0);
      assert.ok(line.priceLockId);
    }
  }
  const groups = orderGroupSummaries(state);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].salesCount, 2);
  assert.equal(groups[0].totalAmount, state.sales.reduce((sum, s) => sum + s.totalAmount, 0));
  assert.equal(purchaseViewList(state).length, 2);
});

test('v4 缺锁价成本/供应商时不能转订单；只读状态脱敏成本', () => {
  let state = createEmptyState();
  state = addSupplier(state, { name: '供应商甲' }, actor).state;
  state = addProduct(state, { name: '无成本礼盒', supplierId: state.suppliers[0].id, costPrice: 0, salePrice: 200 }, actor).state;
  state = addCustomer(state, { name: '客户甲' }, actor).state;
  const quote = createQuote(state, {
    customerId: state.customers[0].id,
    validUntil: '2099-12-31',
    items: [{ productId: state.products[0].id, qty: 1, unitPrice: 200, costPrice: 0 }],
  }, actor);
  assert.equal(quote.ok, true, quote.error);
  state = confirmQuote(quote.state, quote.state.quotes[0].id, actor).state;
  const converted = convertQuote(state, state.quotes[0].id, { splitBySupplier: true }, actor);
  assert.equal(converted.ok, false);
  assert.match(converted.error, /锁价成本/);

  const readonly = { id: 'u_ro', name: '只读', role: 'readonly' };
  const publicView = publicState(state, readonly);
  assert.equal(publicView.products[0].costPrice, undefined);
  assert.equal(publicView.sales.length, 0);
  assert.equal(publicView.priceLocks.length, 0);
});

test('v3 数据升级 v4：补锁价、剩余数量、采购汇总视图、member→sales', () => {
  let state = createEmptyState();
  state = addSupplier(state, { name: '老供应商' }, actor).state;
  state = addProduct(state, { name: '老礼盒', supplierId: state.suppliers[0].id, costPrice: 88, salePrice: 150 }, actor).state;
  state = addCustomer(state, { name: '老客户' }, actor).state;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-01',
    lines: [{ productId: state.products[0].id, price: 150, qty: 2 }],
  }, { id: 'u_m', name: '老成员', role: 'member' }).state;
  const raw = JSON.parse(JSON.stringify(state));
  raw.version = 3;
  raw.users = [{ id: 'u_m', username: 'oldmember', name: '老成员', role: 'member', active: true, passwordHash: 'x', passwordSalt: 'y' }];
  raw.quotes = undefined;
  raw.priceLocks = undefined;
  raw.purchaseViews = undefined;
  raw.changeEvents = undefined;
  for (const sale of raw.sales) {
    delete sale.orderGroupNo;
    delete sale.quoteId;
    delete sale.supplierId;
    for (const line of sale.lines) {
      delete line.supplierId;
      delete line.remainingQty;
      delete line.closedRemainingQty;
      delete line.priceLockId;
      delete line.estFreight;
    }
  }
  const migrated = normalizeState(raw);
  assert.equal(migrated.version, 4);
  assert.equal(migrated.users[0].role, 'sales');
  assert.equal(migrated.sales[0].lines[0].remainingQty, 2);
  assert.equal(migrated.sales[0].lines[0].supplierId, migrated.suppliers[0].id);
  assert.equal(migrated.priceLocks.length, 1);
  assert.equal(migrated.priceLocks[0].lockCostPrice, 88);
  assert.equal(migrated.purchaseViews.length, 1);
});

test('Phase 2 包裹：地址导入数量闭合、物流/签收、作废回补、关闭剩余、地址组', () => {
  let state = base();
  const created = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-24',
    lines: [{ productId: state.products[0].id, price: 198, qty: 10 }],
  }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  const s = state.sales[0];
  const line = s.lines[0];
  const rows = [
    { lineId: line.id, qty: 4, receiver: '张三', phone: '+86 138-0000-1111', region: '浙江省杭州市', address: '滨江区测试路 1 号' },
    { lineId: line.id, qty: 3, receiver: '张三', phone: '13800001111', region: '浙江省杭州市', address: '滨江区测试路 1 号' },
  ];
  const imported = createPackagesFromAddresses(state, { salesOrderId: s.id, rows }, actor);
  assert.equal(imported.ok, true, imported.error);
  state = imported.state;
  assert.equal(state.packages.length, 2);
  assert.equal(state.sales[0].lines[0].remainingQty, 3);
  assert.equal(state.packages[0].phone, '13800001111');
  assert.equal(packageAddressGroups(state).length, 1);
  const over = createPackagesFromAddresses(state, {
    salesOrderId: s.id,
    rows: [{ lineId: line.id, qty: 4, receiver: '李四', phone: '13900002222', region: '浙江省', address: '测试路 2 号' }],
  }, actor);
  assert.equal(over.ok, false);
  assert.match(over.error, /超过剩余/);

  const logistics = batchUpdatePackageLogistics(state, [{
    rowNumber: 1, packageNo: state.packages[0].no, phone: '13800001111', receiver: '张三', expressCompany: '顺丰', expressNo: 'SF123',
  }], actor);
  assert.equal(logistics.ok, true, logistics.error);
  state = logistics.state;
  assert.equal(state.packages[0].status, 'shipped');
  const signed = changePackageStatus(state, state.packages[0].id, 'signed', {}, actor);
  assert.equal(signed.ok, true, signed.error);
  state = signed.state;
  assert.equal(state.packages[0].status, 'signed');

  const extra = createPackagesFromAddresses(state, {
    salesOrderId: s.id,
    rows: [{ lineId: line.id, qty: 1, receiver: '王五', phone: '13700003333', region: '浙江省', address: '测试路 3 号' }],
  }, actor);
  assert.equal(extra.ok, true, extra.error);
  state = extra.state;
  assert.equal(state.sales[0].lines[0].remainingQty, 2);
  const voided = changePackageStatus(state, state.packages[2].id, 'void', { reason: '测试作废' }, actor);
  assert.equal(voided.ok, true, voided.error);
  state = voided.state;
  assert.equal(state.sales[0].lines[0].remainingQty, 3);

  const closed = closeSaleRemaining(state, s.id, line.id, 3, '客户不要了', 'refund', actor);
  assert.equal(closed.ok, true, closed.error);
  state = closed.state;
  assert.equal(state.sales[0].lines[0].remainingQty, 0);
  assert.equal(state.closeRemaining.length, 1);

  const readonlyView = publicState(state, { id: 'ro', name: '只读', role: 'readonly' });
  assert.ok(readonlyView.packages[0].phone.includes('****'));
});

test('Phase 3 授信/垫资触碰、采购付款、实价补录、供应商/客户对账', () => {
  let state = base();
  state.customers[0].creditLimit = 100;
  state.customers[0].creditDays = 30;
  state.settings.advanceLimit = 50;
  const blocked = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-24',
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'CREDIT_BLOCK');
  const created = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-24',
    creditOverride: true,
    creditReason: '测试管理员授权',
    lines: [{ productId: state.products[0].id, price: 198, qty: 1 }],
  }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  assert.match(state.sales[0].creditWarning, /账期超额/);
  assert.match(state.sales[0].advanceWarning, /垫资超限/);
  assert.equal(state.purchaseViews.length, 1);
  const view = state.purchaseViews[0];
  const pay = addPurchaseViewPayment(state, view.id, { amount: 100, date: '2026-11-24', method: '微信' }, actor);
  assert.equal(pay.ok, true, pay.error);
  state = pay.state;
  assert.equal(state.purchaseViews[0].paid, 100);
  const lock = state.priceLocks.find((l) => l.salesOrderId === state.sales[0].id);
  const actual = updatePriceLockActual(state, lock.id, { actualCostPrice: 150, note: '供应商实价' }, actor);
  assert.equal(actual.ok, true, actual.error);
  state = actual.state;
  assert.equal(state.sales[0].lines[0].unitCost, 150);
  const sr = supplierReconciliation(state, state.suppliers[0].id, '2026-11-01', '2026-11-30');
  assert.equal(sr.views.length, 1);
  assert.equal(sr.totalPaid, 100);
  const cr = customerReconciliation(state, state.customers[0].id, '2026-11-01', '2026-11-30');
  assert.equal(cr.sales.length, 1);
  assert.equal(cr.totalAmount, 198);
});

















test('v2.69 整单退货可以撤销（回到发货前、余额恢复、只有管理员）', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-10', freight: 30, received: 1000, lines: [{ productId: state.products[0].id, price: 198, qty: 10 }] }, actor).state;
  const saleId = state.sales[0].id;
  state = changeSaleStatus(state, saleId, 'processing', actor).state;
  state = changeSaleStatus(state, saleId, 'shipped', actor, {}).state;
  state = changeSaleStatus(state, saleId, 'returned', actor, {}).state;
  assert.equal(state.sales[0].status, 'returned');
  assert.equal(state.returnOrders.length, 1, '整单退货应生成退货单');
  const balanceReturned = customerBalance(state, cust);

  const member = { id: 'u_sales', name: '业务员', username: 'sales1', role: 'sales' };
  const denied = undoSaleReturn(state, saleId, member);
  assert.equal(denied.ok, false, '业务员不能撤销整单退货');

  const result = undoSaleReturn(state, saleId, actor);
  assert.equal(result.ok, true, result.error);
  const sale = result.state.sales.find((s) => s.id === saleId);
  assert.equal(sale.status, 'shipped', '撤销后回到已发货');
  assert.equal(result.state.returnOrders.filter((r) => r.originalSaleId === saleId).length, 0, '退货单应冲回');
  assert.notEqual(customerBalance(result.state, cust), balanceReturned, '客户余额应随之恢复');
  assert.ok((result.state.audit || []).some((a) => a.action === 'sale.undoReturn'), '应写审计');

  const again = undoSaleReturn(result.state, saleId, actor);
  assert.equal(again.ok, false, '已不是「已退货」状态，不能再撤销');
});

test('v2.71 H5 分享令牌：生成、按单替换、撤销、权限', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-12', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;

  const first = issueH5Token(state, saleId, 7, actor);
  assert.equal(first.ok, true, first.error);
  assert.ok(first.share.token.startsWith('h5'));
  assert.equal(first.share.days, 7);
  assert.equal(first.state.h5Tokens.length, 1);
  assert.ok(Date.parse(first.share.expiresAt) > Date.now());

  const second = issueH5Token(first.state, saleId, 3, actor);
  assert.equal(second.ok, true, second.error);
  const alive = second.state.h5Tokens.filter((t) => t.saleId === saleId && !t.revokedAt);
  assert.equal(alive.length, 1, '同一张单只保留一条有效链接');
  assert.equal(second.state.h5Tokens.length, 1, '旧的有效链接被替换掉');

  const revoked = revokeH5Token(second.state, saleId, actor);
  assert.equal(revoked.ok, true, revoked.error);
  assert.equal(revoked.revoked, 1);
  assert.equal(revoked.state.h5Tokens.filter((t) => t.saleId === saleId && !t.revokedAt).length, 0);

  const member = { id: 'u_sales', name: '业务员', username: 'sales1', role: 'sales' };
  assert.equal(issueH5Token(state, saleId, 7, member).ok, true, '业务员也可以给客户发查单链接');
  const readonly = { id: 'u_ro', name: '只读', username: 'ro1', role: 'readonly' };
  assert.equal(issueH5Token(state, saleId, 7, readonly).ok, false, '只读账号不能生成分享链接');
  assert.equal(revokeH5Token(state, saleId, readonly).ok, false, '只读账号不能撤销分享链接');
});


test('v2.73 T04：客户没有默认地址时，一键发货可以就地补地址并写回客户档案', () => {
  let state = base();
  const cust = state.customers[0].id;
  state = createSale(state, { customerId: cust, date: '2026-11-13', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor).state;
  const saleId = state.sales[0].id;
  state.sales[0].address = '';
  state.customers[0].address = '';

  const blocked = shipSaleOrder(state, saleId, { expressCompany: '顺丰', expressNo: 'SF1234567890' }, actor);
  assert.equal(blocked.ok, false, '没有地址时应拒绝');

  const shipped = shipSaleOrder(state, saleId, {
    expressCompany: '顺丰', expressNo: 'SF1234567890',
    receiver: '张三', phone: '13800001111', address: '杭州市西湖区文一路 1 号',
  }, actor);
  assert.equal(shipped.ok, true, shipped.error);
  assert.equal(shipped.state.sales.find((s) => s.id === saleId).address, '杭州市西湖区文一路 1 号');
  assert.equal(shipped.state.customers[0].address, '杭州市西湖区文一路 1 号', '地址应写回客户档案');
});

test('v2.73 T11/T12：授信授权留痕 + 采购改价留痕', () => {
  let state = base();
  const cust = state.customers[0].id;
  state.customers[0].creditLimit = 100;

  const blocked = createSale(state, { customerId: cust, date: '2026-11-14', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor);
  assert.equal(blocked.ok, false, '超过授信应被拦截');

  const override = createSale(state, {
    customerId: cust, date: '2026-11-14', creditOverride: true, creditReason: '老客户临时放行',
    lines: [{ productId: state.products[0].id, price: 198, qty: 2 }],
  }, actor);
  assert.equal(override.ok, true, override.error);
  const record = override.state.sales[0].creditOverride;
  assert.ok(record, '应记录授权');
  assert.equal(record.reason, '老客户临时放行');
  assert.match(record.blocked, /账期超额/);

  const created = createPurchase(override.state, {
    supplierId: override.state.suppliers[0].id, date: '2026-11-14',
    lines: [{ productId: override.state.products[0].id, qty: 2, cost: 100 }],
  }, actor);
  assert.equal(created.ok, true, created.error);
  const po = created.state.purchases[0];
  const changed = po.lines.map((l) => ({ productId: l.productId, qty: l.qty, cost: l.cost + 5 }));
  const updated = updatePurchase(created.state, po.id, { lines: changed }, actor);
  assert.equal(updated.ok, true, updated.error);
  const history = updated.state.purchases.find((p) => p.id === po.id).priceHistory;
  assert.equal(history.length, 1, '改价应留一条记录');
  assert.equal(history[0].to - history[0].from, 5);
  assert.equal(history[0].byName, actor.name);
});

test('v2.75 T09：拆单生成同组新单，原单保留剩余行', () => {
  let state = base();
  const second = addProduct(state, {
    code: 'ITEM-001', name: '手工曲奇', unit: '罐',
    supplierId: state.suppliers[0].id, costPrice: 28, salePrice: 45,
  }, actor);
  assert.equal(second.ok, true, second.error);
  state = second.state;
  const cust = state.customers[0].id;
  state = createSale(state, {
    customerId: cust, date: '2026-11-15', freight: 10,
    lines: [
      { productId: state.products[0].id, price: 198, qty: 2 },
      { productId: state.products[1].id, price: 45, qty: 3 },
    ],
  }, actor).state;
  const saleId = state.sales[0].id;
  const firstLineId = state.sales[0].lines[0].id;

  const result = splitSale(state, saleId, { lineIds: [firstLineId] }, actor);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.sales.length, 2);
  const original = result.state.sales.find((s) => s.id === saleId);
  const created = result.state.sales.find((s) => s.id === result.split.newSaleId);
  assert.equal(original.lines.length, 1, '原单剩一行');
  assert.equal(created.lines.length, 1, '新单一行');
  assert.equal(created.orderGroupNo, original.orderGroupNo, '两张单同组');
  assert.ok(String(created.orderGroupNo).startsWith('DD'), '自动生成订单组号');
  assert.equal(created.status, 'pending');
  assert.equal(created.totalAmount, 396, '新单金额 = 198 × 2，不带原单运费');
  assert.equal(created.splitFromNo, original.no);

  const allLines = result.state.sales.find((s) => s.id === saleId).lines.map((l) => l.id);
  const denied = splitSale(result.state, saleId, { lineIds: allLines }, actor);
  assert.equal(denied.ok, false, '不能把整张单都拆走');

  const shipped = changeSaleStatus(result.state, saleId, 'processing', actor).state;
  const processed = splitSale(shipped, saleId, { lineIds: allLines }, actor);
  assert.equal(processed.ok, false, '进行中只有一行时也不能拆');
});
test('v2.79 T31：季度封账后该季单据只读，历史仍可查，可撤销封账', () => {
  let state = base();
  const cust = state.customers[0].id;
  const created = createSeason(state, { name: '2027 春节', startDate: '2027-01-01', endDate: '2027-02-28' }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  assert.equal(state.settings.seasons.length, 1);
  assert.equal(state.settings.activeSeasonId, state.settings.seasons[0].id);

  // 区间内开一张单
  const saleRes = createSale(state, { customerId: cust, date: '2027-01-10', lines: [{ productId: state.products[0].id, price: 198, qty: 2 }] }, actor);
  assert.equal(saleRes.ok, true, saleRes.error);
  state = saleRes.state;
  const saleId = state.sales[0].id;

  // 封账
  const closed = closeSeason(state, state.settings.seasons[0].id, actor);
  assert.equal(closed.ok, true, closed.error);
  state = closed.state;

  // v2.79.1：封账是「软封账」——改单/删单仍然允许，但会写一条审计（season.locked-edit）
  const upd = updateSale(state, saleId, { lines: [{ productId: state.products[0].id, price: 188, qty: 2 }] }, actor);
  assert.equal(upd.ok, true, '封账后仍然可以改单：' + upd.error);
  assert.ok((upd.state.audit || []).some((a) => a.action === 'season.locked-edit'), '改已封账季度的单要写审计');

  // 收款/发货这类不改单据内容的操作不受影响
  const pay = addSalePayment(state, saleId, { amount: 100, date: '2027-01-11', method: '微信' }, actor);
  assert.equal(pay.ok, true, '封账后仍可记收款：' + pay.error);

  // 非管理员不能封账
  const member = { id: 'u_sales', name: '业务员', username: 'sales1', role: 'sales' };
  assert.equal(closeSeason(state, state.settings.seasons[0].id, member).ok, false);

  // 撤销封账后可编辑
  const reopened = reopenSeason(state, state.settings.seasons[0].id, actor);
  assert.equal(reopened.ok, true, reopened.error);
  const upd2 = updateSale(reopened.state, saleId, { lines: [{ productId: reopened.state.products[0].id, price: 188, qty: 2 }] }, actor);
  assert.equal(upd2.ok, true, '撤销封账后可以改单：' + upd2.error);

  // 日期区间重叠会被拒绝
  const dup = createSeason(reopened.state, { name: '重复', startDate: '2027-02-01', endDate: '2027-03-01' }, actor);
  assert.equal(dup.ok, false);
  assert.match(dup.error, /重叠/);
});