import test from 'node:test';
import assert from 'node:assert/strict';
import { linkedPurchaseCancelPlan } from '../shared/domain.mjs';

const state = {
  sales: [{ id: 's1', no: 'XS1', status: 'cancelled' }],
  purchases: [
    { id: 'po1', no: 'CG1', salesId: 's1', status: 'pending', supplierName: '绿城' },
    { id: 'po2', no: 'CG2', salesId: 's1', status: 'ordered', supplierName: '美荻斯' },
    { id: 'po3', no: 'CG3', salesId: 's1', status: 'received', supplierName: '绿城' },
    { id: 'po4', no: 'CG4', salesId: 's2', status: 'pending', supplierName: '别的单' },
    { id: 'po5', no: 'CG5', salesId: 's1', status: 'cancelled', supplierName: '绿城' },
  ],
};

test('销售单取消：只联动取消「待下单」的采购单', () => {
  const plan = linkedPurchaseCancelPlan(state, 's1');
  assert.equal(plan.length, 1);
  assert.equal(plan[0].id, 'po1');
});

test('已下单 / 已到货 的采购单不动（要走采购退货）', () => {
  const ids = linkedPurchaseCancelPlan(state, 's1').map((p) => p.id);
  assert.ok(!ids.includes('po2'), '供应商已发的不自动取消');
  assert.ok(!ids.includes('po3'), '已到货的不自动取消');
});

test('不误伤别的销售单的采购单', () => {
  const ids = linkedPurchaseCancelPlan(state, 's1').map((p) => p.id);
  assert.ok(!ids.includes('po4'));
});

test('销售单不存在时返回空', () => {
  assert.deepEqual(linkedPurchaseCancelPlan(state, 'nope'), []);
});
