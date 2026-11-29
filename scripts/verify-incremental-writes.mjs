/**
 * 增量写库一致性验证（v2.94）：
 * 对 createSale / addSalePayment / createReceipt / changeSaleStatus 的增量结果，
 * 再做一次全量 recalcAll，两者 JSON 必须完全一致；同时确认传入的 state 未被修改。
 *
 * 用法：node scripts/verify-incremental-writes.mjs
 */
import assert from 'node:assert/strict';
import {
  normalizeState, createSale, addSalePayment, createReceipt, changeSaleStatus, recalcAll, clone,
} from '../shared/domain.mjs';

const raw = {
  version: 4,
  revision: 1,
  settings: { autoPurchase: true },
  users: [{ id: 'u1', username: 'admin', name: '管理员', role: 'admin', active: true, passwordHash: 'x', passwordSalt: 'y' }],
  suppliers: [
    { id: 's1', code: 'S1', name: '供应商1', active: true },
    { id: 's2', code: 'S2', name: '供应商2', active: true },
  ],
  customers: [{ id: 'c1', code: 'C1', name: '客户1', active: true, type: '终端客户', settleType: '现结' }],
  products: [
    { id: 'p1', code: 'P1', name: '商品1', unit: '盒', costPrice: 100, salePrice: 200, supplierId: 's1', active: true },
    { id: 'p2', code: 'P2', name: '商品2', unit: '盒', costPrice: 50, salePrice: 120, supplierId: 's2', active: true },
  ],
};
const actor = { id: 'u1', name: '管理员', role: 'admin' };
function sameAsFullRecalc(state, label) {
  const ref = recalcAll(clone(state));
  assert.equal(JSON.stringify(state), JSON.stringify(ref), `${label}：增量结果与全量 recalcAll 不一致`);
}

let state = normalizeState(raw);
const cases = [
  ['pending 单供应商', { customerId: 'c1', date: '2026-11-01', lines: [{ productId: 'p1', price: 200, qty: 2 }] }],
  ['多供应商+运费', { customerId: 'c1', date: '2026-11-02', lines: [{ productId: 'p1', price: 200, qty: 1 }, { productId: 'p2', price: 120, qty: 3 }], freight: 30, freightCost: 15 }],
  ['completed 带首款', { customerId: 'c1', date: '2026-11-03', status: 'completed', lines: [{ productId: 'p1', price: 210, qty: 1 }], received: 100, paymentMethod: '微信' }],
  ['shipped 带物流', { customerId: 'c1', date: '2026-11-04', status: 'shipped', lines: [{ productId: 'p2', price: 130, qty: 2 }], freight: 20, shippingCompany: '顺丰', trackingNo: 'SF1' }],
  ['skipAutoPurchase', { customerId: 'c1', date: '2026-11-05', skipAutoPurchase: true, lines: [{ productId: 'p1', price: 200, qty: 1 }] }],
];
for (const [name, input] of cases) {
  const before = JSON.stringify(state);
  const res = createSale(state, input, actor);
  assert.equal(res.ok, true, `${name} 创建失败：${res.error}`);
  assert.equal(JSON.stringify(state), before, `${name} 修改了传入的 state`);
  sameAsFullRecalc(res.state, name);
  state = res.state;
}

// 记收款
{
  const sale = state.sales.find((s) => s.status !== 'cancelled');
  const before = JSON.stringify(sale);
  const res = addSalePayment(state, sale.id, { amount: 100, date: '2026-11-10', method: '微信' }, actor);
  assert.equal(res.ok, true, `记收款失败：${res.error}`);
  assert.equal(JSON.stringify(state.sales.find((s) => s.id === sale.id)), before, '记收款修改了传入的 state');
  sameAsFullRecalc(res.state, '记收款');
  state = res.state;
}

// 新增收款单（核销 + 预收）
{
  const sales = state.sales.filter((s) => s.status !== 'cancelled').slice(0, 2);
  const res = createReceipt(state, {
    customerId: 'c1', amount: 150, date: '2026-11-11', method: '微信',
    allocations: sales.map((s) => ({ saleId: s.id, amount: 50 })),
  }, actor);
  assert.equal(res.ok, true, `新增收款单失败：${res.error}`);
  sameAsFullRecalc(res.state, '新增收款单');
  state = res.state;
}

// 普通状态流转（取消/退货仍走整库 clone，不在本验证范围）
{
  const target = state.sales[0];
  for (const status of ['processing', 'shipped', 'completed']) {
    const before = JSON.stringify(state.sales.find((s) => s.id === target.id));
    const res = changeSaleStatus(state, target.id, status, actor, { shippingCompany: '顺丰', trackingNo: 'SF9' });
    assert.equal(res.ok, true, `改状态 ${status} 失败：${res.error}`);
    assert.equal(JSON.stringify(state.sales.find((s) => s.id === target.id)), before, `改状态 ${status} 修改了传入的 state`);
    sameAsFullRecalc(res.state, `改状态 ${status}`);
    state = res.state;
  }
}

// 取消 / 整单退货 / 撤销退货（会动本客户收款核销与退货单）
function buildPaidSale() {
  let s = normalizeState(raw);
  s = createSale(s, { customerId: 'c1', date: '2026-11-01', lines: [{ productId: 'p1', price: 200, qty: 2 }] }, actor).state;
  const sale = s.sales[0];
  s = createReceipt(s, { customerId: 'c1', amount: 150, date: '2026-11-02', method: '微信', allocations: [{ saleId: sale.id, amount: 150 }] }, actor).state;
  return s;
}
for (const [label, status] of [['取消', 'cancelled'], ['整单退货', 'returned']]) {
  const base = buildPaidSale();
  const before = JSON.stringify(base);
  const res = changeSaleStatus(base, base.sales[0].id, status, actor, { reason: '测试' });
  assert.equal(res.ok, true, `${label}失败：${res.error}`);
  assert.equal(JSON.stringify(base), before, `${label}修改了传入的 state`);
  sameAsFullRecalc(res.state, label);
}
{
  let base = buildPaidSale();
  base = changeSaleStatus(base, base.sales[0].id, 'returned', actor, { reason: '测试' }).state;
  const before = JSON.stringify(base);
  const res = changeSaleStatus(base, base.sales[0].id, 'shipped', actor, { shippingCompany: '顺丰', trackingNo: 'SF1' });
  assert.equal(res.ok, true, `撤销退货失败：${res.error}`);
  assert.equal(JSON.stringify(base), before, '撤销退货修改了传入的 state');
  sameAsFullRecalc(res.state, '撤销退货');
}

console.log('增量写库一致性验证通过：createSale 5 例 / 记收款 / 收款单 / 3 次普通状态流转 / 取消 / 整单退货 / 撤销退货，均与全量 recalcAll 一致。');
