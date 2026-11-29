import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackingText, assignTrackingToPackages, courierOf } from '../shared/logistics-match.mjs';

const packagesSimple = [
  { id: 'p1', receiver: '西西', phone: '15958030597', supplierId: 'supA', supplierName: '绿城', goodsText: '百草味新味运转' },
  { id: 'p2', receiver: '林灿灿', phone: '19011209331', supplierId: 'supA', supplierName: '绿城', goodsText: '百草味味织新岁' },
];

// 同地址同姓名、不同供应商（歧义场景专用）
const packages = [
  { id: 'p1', receiver: '西西', phone: '15958030597', supplierId: 'supA', supplierName: '绿城', goodsText: '百草味新味运转' },
  { id: 'p2', receiver: '林灿灿', phone: '19011209331', supplierId: 'supA', supplierName: '绿城', goodsText: '百草味味织新岁' },
  { id: 'p3', receiver: '西西', phone: '15958030597', supplierId: 'supB', supplierName: '美荻斯', goodsText: '御品礼' },
];

test('单号前缀能认出快递公司', () => {
  assert.equal(courierOf('SF15174254'), '顺丰');
  assert.equal(courierOf('jd0012345678'), '京东');
  assert.equal(courierOf('123456789012'), '');
});

test('解析粘贴文本：只有单号 / 带姓名 / 带电话 / 带地址', () => {
  const rows = parseTrackingText([
    'SF15174254',
    'SF15174253 林灿灿',
    'SF15174252 西西 15958030597',
    'SF15174250 赵叶 17707003323 江西省南昌市东湖区八一广场B座1703',
  ].join('\n'));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].no, 'SF15174254');
  assert.equal(rows[0].name, '');
  assert.equal(rows[1].name, '林灿灿');
  assert.equal(rows[2].phone, '15958030597');
  assert.equal(rows[3].phone, '17707003323');
  assert.equal(rows[3].name, '赵叶', '地址不能当成姓名');
});

test('行号按原始粘贴行算（空行也占号），供弹窗显示「来自粘贴第 N 行」', () => {
  const rows = parseTrackingText('表头说明\nSF15174254\n\nSF15174253 林灿灿');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].lineNo, 2);
  assert.equal(rows[1].lineNo, 4);
});

test('姓名 + 电话能自动配上', () => {
  const cands = parseTrackingText('SF15174254 西西 15958030597\nSF15174253 林灿灿 19011209331');
  const r = assignTrackingToPackages(cands, packagesSimple);
  assert.equal(r.rows[0].status, 'matched');
  assert.equal(r.rows[0].packageId, 'p1');
  assert.equal(r.rows[1].status, 'matched');
  assert.equal(r.rows[1].packageId, 'p2');
  assert.equal(r.ok, true);
});

test('只有单号 → 待指定，绝不瞎猜', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254'), packagesSimple);
  assert.equal(r.rows[0].status, 'unmatched');
  assert.equal(r.ok, false, '没配全就不能提交');
});

test('同地址同姓名不同供应商 → 有歧义，列出候选', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254 西西 15958030597'), packages);
  assert.equal(r.rows[0].status, 'ambiguous');
  assert.equal(r.rows[0].candidates.length, 2);
  assert.deepEqual(r.rows[0].candidates.map((c) => c.label), ['绿城 · 西西 · 百草味新味运转', '美荻斯 · 西西 · 御品礼']);
});

test('指定供应商后歧义消失', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254 西西 15958030597'), packages, { supplierId: 'supB' });
  assert.equal(r.rows[0].status, 'matched');
  assert.equal(r.rows[0].packageId, 'p3');
});

test('姓名写错字时退一步按手机尾号匹配', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254 西茜 15958030597'), packagesSimple);
  assert.equal(r.rows[0].status, 'matched');
  assert.equal(r.rows[0].packageId, 'p1');
});

test('一个包裹不会被分给两个单号', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254 西西 15958030597\nSF99999999 西西 15958030597'), packagesSimple);
  assert.equal(r.rows[0].status, 'matched');
  assert.notEqual(r.rows[1].status, 'matched', '第二个不能再占同一个包裹');
});

test('数量对不上时 ok=false', () => {
  const r = assignTrackingToPackages(parseTrackingText('SF15174254 西西 15958030597\nSF15174253 林灿灿 19011209331\nSF00000000'), packagesSimple);
  assert.equal(r.assigned, 2);
  assert.equal(r.pending, 1);
  assert.equal(r.ok, false);
});
