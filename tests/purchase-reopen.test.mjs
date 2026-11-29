import test from 'node:test';
import assert from 'node:assert/strict';
import { reopenPurchase } from '../shared/domain.mjs';

function makeState(status, extra = {}) {
  return {
    revision: 1,
    purchases: [Object.assign({ id: 'po1', no: 'CG1', status, totalAmount: 100, paid: 0, lines: [] }, extra)],
  };
}

const actor = { id: 'u1', name: '刘峰' };

test('已到货 → 供应商已发', () => {
  const r = reopenPurchase(makeState('received', { receivedAt: '2026-11-27T00:00:00.000Z' }), 'po1', actor, '点到货点错了');
  assert.equal(r.ok, true);
  const po = r.state.purchases[0];
  assert.equal(po.status, 'ordered');
  assert.equal(po.receivedAt, '');
  assert.equal(po.reopenLog.length, 1);
  assert.equal(po.reopenLog[0].from, 'received');
  assert.equal(po.reopenLog[0].to, 'ordered');
  assert.equal(po.reopenLog[0].by, '刘峰');
});

test('供应商已发 → 待下单', () => {
  const r = reopenPurchase(makeState('ordered'), 'po1', actor);
  assert.equal(r.state.purchases[0].status, 'pending');
});

test('已取消 → 待下单，并清掉取消痕迹', () => {
  const r = reopenPurchase(makeState('cancelled', { cancelledAt: 'x', cancelReason: '取消错了' }), 'po1', actor);
  const po = r.state.purchases[0];
  assert.equal(po.status, 'pending');
  assert.equal(po.cancelledAt, '');
  assert.equal(po.cancelReason, '');
});

test('待下单不能再回退', () => {
  const r = reopenPurchase(makeState('pending'), 'po1', actor);
  assert.equal(r.ok, false);
});

test('两次回退会累积 reopenLog', () => {
  let r = reopenPurchase(makeState('received'), 'po1', actor, '第一次');
  r = reopenPurchase(r.state, 'po1', actor, '第二次');
  assert.equal(r.state.purchases[0].reopenLog.length, 2);
  assert.equal(r.state.purchases[0].status, 'pending');
});

test('采购单不存在时失败', () => {
  const r = reopenPurchase(makeState('ordered'), 'nope', actor);
  assert.equal(r.ok, false);
});
