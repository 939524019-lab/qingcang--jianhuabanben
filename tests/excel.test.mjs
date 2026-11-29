import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { createEmptyState, createSale, purchasePushText, previewPackageLogistics, guessCourier } from '../shared/domain.mjs';
import { buildExport, buildTemplate, parseWorkbook } from '../server/xlsx.mjs';
import { importRows } from '../server/importer.mjs';

const actor = { id: 'u_test', name: '测试管理员', username: 'tester' };
const normalize = (value) => String(value ?? '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');

async function makeWorkbook(headers, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('导入');
  ws.addRow(headers);
  rows.forEach((row) => ws.addRow(row));
  const buffer = await wb.xlsx.writeBuffer();
  const parsed = await parseWorkbook(Buffer.from(buffer));
  const normalizedHeaders = parsed.headers.map(normalize);
  return parsed.rows.map((item) => {
    const values = {};
    normalizedHeaders.forEach((header, index) => {
      if (header) values[header] = item.values[parsed.headers[index]] ?? '';
    });
    return { rowNumber: item.rowNumber, values };
  });
}

test('商品模板可以生成并解析', async () => {
  const buffer = await buildTemplate('products');
  assert.ok(buffer.length > 5000);
  const parsed = await parseWorkbook(Buffer.from(buffer));
  assert.ok(parsed.headers.includes('商品编码'));
  assert.equal(parsed.rows.length, 0);
});

test('供应商/客户/商品可以批量导入，并按编码更新', async () => {
  let state = createEmptyState();
  let rows = await makeWorkbook(['供应商编码', '供应商名称', '联系人', '电话', '地址'], [
    ['S001', '杭州锦礼食品', '陈经理', '13800000000', '杭州'],
  ]);
  let result = importRows(state, 'suppliers', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(result.result.created, 1);

  rows = await makeWorkbook(['客户编码', '客户名称', '联系人', '电话', '收货地址'], [
    ['C001', '云启科技', '周女士', '13900000000', '滨江'],
  ]);
  result = importRows(state, 'customers', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;

  rows = await makeWorkbook(['商品编码', '商品名称', '分类', '单位', '供应商编码', '成本价', '销售价'], [
    ['GIFT-001', '新春坚果礼盒', '礼盒', '盒', 'S001', 128, 198],
    ['ITEM-001', '手工曲奇', '单品', '罐', 'S001', 28, 45],
  ]);
  result = importRows(state, 'products', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(result.result.created, 2);
  assert.equal(state.products.find((p) => p.code === 'GIFT-001').costPrice, 128);

  rows = await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [
    ['GIFT-001', '新春坚果礼盒（改名）', 130, 208],
  ]);
  result = importRows(state, 'products', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(result.result.updated, 1);
  assert.equal(state.products.find((p) => p.code === 'GIFT-001').name, '新春坚果礼盒（改名）');
});

test('销售单按分组号合并多行并保留状态/物流/收款', async () => {
  let state = createEmptyState();
  let result = importRows(state, 'suppliers', await makeWorkbook(['供应商编码', '供应商名称'], [['S001', '供应商']]), actor);
  state = result.state;
  result = importRows(state, 'customers', await makeWorkbook(['客户编码', '客户名称', '联系人', '电话', '收货地址'], [['C001', '客户', '周女士', '139', '地址']]), actor);
  state = result.state;
  result = importRows(state, 'products', await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [['GIFT-001', '礼盒', 100, 200], ['ITEM-001', '曲奇', 20, 40]]), actor);
  state = result.state;

  const rows = await makeWorkbook(
    ['分组号', '日期', '客户编码', '商品编码', '单价', '数量', '已收款', '状态', '物流公司', '物流单号', '备注'],
    [
      ['S-001', '2026-11-18', 'C001', 'GIFT-001', 200, 2, 300, '已发货', '顺丰', 'SF001', '测试单'],
      ['S-001', '', '', 'ITEM-001', 40, 3, '', '', '', '', ''],
    ],
  );
  result = importRows(state, 'sales', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(result.result.created, 1);
  assert.equal(state.sales.length, 1);
  const sale = state.sales[0];
  assert.equal(sale.lines.length, 2);
  assert.equal(sale.totalAmount, 520);
  assert.equal(sale.totalCost, 260);
  assert.equal(sale.status, 'shipped');
  assert.equal(sale.received, 300);
  assert.equal(sale.trackingNo, 'SF001');
});

test('采购单导入可以关联销售单', async () => {
  let state = createEmptyState();
  let result = importRows(state, 'suppliers', await makeWorkbook(['供应商编码', '供应商名称'], [['S001', '供应商']]), actor);
  state = result.state;
  result = importRows(state, 'customers', await makeWorkbook(['客户编码', '客户名称'], [['C001', '客户']]), actor);
  state = result.state;
  result = importRows(state, 'products', await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [['GIFT-001', '礼盒', 100, 200]]), actor);
  state = result.state;
  state.settings.autoPurchase = false;
  const saleResult = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, qty: 2, price: 200 }],
  }, actor);
  state = saleResult.state;
  const saleNo = state.sales[0].no;

  const rows = await makeWorkbook(
    ['分组号', '日期', '供应商编码', '关联销售单号', '商品编码', '采购价', '数量', '已付款', '状态', '预计到货'],
    [['P-001', '2026-11-18', 'S001', saleNo, 'GIFT-001', 100, 2, 100, '已下单', '2026-11-22']],
  );
  result = importRows(state, 'purchases', rows, actor);
  assert.equal(result.ok, true, result.error);
  state = result.state;
  assert.equal(state.purchases.length, 1);
  assert.equal(state.purchases[0].salesId, state.sales[0].id);
  assert.equal(state.purchases[0].status, 'ordered');
  assert.equal(state.purchases[0].paid, 100);
});

