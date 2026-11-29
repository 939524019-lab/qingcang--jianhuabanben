/**
 * 采购汇总/付款残留验证：
 * 1. 删采购单（最后一张关联采购）后，采购汇总和付款记录应一起消失；
 * 2. 删销售单后，同样清理；
 * 3. 旧数据载入时，原销售单已不存在的采购汇总/付款应被清掉。
 *
 * 用法：node scripts/verify-purchase-view-cleanup.mjs
 */
import assert from 'node:assert/strict';
import { normalizeState, createSale, addPurchaseViewPayment, deletePurchase, deleteSale } from '../shared/domain.mjs';

const raw = {
  version: 4,
  revision: 1,
  settings: { autoPurchase: true },
  users: [{ id: 'u1', username: 'admin', name: '管理员', role: 'admin', active: true, passwordHash: 'x', passwordSalt: 'y' }],
  suppliers: [{ id: 's1', code: 'S1', name: '供应商1', active: true }],
  customers: [{ id: 'c1', code: 'C1', name: '客户1', active: true, type: '终端客户', settleType: '现结' }],
  products: [{ id: 'p1', code: 'P1', name: '商品1', unit: '盒', costPrice: 100, salePrice: 200, supplierId: 's1', active: true }],
};
const actor = { id: 'u1', name: '管理员', role: 'admin' };

function makePaidSale() {
  let state = normalizeState(raw);
  const created = createSale(state, { customerId: 'c1', date: '2026-11-01', lines: [{ productId: 'p1', price: 200, qty: 2 }] }, actor);
  assert.equal(created.ok, true, created.error);
  state = created.state;
  const sale = state.sales.at(-1);
  const purchase = state.purchases.find((p) => p.salesId === sale.id);
  const view = state.purchaseViews.find((v) => v.salesOrderId === sale.id);
  assert.ok(purchase, '应自动生成采购单');
  assert.ok(view, '应自动生成采购汇总');
  const paid = addPurchaseViewPayment(state, view.id, { amount: 100, date: '2026-11-02', method: '微信' }, actor);
  assert.equal(paid.ok, true, paid.error);
  return { state: paid.state, saleId: sale.id, purchaseId: purchase.id };
}

for (const [label, action] of [
  ['删采购单', (state, ids) => deletePurchase(state, ids.purchaseId, actor)],
  ['删销售单', (state, ids) => deleteSale(state, ids.saleId, actor)],
]) {
  const { state, ...ids } = makePaidSale();
  assert.equal(state.purchaseViews.length, 1);
  assert.equal(state.purchasePayments.length, 1);
  const result = action(state, ids);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.state.purchaseViews.length, 0, `${label}后采购汇总应清空`);
  assert.equal(result.state.purchasePayments.length, 0, `${label}后付款记录应清空`);
  console.log(`${label}：采购汇总/付款已清理`);
}

const orphan = normalizeState({
  ...raw,
  sales: [],
  purchases: [],
  purchaseViews: [{ id: 'pv1', no: 'CG1', salesOrderId: 'so_gone', supplierId: 's1', totalCost: 100, freight: 0, lockIds: [], totalQty: 1 }],
  purchasePayments: [{ id: 'pp1', viewId: 'pv1', supplierId: 's1', amount: 50, date: '2026-11-01', method: '微信' }],
});
assert.equal(orphan.purchaseViews.length, 0, '孤儿采购汇总应清理');
assert.equal(orphan.purchasePayments.length, 0, '孤儿付款应清理');
console.log('旧数据载入：孤儿采购汇总/付款已清理');
console.log('\n采购汇总残留验证通过。');
