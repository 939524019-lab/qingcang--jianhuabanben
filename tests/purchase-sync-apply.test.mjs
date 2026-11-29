import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPurchaseSaleSync } from '../shared/purchase-sync.mjs';

function makeState() {
  return {
    products: [],
    sales: [{
      id: 's1', no: 'XS1',
      lines: [
        { productId: 'p1', name: '新味运转', supplierId: 'supA', qty: 66, unitCost: 26.4 },
        { productId: 'p3', name: '肉肉壕礼', supplierId: 'supA', qty: 2, unitCost: 52 },
      ],
    }],
    purchases: [{
      id: 'poA', no: 'CG-A', salesId: 's1', supplierId: 'supA', supplierName: '绿城',
      status: 'pending', paid: 0, freight: 10, totalQty: 60, totalAmount: 1594,
      lines: [
        { productId: 'p1', name: '新味运转', qty: 60, cost: 26.4, amount: 1584 },
        { productId: 'p9', name: '典藏礼', qty: 2, cost: 26.2, amount: 52.4 },
      ],
    }],
  };
}

const actor = { id: 'u1', name: '刘峰' };

test('应用全部差异：数量、加行、删行都写进去', () => {
  const r = applyPurchaseSaleSync(makeState(), 's1', null, actor);
  assert.equal(r.ok, true);
  assert.equal(r.applied, 3);
  const po = r.state.purchases[0];
  const line = po.lines.find((l) => l.productId === 'p1');
  assert.equal(line.qty, 66);
  assert.equal(line.amount, 1742.4, '66×26.4');
  assert.ok(po.lines.some((l) => l.productId === 'p3'), '新加的行要在');
  assert.ok(!po.lines.some((l) => l.productId === 'p9'), '删掉的行要没了');
});

test('金额与数量重新汇总（含运费）', () => {
  const r = applyPurchaseSaleSync(makeState(), 's1', null, actor);
  const po = r.state.purchases[0];
  assert.equal(po.goodsAmount, 1742.4 + 104);
  assert.equal(po.totalQty, 68);
  assert.equal(po.totalAmount, 1846.4 + 10);
});

test('只应用勾选的差异', () => {
  const r = applyPurchaseSaleSync(makeState(), 's1', ['poA:qty:p1'], actor);
  assert.equal(r.applied, 1);
  const po = r.state.purchases[0];
  assert.equal(po.lines.find((l) => l.productId === 'p1').qty, 66);
  assert.ok(po.lines.some((l) => l.productId === 'p9'), '没勾的删行不该执行');
  assert.ok(!po.lines.some((l) => l.productId === 'p3'), '没勾的加行不该执行');
});

test('写 syncLog（谁、什么时候、哪张销售单）', () => {
  const r = applyPurchaseSaleSync(makeState(), 's1', null, actor);
  const po = r.state.purchases[0];
  assert.equal(po.syncLog.length, 1);
  assert.equal(po.syncLog[0].by, '刘峰');
  assert.equal(po.syncLog[0].saleNo, 'XS1');
  assert.equal(po.syncLog[0].applied, 3);
});

test('不改传入的 state', () => {
  const state = makeState();
  const before = JSON.stringify(state);
  applyPurchaseSaleSync(state, 's1', null, actor);
  assert.equal(JSON.stringify(state), before);
});

test('没有差异时 applied=0 且 ok=false', () => {
  const r = applyPurchaseSaleSync(makeState(), 'nope', null, actor);
  assert.equal(r.applied, 0);
  assert.equal(r.ok, false);
});