test('Excel 导出包含销售/商品/报表工作表', async () => {
  let state = createEmptyState();
  let result = importRows(state, 'suppliers', await makeWorkbook(['供应商编码', '供应商名称'], [['S001', '供应商']]), actor);
  state = result.state;
  result = importRows(state, 'customers', await makeWorkbook(['客户编码', '客户名称'], [['C001', '客户']]), actor);
  state = result.state;
  result = importRows(state, 'products', await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [['GIFT-001', '礼盒', 100, 200]]), actor);
  state = result.state;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, qty: 2, price: 200 }],
  }, actor).state;

  for (const type of ['products', 'suppliers', 'customers', 'sales', 'purchases', 'all']) {
    const buffer = await buildExport(type, state);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(buffer));
    assert.ok(wb.worksheets.length >= 1, `${type} 应至少有一个工作表`);
  }
  const { periodStats } = await import('../shared/domain.mjs');
  const stats = periodStats(state, '2026-11-01', '2026-11-30');
  const report = await buildExport('report', state, { stats });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(report));
  assert.deepEqual(wb.worksheets.map((s) => s.name), ['经营汇总', '每日经营', '商品销售排行', '客户贡献']);
});

test('v2.67 销售单导出列顺序跟随「列设置」，且不丢列', async () => {
  let state = createEmptyState();
  let result = importRows(state, 'suppliers', await makeWorkbook(['供应商编码', '供应商名称'], [['S001', '供应商']]), actor);
  state = result.state;
  result = importRows(state, 'customers', await makeWorkbook(['客户编码', '客户名称', '联系人'], [['C001', '客户', '周女士']]), actor);
  state = result.state;
  result = importRows(state, 'products', await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [['GIFT-001', '礼盒', 100, 200]]), actor);
  state = result.state;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, qty: 2, price: 200 }],
  }, actor).state;

  const readHeaders = async (order) => {
    const buffer = await buildExport('sales', state, { order });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(buffer));
    return wb.getWorksheet('销售单明细').getRow(1).values.slice(1);
  };

  const defaultHeaders = await readHeaders([]);
  const ordered = await readHeaders(['date', 'no', 'goods', 'total', 'logi', 'tracking']);
  assert.equal(ordered[0], '日期', 'order 里的第一列应排在最前');
  assert.equal(ordered[1], '销售单号');
  assert.deepEqual(ordered.slice(2, 4), ['商品金额', '订单金额'], '金额相关两列相邻');
  assert.deepEqual(ordered.slice(4, 6), ['物流公司', '物流单号'], 'logi 映射到两列且相邻');
  assert.equal(ordered.length, defaultHeaders.length, '重排不能丢列');
  assert.deepEqual([...ordered].sort(), [...defaultHeaders].sort(), '列集合应与默认导出一致');
});

