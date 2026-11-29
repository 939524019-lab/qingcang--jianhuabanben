import test from 'node:test';
import assert from 'node:assert/strict';
import { diffPurchaseAgainstSale } from '../shared/purchase-sync.mjs';

const state = {
  products: [],
  sales: [{
    id: 's1', no: 'XS1',
    lines: [
      { productId: 'p1', name: '新味运转', supplierId: 'supA', qty: 66, unitCost: 26.4 },
      { productId: 'p3', name: '肉肉壕礼', supplierId: 'supA', qty: 2, unitCost: 52 },
      { productId: 'p2', name: '味织新岁', supplierId: 'supB', qty: 4, unitCost: 19 },
    ],
  }],
  purchases: [
    {
      id: 'poA', no: 'CG-A', salesId: 's1', supplierId: 'supA', supplierName: '绿城', status: 'pending', paid: 0,
      lines: [
        { productId: 'p1', name: '新味运转', qty: 60, cost: 26.4 },
        { productId: 'p9', name: '典藏礼', qty: 2, cost: 26.2 },
      ],
    },
    {
      id: 'poB', no: 'CG-B', salesId: 's1', supplierId: 'supB', supplierName: '美荻斯', status: 'pending', paid: 0,
      lines: [{ productId: 'p2', name: '味织新岁', qty: 4, cost: 19 }],
    },
    {
      id: 'poC', no: 'CG-C', salesId: 's1', supplierId: 'supA', supplierName: '绿城', status: 'received', paid: 1200,
      lines: [{ productId: 'p1', name: '新味运转', qty: 10, cost: 26.4 }],
    },
  ],
};

test('能算出 改数量 / 加一行 / 删一行 三种差异', () => {
  const d = diffPurchaseAgainstSale(state, 's1');
  const g = d.groups.find((x) => x.purchaseId === 'poA');
  assert.ok(g, 'poA 应该在可改分组里');
  const types = g.items.map((i) => i.type).sort();
  assert.deepEqual(types, ['add', 'qty', 'remove']);

  const qty = g.items.find((i) => i.type === 'qty');
  assert.equal(qty.from, 60);
  assert.equal(qty.to, 66);
  assert.equal(qty.amountDelta, 158.4, '(66-60)×26.4');

  const add = g.items.find((i) => i.type === 'add');
  assert.equal(add.name, '肉肉壕礼');
  assert.equal(add.amountDelta, 104);

  const rem = g.items.find((i) => i.type === 'remove');
  assert.equal(rem.amountDelta, -52.4);
});

test('没有差异的采购单不产生条目', () => {
  const d = diffPurchaseAgainstSale(state, 's1');
  const g = d.groups.find((x) => x.purchaseId === 'poB');
  assert.ok(g);
  assert.equal(g.items.length, 0, '美荻斯那张应该无差异');
});

test('已到货 / 已付款的采购单进 manual，不进可改分组', () => {
  const d = diffPurchaseAgainstSale(state, 's1');
  assert.equal(d.groups.some((g) => g.purchaseId === 'poC'), false);
  const m = d.manual.find((x) => x.purchaseId === 'poC');
  assert.ok(m, 'poC 应该进人工处理');
  assert.match(m.reason, /已到货/);
  assert.match(m.reason, /已付款/);
});

test('合计金额 = 所有可改差异之和', () => {
  const d = diffPurchaseAgainstSale(state, 's1');
  assert.equal(d.summary.changes, 3);
  assert.equal(d.summary.amountDelta, 210, '158.4 + 104 - 52.4');
  assert.equal(d.summary.purchases, 1);
});

test('销售单不存在时返回空结构', () => {
  const d = diffPurchaseAgainstSale(state, 'nope');
  assert.deepEqual(d.groups, []);
  assert.deepEqual(d.manual, []);
  assert.equal(d.summary.changes, 0);
});

test('不修改传入的 state', () => {
  const before = JSON.stringify(state);
  diffPurchaseAgainstSale(state, 's1');
  assert.equal(JSON.stringify(state), before);
});