test('v2.68 物流 Excel 预览：匹配包裹、猜快递、单号放宽到 4 位', () => {
  const state = createEmptyState();
  state.packages = [
    { id: 'pkg1', no: 'BG20261125-001', status: 'pending', phone: '13800001111', receiver: '张三', address: '杭州市西湖区文一路 1 号' },
    { id: 'pkg2', no: 'BG20261125-002', status: 'pending', phone: '13900002222', receiver: '李四', address: '杭州市滨江区江南大道 2 号' },
  ];
  const rows = previewPackageLogistics(state, [
    { rowNumber: 1, phone: '138 0000 1111', receiver: '张三', expressNo: 'SF1234567890' }, // 电话带空格 + 快递留空 → 猜顺丰
    { rowNumber: 2, phone: '13900002222', receiver: '李四', expressCompany: '', expressNo: '7812' }, // 纯数字 4 位、前缀 78 → 猜中通
    { rowNumber: 3, phone: '13700003333', receiver: '王五', expressCompany: '顺丰', expressNo: 'SF999' }, // 没匹配到包裹
    { rowNumber: 4, phone: '13800001111', receiver: '张三', expressCompany: '', expressNo: '12' }, // 太短
    { rowNumber: 5, phone: '13800001111', receiver: '张三', expressCompany: '', expressNo: 'ZZ000777' }, // 猜不出快递
  ]);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].error, '');
  assert.equal(rows[0].packageNo, 'BG20261125-001');
  assert.equal(rows[0].expressCompany, '顺丰');
  assert.equal(rows[0].companyGuessed, true);
  assert.equal(rows[1].error, '');
  assert.equal(rows[1].expressCompany, '中通');
  assert.match(rows[2].error, /没有匹配到可修改的包裹/);
  assert.match(rows[3].error, /格式不正确/);
  assert.match(rows[4].error, /未识别快递公司/);
  // 猜快递的前缀规则与服务端共用
  assert.equal(guessCourier('JD0012345678'), '京东');
  assert.equal(guessCourier(''), '');
});

test('v2.68 物流回填模板可以生成并解析', async () => {
  const buffer = await buildTemplate('logistics');
  const parsed = await parseWorkbook(Buffer.from(buffer));
  assert.deepEqual(parsed.headers, ['包裹号', '销售单号', '采购单号', '履约子单号', '供应商', '商品编码', '数量', '收件人', '电话', '快递公司', '物流单号', '运费']);
});

test('v2.70 单独导出销售时附带退款明细工作表', async () => {
  let state = createEmptyState();
  let result = importRows(state, 'suppliers', await makeWorkbook(['供应商编码', '供应商名称'], [['S001', '供应商']]), actor);
  state = result.state;
  result = importRows(state, 'customers', await makeWorkbook(['客户编码', '客户名称'], [['C001', '客户']]), actor);
  state = result.state;
  result = importRows(state, 'products', await makeWorkbook(['商品编码', '商品名称', '成本价', '销售价'], [['GIFT-001', '礼盒', 100, 200]]), actor);
  state = result.state;
  state = createSale(state, {
    customerId: state.customers[0].id,
    date: '2026-11-18',
    lines: [{ productId: state.products[0].id, qty: 1, price: 200 }],
  }, actor).state;
  state.receipts = [{
    id: 'r1', no: 'SK202611-001', customerId: state.customers[0].id, customerName: '客户',
    amount: 200, allocations: [], refunds: [{ id: 'rf1', no: 'TK202611-001', date: '2026-11-20', amount: 50, saleId: state.sales[0].id, note: '部分退款' }],
  }];
  const buffer = await buildExport('sales', state);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buffer));
  const refundSheet = wb.getWorksheet('退款明细');
  assert.ok(refundSheet, '应包含退款明细工作表');
  assert.equal(refundSheet.getRow(1).getCell(1).value, '退款单号');
  assert.equal(refundSheet.getRow(2).getCell(1).value, 'TK202611-001');
  assert.equal(refundSheet.getRow(2).getCell(4).value, state.sales[0].no);
});

test('v2.67 采购推送文本含供应商/单据/商品/金额，未配置时也能拿去粘贴', () => {
  const text = purchasePushText({
    supplierName: '甲供应商', no: 'CG20261125-001', date: '2026-11-25',
    salesNo: 'XS20261125-001', customerName: '张三', orderGroupNo: '', expectedDate: '2026-11-28',
    freight: 10, totalAmount: 100,
    lines: [{ name: '新春坚果礼盒', spec: '大盒', qty: 2, cost: 45 }],
  });
  assert.match(text, /【采购下单】甲供应商/);
  assert.match(text, /采购单：CG20261125-001（2026-11-25）/);
  assert.match(text, /销售单：XS20261125-001 · 客户 张三/);
  assert.match(text, /- 新春坚果礼盒（大盒） × 2，采购价 45\/件/);
  assert.match(text, /运费：10/);
  assert.match(text, /采购金额：100/);
  assert.match(text, /预计到货：2026-11-28/);
});
