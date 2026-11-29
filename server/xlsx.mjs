/**
 * Excel 导入模板、导入解析、业务数据导出。
 * 只有服务端使用，浏览器不加载 ExcelJS。
 */
import ExcelJS from 'exceljs';
import { PRODUCT_CATEGORIES, PURCHASE_STATUS, SALE_STATUS, customerBalance } from '../shared/domain.mjs';

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF155E4C' } };
const HEADER_FONT = { color: { argb: 'FFFFFFFF' }, bold: true, size: 11 };
const BORDER = { style: 'thin', color: { argb: 'FFD9DFDA' } };
const MONEY_FMT = '#,##0.00';
const QTY_FMT = '#,##0.###';

export const TYPE_DEFS = {
  sales: {
    label: '销售单',
    sheet: '销售单导入',
    filename: '销售单导入模板',
    headers: ['销售单编号（客户单号，同号合并）', '日期', '客户编码', '客户名称', '联系人', '电话', '收货地址', '商品编码', '商品名称', '单价', '数量', '运费（客户承担）', '实付运费（选填）', '已收款', '状态', '物流公司', '物流单号', '备注'],
    widths: [22, 12, 14, 26, 12, 16, 34, 14, 26, 10, 10, 14, 14, 12, 10, 14, 18, 28],
  },
  purchases: {
    label: '采购单',
    sheet: '采购单导入',
    filename: '采购单导入模板',
    headers: ['采购单号（可空）', '日期', '供应商编码', '供应商名称', '关联销售单号', '商品编码', '商品名称', '采购价', '数量', '运费（我方承担）', '已付款', '状态', '预计到货', '物流公司', '物流单号', '备注'],
    widths: [18, 12, 14, 26, 18, 14, 26, 10, 10, 14, 12, 10, 12, 14, 18, 28],
  },
  products: {
    label: '商品库',
    sheet: '商品导入',
    filename: '商品库导入模板',
    headers: ['商品编码', '商品名称', '分类', '规格', '单位', '供应商编码', '供应商名称', '成本价', '销售价', '备注', '状态'],
    widths: [16, 26, 10, 18, 8, 14, 26, 10, 10, 30, 10],
  },
  suppliers: {
    label: '供应商',
    sheet: '供应商导入',
    filename: '供应商导入模板',
    headers: ['供应商编码', '供应商名称', '联系人', '电话', '地址', '结算方式', '账期天数', '交期', '备注', '状态'],
    widths: [14, 28, 12, 16, 34, 12, 10, 12, 30, 10],
  },
  customers: {
    label: '客户',
    sheet: '客户导入',
    filename: '客户导入模板',
    headers: ['客户编码', '客户名称', '客户类型', '联系人', '电话', '收货地址', '结算方式', '账期天数', '授信额度', '协议折扣', '备注', '状态'],
    widths: [14, 28, 12, 12, 16, 34, 12, 10, 12, 10, 30, 10],
  },
  addresses: {
    label: '地址清单',
    sheet: '地址清单',
    filename: '地址清单模板',
    headers: ['收件人', '电话', '省市区', '详细地址', '物流', '物流单号'],
    widths: [14, 16, 22, 40, 18, 22],
  },
  logistics: {
    label: '物流回填',
    sheet: '物流回填',
    filename: '物流回填模板',
    headers: ['包裹号', '销售单号', '采购单号', '履约子单号', '供应商', '商品编码', '数量', '收件人', '电话', '快递公司', '物流单号', '运费'],
    widths: [18, 18, 18, 18, 16, 14, 10, 14, 16, 18, 24, 10],
  },
};

export const IMPORT_TYPES = new Set(['sales', 'purchases', 'products', 'suppliers', 'customers']);

function styleHeader(sheet, headers, widths) {
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
  const header = sheet.getRow(1);
  header.height = 26;
  headers.forEach((value, index) => {
    const cell = header.getCell(index + 1);
    cell.value = value;
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };
    sheet.getColumn(index + 1).width = widths?.[index] || 16;
  });
}

function addDataSheet(workbook, name, headers, rows, widths, numberFormats = {}) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  styleHeader(sheet, headers, widths);
  rows.forEach((row) => {
    const added = sheet.addRow(row);
    added.height = 20;
    for (let i = 0; i < headers.length; i += 1) {
      const cell = added.getCell(i + 1);
      cell.border = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };
      cell.alignment = { vertical: 'middle', wrapText: false };
      const fmt = numberFormats[i];
      if (fmt) cell.numFmt = fmt;
    }
  });
  return sheet;
}

function addInstructionSheet(workbook, type) {
  const def = TYPE_DEFS[type];
  const sheet = workbook.addWorksheet('填写说明', { views: [{ showGridLines: false }] });
  sheet.getColumn(1).width = 100;
  const title = sheet.getCell('A1');
  title.value = `${def.label}导入说明`;
  title.font = { size: 16, bold: true, color: { argb: 'FF155E4C' } };
  const lines = [
    '',
    '1. 请在「' + def.sheet + '」工作表中填写，第一行表头不要删除或改名。',
    '2. 一行代表一条商品明细；销售单的多行如果「销售单编号（客户单号）」相同，会合并成一张系统销售单。',
    '3. 客户填「客户编码」或「客户名称」二选一即可；商品填「商品编码」或「商品名称」二选一即可；供应商填编码或名称二选一。',
    '4. 销售单编号填客户自己的订单号（如 PO-2026-001），会显示在订单列表并可搜索、导出，方便对账；留空则每行单独一张单。',
    '5. 状态列可填中文状态；留空时：销售单默认为「待确认」，采购单默认为「待下单」。',
    '6. 日期建议写成 2026-11-18；金额和数量填数字，不要带 ¥ 符号。',
    '7. 导入不会覆盖已有销售单/采购单；商品/客户/供应商按编码或名称新增或更新。',
    '8. 运费：销售单由客户承担，计入订单金额；采购单由我方承担，计入采购成本。同一单多行只填第一行即可。',
    '9. 客户/供应商的结算方式、账期、授信额度、协议折扣、交期、状态可填；空白单元格不会覆盖已有值。',
    '',
    '列说明：',
  ];
  lines.forEach((line, i) => {
    const cell = sheet.getCell(`A${i + 2}`);
    cell.value = line;
    cell.font = { size: 11, color: { argb: 'FF34423E' } };
    cell.alignment = { wrapText: true, vertical: 'top' };
  });
  let row = lines.length + 3;
  const head = sheet.getRow(row);
  def.headers.forEach((h, i) => {
    const cell = head.getCell(i + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
  });
  const examples = exampleRows(type);
  examples.forEach((example, r) => {
    const line = sheet.getRow(row + r + 1);
    example.forEach((value, c) => {
      line.getCell(c + 1).value = value;
      line.getCell(c + 1).border = { bottom: BORDER };
    });
  });
  for (let i = 1; i <= def.headers.length; i += 1) sheet.getColumn(i).width = Math.max(12, def.widths[i - 1] || 14);
  return sheet;
}

function exampleRows(type) {
  if (type === 'sales') {
    return [
      ['PO-2026-001', '2026-11-18', 'C001', '杭州云启科技有限公司', '周女士', '13900000000', '杭州市滨江区 xxx 号', 'GIFT-001', '新春坚果礼盒', 198, 10, 30, 30, 500, '待确认', '顺丰', '', '示例：同一客户单号两行合并成一张订单'],
      ['PO-2026-001', '', '', '', '', '', '', 'ITEM-001', '坚果单品', 45, 20, '', '', '', '', '', '', '同一张订单的第二行'],
    ];
  }
  if (type === 'purchases') {
    return [
      ['CG20261118-001', '2026-11-18', 'S001', '杭州锦礼食品有限公司', '', 'GIFT-001', '新春坚果礼盒', 128, 10, 20, 1000, '待下单', '2026-11-22', '', '', '示例'],
    ];
  }
  if (type === 'products') {
    return [['GIFT-001', '新春坚果礼盒', '礼盒', '8 件套', '盒', 'S001', '杭州锦礼食品有限公司', 128, 198, '红色烫金', '在售']];
  }
  if (type === 'suppliers') {
    return [['S001', '杭州锦礼食品有限公司', '陈经理', '13800000000', '杭州市余杭区', '月结', 15, '3-5 天', '账期 15 天，交期 3-5 天', '启用']];
  }
  return [['C001', '杭州云启科技有限公司', '渠道客户', '周女士', '13900000000', '杭州市滨江区', '月结', 30, 5000, 10, '需要开票', '启用']];
}

export async function buildTemplate(type) {
  if (!TYPE_DEFS[type]) throw new Error('不支持的模板类型');
  const def = TYPE_DEFS[type];
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '轻仓礼盒';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(def.sheet);
  styleHeader(sheet, def.headers, def.widths);
  addInstructionSheet(workbook, type);

  // 给状态/分类列加下拉选项，减少手误
  const statusOptions = type === 'sales'
    ? [...new Set(Object.values(SALE_STATUS).map((s) => s.label))]
    : type === 'purchases'
      ? Object.values(PURCHASE_STATUS).map((s) => s.label)
      : type === 'products'
        ? ['在售', '停用']
        : [];
  if (statusOptions.length) {
    const statusIndex = type === 'products' ? 11 : type === 'sales' ? 15 : type === 'purchases' ? 12 : 0;
    if (statusIndex) {
      for (let row = 2; row <= 500; row += 1) {
        sheet.getCell(row, statusIndex).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [`"${statusOptions.join(',')}"`],
        };
      }
    }
  }
  if (type === 'products') {
    for (let row = 2; row <= 500; row += 1) {
      sheet.getCell(row, 3).dataValidation = {
        type: 'list', allowBlank: true, formulae: [`"${PRODUCT_CATEGORIES.join(',')}"`],
      };
    }
  }
  return workbook.xlsx.writeBuffer();
}

function dateText(value) {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value ?? '').trim();
}

function cellText(cell) {
  const value = cell?.value;
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return dateText(value);
  if (typeof value === 'object') {
    if (value.richText) return value.richText.map((t) => t.text).join('');
    if (value.formula !== undefined) return cellText({ value: value.result });
    if (value.text) return String(value.text);
    return String(value);
  }
  return String(value).trim();
}

export async function parseWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('工作簿里没有工作表');
  const headerRow = sheet.getRow(1);
  const headers = [];
  for (let col = 1; col <= Math.max(headerRow.cellCount, 1); col += 1) {
    const text = cellText(headerRow.getCell(col)).replace(/\s+/g, '');
    headers.push(text);
  }
  if (!headers.some(Boolean)) throw new Error('第一行没有表头');
  const rows = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const values = {};
    let hasValue = false;
    headers.forEach((header, index) => {
      if (!header) return;
      const value = cellText(row.getCell(index + 1));
      values[header] = value;
      if (value !== '') hasValue = true;
    });
    if (hasValue) rows.push({ rowNumber, values });
  }
  return { headers, rows };
}

function pick(row, names) {
  for (const name of names) {
    if (row.values[name] !== undefined && row.values[name] !== '') return row.values[name];
  }
  return '';
}

/* ---------------- 导出 ---------------- */

/**
 * 销售单导出列（v2.67）：改成描述式，支持按前端「列设置」的顺序重排。
 * key 与 public/xlsx-ui.js 里 SALE_COL_TO_EXPORT 的映射一一对应。
 */
const SALE_EXPORT_COLUMNS = [
  { key: 'no', header: '销售单号', width: 18, value: (s) => s.no },
  { key: 'customerOrderNo', header: '客户单号', width: 20, value: (s) => s.customerOrderNo || '' },
  { key: 'date', header: '日期', width: 12, value: (s) => s.date },
  { key: 'customer', header: '客户', width: 26, value: (s) => s.customerName },
  { key: 'contact', header: '联系人', width: 12, value: (s) => s.contact },
  { key: 'phone', header: '电话', width: 16, value: (s) => s.phone },
  { key: 'address', header: '收货地址', width: 34, value: (s) => s.address },
  { key: 'status', header: '状态', width: 10, value: (s) => SALE_STATUS[s.status]?.label || s.status },
  { key: 'items', header: '商品种类', width: 10, value: (s) => s.lines.length },
  { key: 'goods', header: '商品金额', width: 12, money: true, value: (s) => s.goodsAmount },
  { key: 'freight', header: '运费（客户承担）', width: 14, money: true, value: (s) => s.freight },
  { key: 'freightCost', header: '实付运费', width: 12, money: true, value: (s) => s.freightCost },
  { key: 'total', header: '订单金额', width: 12, money: true, value: (s) => s.totalAmount },
  { key: 'received', header: '已收款', width: 12, money: true, value: (s) => s.received },
  { key: 'unpaid', header: '待收款', width: 12, money: true, value: (s) => s.totalAmount - s.received },
  { key: 'code', header: '商品编码', width: 14, value: (s, l) => l.code },
  { key: 'name', header: '品名', width: 24, value: (s, l) => l.name },
  { key: 'spec', header: '规格', width: 18, value: (s, l) => l.spec },
  { key: 'unit', header: '单位', width: 8, value: (s, l) => l.unit },
  { key: 'price', header: '单价', width: 10, money: true, value: (s, l) => l.price },
  { key: 'qty', header: '数量', width: 10, qty: true, value: (s, l) => l.qty },
  { key: 'amount', header: '金额', width: 12, money: true, value: (s, l) => l.amount },
  { key: 'cost', header: '成本', width: 12, money: true, value: (s, l) => l.cost },
  { key: 'logi', header: '物流公司', width: 14, value: (s) => s.shippingCompany },
  { key: 'tracking', header: '物流单号', width: 18, value: (s) => s.trackingNo },
  { key: 'note', header: '备注', width: 28, value: (s) => s.note },
  { key: 'by', header: '制单', width: 12, value: (s) => s.createdByName },
  { key: 'createdAt', header: '创建时间', width: 20, value: (s) => s.createdAt },
];

/** 按传入的 key 顺序排列导出列；没传或传了不认识的 key 时，其余列按默认顺序补在后面 */
function orderExportColumns(columns, order) {
  const wanted = Array.isArray(order) ? order.map((k) => String(k || '').trim()).filter(Boolean) : [];
  if (!wanted.length) return columns;
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const picked = [];
  for (const key of wanted) {
    const col = byKey.get(key);
    if (col && !picked.includes(col)) picked.push(col);
  }
  for (const col of columns) if (!picked.includes(col)) picked.push(col);
  return picked;
}

/** 把列描述转成 addDataSheet 需要的一组参数 */
function exportColumnsToSheet(columns) {
  const numberFormats = {};
  columns.forEach((col, i) => {
    if (col.money) numberFormats[i] = MONEY_FMT;
    else if (col.qty) numberFormats[i] = QTY_FMT;
  });
  return {
    headers: columns.map((c) => c.header),
    widths: columns.map((c) => c.width),
    numberFormats,
  };
}

export async function buildExport(type, state, options = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '轻仓礼盒';
  workbook.created = new Date();
  if (type === 'products') {
    const rows = state.products.map((p) => [
      p.code, p.name, p.category, p.spec, p.unit,
      state.suppliers.find((s) => s.id === p.supplierId)?.code || '',
      state.suppliers.find((s) => s.id === p.supplierId)?.name || '',
      p.costPrice, p.salePrice, p.active ? '在售' : '停用', p.note,
    ]);
    addDataSheet(workbook, '商品库', ['商品编码', '商品名称', '分类', '规格', '单位', '供应商编码', '供应商名称', '成本价', '销售价', '状态', '备注'], rows, [16, 28, 10, 20, 8, 14, 24, 10, 10, 10, 32], { 7: MONEY_FMT, 8: MONEY_FMT });
  } else if (type === 'suppliers') {
    const rows = state.suppliers.map((s) => [s.code, s.name, s.contact, s.phone, s.address, s.settleType || '', s.accountDays || 0, s.leadTime || '', s.note, s.active ? '合作中' : '停用']);
    addDataSheet(workbook, '供应商', ['供应商编码', '供应商名称', '联系人', '电话', '地址', '结算方式', '账期天数', '交期', '备注', '状态'], rows, [14, 30, 12, 16, 36, 12, 10, 12, 34, 10]);
  } else if (type === 'customers') {
    const rows = state.customers.map((c) => [c.code, c.name, c.type || '', c.contact, c.phone, c.address, c.settleType || '', c.creditDays || 0, c.creditLimit || 0, c.discount || 0, c.note, c.active ? '合作中' : '停用']);
    addDataSheet(workbook, '客户', ['客户编码', '客户名称', '客户类型', '联系人', '电话', '收货地址', '结算方式', '账期天数', '授信额度', '协议折扣', '备注', '状态'], rows, [14, 30, 12, 12, 16, 36, 12, 10, 12, 10, 34, 10], { 8: MONEY_FMT, 9: '0.0' });
  } else if (type === 'sales') {
    const columns = orderExportColumns(SALE_EXPORT_COLUMNS, options.order);
    const sheetDef = exportColumnsToSheet(columns);
    const rows = [];
    for (const sale of state.sales) {
      for (const line of sale.lines) rows.push(columns.map((col) => col.value(sale, line)));
    }
    addDataSheet(workbook, '销售单明细', sheetDef.headers, rows, sheetDef.widths, sheetDef.numberFormats);
    // v2.70（T15）：单独导出销售时也带上退款明细，财务不用再去导「全部业务数据」
    const saleNoById = new Map((state.sales || []).map((s) => [s.id, s.no]));
    const refundRows = [];
    for (const receipt of state.receipts || []) {
      for (const rf of receipt.refunds || []) {
        refundRows.push([
          rf.no || '', rf.date || '', receipt.customerName || '', saleNoById.get(rf.saleId) || '',
          Math.abs(Number(rf.amount) || 0), `收款单 ${receipt.no || ''}`, rf.note || '',
        ]);
      }
    }
    for (const payout of state.refundPayouts || []) {
      const customer = (state.customers || []).find((c) => c.id === payout.customerId);
      refundRows.push([
        payout.no || '', payout.date || '', customer?.name || '', saleNoById.get(payout.saleId) || '',
        Math.abs(Number(payout.amount) || 0), '现金退款支出', payout.note || '',
      ]);
    }
    if (refundRows.length) {
      addDataSheet(workbook, '退款明细', ['退款单号', '日期', '客户', '关联销售单', '金额', '来源', '备注'], refundRows, [18, 12, 24, 18, 12, 20, 28], { 4: MONEY_FMT });
    }
  } else if (type === 'purchases') {
    const rows = [];
    for (const po of state.purchases) {
      const linkedSale = state.sales.find((s) => s.id === po.salesId);
      const customer = state.customers.find((c) => c.id === (po.customerId || linkedSale?.customerId));
      const balance = customer ? customerBalance(state, customer.id) : 0;
      for (const line of po.lines) {
        rows.push([
          po.no, po.date, po.supplierName, po.salesNo, po.customerName || customer?.name || '', balance,
          PURCHASE_STATUS[po.status]?.label || po.status, po.lines.length, po.goodsAmount, po.freight, po.totalAmount, po.paid, po.totalAmount - po.paid,
          po.returnedQty || 0, po.returnedGoodsAmount || 0, po.expectedDate, line.code, line.name, line.spec, line.unit, line.cost, line.qty, line.returnedQty || 0, line.amount,
          po.shippingCompany, po.trackingNo, po.note, po.createdByName, po.createdAt,
        ]);
      }
    }
    addDataSheet(workbook, '采购单明细', ['采购单号', '日期', '供应商', '关联销售单', '客户', '客户余额', '状态', '商品种类', '商品金额', '运费（我方承担）', '采购金额', '已付款', '待付款', '本单已退数量', '退货金额', '预计到货', '商品编码', '品名', '规格', '单位', '采购价', '采购数量', '已退数量', '金额', '物流公司', '物流单号', '备注', '制单', '创建时间'], rows, [18, 12, 26, 18, 26, 12, 10, 10, 12, 14, 12, 12, 12, 10, 12, 12, 14, 24, 18, 8, 10, 10, 10, 12, 14, 18, 28, 12, 20], { 5: MONEY_FMT, 8: MONEY_FMT, 9: MONEY_FMT, 10: MONEY_FMT, 11: MONEY_FMT, 12: MONEY_FMT, 13: QTY_FMT, 14: MONEY_FMT, 20: MONEY_FMT, 21: QTY_FMT, 22: QTY_FMT, 23: MONEY_FMT });
  } else if (type === 'packages') {
    const rows = [];
    for (const p of state.packages || []) {
      const sale = (state.sales || []).find((s) => s.id === p.salesOrderId);
      const line = (sale?.lines || []).find((l) => l.id === p.orderItemId);
      const supplier = (state.suppliers || []).find((s) => s.id === p.supplierId);
      const po = (state.purchases || []).find((x) => x.salesId === p.salesOrderId && x.supplierId === p.supplierId && x.status !== 'cancelled');
      const label = { pending: '待补录', shipped: '已发货', signed: '已签收', exception: '异常', void: '已作废' }[p.status] || p.status;
      rows.push([p.no, sale?.no || '', po?.no || '', p.fulfillmentNo || '', supplier?.name || '', line?.code || '', line?.name || '', p.qty || 0, p.receiver || '', p.phone || '', p.region || '', p.address || '', p.expressCompany || '', p.expressNo || '', label, p.shippedAt || '', p.signedAt || '', p.exceptionReason || '']);
    }
    addDataSheet(workbook, '供应商直发包裹', ['包裹号', '销售单号', '采购单号', '履约子单号', '供应商', '商品编码', '商品名称', '数量', '收件人', '电话', '省市区', '地址', '快递公司', '物流单号', '状态', '发货时间', '签收时间', '异常原因'], rows, [18, 18, 18, 18, 16, 14, 24, 10, 14, 16, 18, 36, 16, 24, 12, 20, 20, 28], { 7: QTY_FMT });
  } else if (type === 'purchase-returns') {
    const rows = [];
    for (const po of state.purchases) for (const r of po.returns || []) for (const item of r.items || []) {
      const label = r.status === 'pending' ? '待审批' : r.status === 'rejected' ? '已驳回' : '已通过';
      rows.push([r.no, r.date, po.no, po.supplierName, label, item.code, item.name, item.qty, item.cost, item.amount, r.freight || 0, r.reason || '', r.by || '', r.approvedBy || r.rejectedBy || '', r.approvedAt || r.rejectedAt || '', r.rejectReason || r.approvalNote || '']);
    }
    addDataSheet(workbook, '采购退货明细', ['退货单号', '日期', '采购单号', '供应商', '状态', '商品编码', '品名', '数量', '成本价', '金额', '退运费', '原因', '提交人', '审批人', '审批时间', '审批意见'], rows, [18, 12, 18, 26, 10, 14, 24, 10, 10, 12, 10, 28, 12, 12, 20, 28], { 8: QTY_FMT, 9: MONEY_FMT, 10: MONEY_FMT, 11: MONEY_FMT });
  } else if (type === 'report') {
    const stats = options.stats;
    const summary = workbook.addWorksheet('经营汇总');
    summary.getColumn(1).width = 26;
    summary.getColumn(2).width = 20;
    const title = summary.getCell('A1');
    title.value = `${stats.from} 至 ${stats.to} 经营报表`;
    title.font = { size: 16, bold: true, color: { argb: 'FF155E4C' } };
    const items = [
      ['销售收入', stats.salesAmount], ['销售成本（实际）', stats.actualCost ?? stats.salesCost], ['商品毛利（不含运费）', stats.grossProfit],
      ['客户运费', stats.freightRevenue], ['实际采购运费', stats.freightCost], ['运费差额', stats.freightNet], ['毛利', stats.profit],
      ['毛利率', `${(stats.margin * 100).toFixed(1)}%`], ['销售单数', stats.salesCount],
      ['采购金额', stats.purchaseAmount], ['采购单数', stats.purchaseCount],
      ['待收款', stats.receivable], ['待付款', stats.payable],
    ];
    items.forEach(([label, value], i) => {
      summary.getCell(i + 3, 1).value = label;
      summary.getCell(i + 3, 1).font = { bold: true };
      summary.getCell(i + 3, 2).value = value;
      if (typeof value === 'number' && label !== '销售单数' && label !== '采购单数') summary.getCell(i + 3, 2).numFmt = MONEY_FMT;
    });
    addDataSheet(workbook, '每日经营', ['日期', '销售额', '采购额', '毛利', '单据数'], stats.daily.map((d) => [d.date, d.sales, d.purchase, d.profit, d.orders]), [14, 14, 14, 14, 10], { 1: MONEY_FMT, 2: MONEY_FMT, 3: MONEY_FMT });
    addDataSheet(workbook, '商品销售排行', ['商品编码', '品名', '数量', '销售额', '毛利'], stats.topProducts.map((p) => [p.code, p.name, p.qty, p.amount, p.profit]), [14, 26, 10, 14, 14], { 2: QTY_FMT, 3: MONEY_FMT, 4: MONEY_FMT });
    addDataSheet(workbook, '客户贡献', ['客户', '订单数', '销售额'], stats.topCustomers.map((c) => [c.name, c.orders, c.amount]), [28, 10, 14], { 2: MONEY_FMT });
  } else if (type === 'all') {
    await addAllSheets(workbook, state);
  } else {
    throw new Error('不支持的导出类型');
  }
  return workbook.xlsx.writeBuffer();
}

async function addAllSheets(workbook, state) {
  const productSheet = workbook.addWorksheet('商品库');
  styleHeader(productSheet, ['商品编码', '商品名称', '分类', '规格', '单位', '供应商', '成本价', '销售价', '状态', '备注'], [16, 28, 10, 20, 8, 26, 10, 10, 10, 32]);
  state.products.forEach((p) => productSheet.addRow([p.code, p.name, p.category, p.spec, p.unit, state.suppliers.find((s) => s.id === p.supplierId)?.name || '', p.costPrice, p.salePrice, p.active ? '在售' : '停用', p.note]));

  const supplierSheet = workbook.addWorksheet('供应商');
  styleHeader(supplierSheet, ['供应商编码', '供应商名称', '联系人', '电话', '地址', '结算方式', '账期天数', '交期', '备注'], [14, 30, 12, 16, 36, 12, 10, 12, 34]);
  state.suppliers.forEach((s) => supplierSheet.addRow([s.code, s.name, s.contact, s.phone, s.address, s.settleType || '', s.accountDays || 0, s.leadTime || '', s.note]));

  const customerSheet = workbook.addWorksheet('客户');
  styleHeader(customerSheet, ['客户编码', '客户名称', '客户类型', '联系人', '电话', '收货地址', '结算方式', '账期天数', '授信额度', '协议折扣', '备注'], [14, 30, 12, 12, 16, 36, 12, 10, 12, 10, 34]);
  state.customers.forEach((c) => customerSheet.addRow([c.code, c.name, c.type || '', c.contact, c.phone, c.address, c.settleType || '', c.creditDays || 0, c.creditLimit || 0, c.discount || 0, c.note]));

  const saleSheet = workbook.addWorksheet('销售单明细');
  styleHeader(saleSheet, ['销售单号', '客户单号', '日期', '客户', '状态', '商品编码', '品名', '单价', '数量', '金额', '运费', '订单金额', '已收款', '已退款', '净额', '待收款', '物流公司', '物流单号', '备注'], [18, 20, 12, 26, 10, 14, 24, 10, 10, 12, 10, 12, 12, 12, 12, 12, 14, 18, 28]);
  const refundBySale = new Map();
  for (const receipt of state.receipts || []) {
    for (const refund of receipt.refunds || []) {
      if (!refund.saleId) continue;
      refundBySale.set(refund.saleId, Math.round(((refundBySale.get(refund.saleId) || 0) + refund.amount) * 100) / 100);
    }
  }
  // 2.54.0 现金退款支出（refundPayouts）也按关联销售单汇总
  for (const payout of state.refundPayouts || []) {
    if (!payout.saleId) continue;
    refundBySale.set(payout.saleId, Math.round(((refundBySale.get(payout.saleId) || 0) + payout.amount) * 100) / 100);
  }
  for (const sale of state.sales) for (const l of sale.lines) {
    const refunded = refundBySale.get(sale.id) || 0;
    saleSheet.addRow([sale.no, sale.customerOrderNo || '', sale.date, sale.customerName, SALE_STATUS[sale.status]?.label || sale.status, l.code, l.name, l.price, l.qty, l.amount, sale.freight, sale.totalAmount, sale.received, refunded, sale.netAmount ?? sale.totalAmount, Math.max(0, (sale.netAmount ?? sale.totalAmount) - sale.received), sale.shippingCompany, sale.trackingNo, sale.note]);
  }

  const purchaseSheet = workbook.addWorksheet('采购单明细');
  styleHeader(purchaseSheet, ['采购单号', '日期', '供应商', '关联销售单', '状态', '商品编码', '品名', '采购价', '采购数量', '已退数量', '金额', '运费', '采购金额', '已付款', '待付款', '物流公司', '物流单号', '备注'], [18, 12, 26, 18, 10, 14, 24, 10, 10, 10, 12, 10, 12, 12, 12, 14, 18, 28]);
  for (const po of state.purchases) for (const l of po.lines) purchaseSheet.addRow([po.no, po.date, po.supplierName, po.salesNo, PURCHASE_STATUS[po.status]?.label || po.status, l.code, l.name, l.cost, l.qty, l.returnedQty || 0, l.amount, po.freight, po.totalAmount, po.paid, po.totalAmount - po.paid, po.shippingCompany, po.trackingNo, po.note]);

  const purchaseReturnSheet = workbook.addWorksheet('采购退货');
  styleHeader(purchaseReturnSheet, ['退货单号', '日期', '采购单号', '供应商', '商品编码', '品名', '数量', '成本价', '金额', '退运费', '原因'], [18, 12, 18, 26, 14, 24, 10, 10, 12, 10, 28]);
  for (const po of state.purchases) for (const r of po.returns || []) for (const item of r.items || []) purchaseReturnSheet.addRow([r.no, r.date, po.no, po.supplierName, item.code, item.name, item.qty, item.cost, item.amount, r.freight || 0, r.reason || '']);

  const receiptSheet = workbook.addWorksheet('收款单');
  styleHeader(receiptSheet, ['收款单号', '日期', '客户', '方式', '金额', '已核销', '已退款', '预收余额', '状态', '核销单号', '备注'], [18, 12, 26, 10, 12, 12, 12, 12, 10, 40, 28]);
  for (const r of state.receipts || []) {
    const allocated = (r.allocations || []).reduce((sum, a) => sum + a.amount, 0);
    const refunded = (r.refunds || []).reduce((sum, x) => sum + x.amount, 0);
    receiptSheet.addRow([r.no, r.date, r.customerName, r.method, r.amount, allocated, refunded, r.amount - allocated - refunded, r.cancelledAt ? '已作废' : '有效', (r.allocations || []).map((a) => `${a.saleNo}:${a.amount}`).join('；'), r.note]);
  }

  const refundSheet = workbook.addWorksheet('退款记录');
  styleHeader(refundSheet, ['退款单号', '日期', '客户', '金额', '方式', '来源', '备注', '操作人'], [18, 12, 26, 12, 10, 18, 30, 12]);
  for (const r of state.receipts || []) {
    for (const x of r.refunds || []) {
      refundSheet.addRow([x.no || '', x.date, r.customerName, x.amount, x.method, r.no, x.note, x.by]);
    }
  }
  for (const p of state.refundPayouts || []) {
    refundSheet.addRow([p.no || '', p.date, p.customerName, p.amount, p.method, '现金退款', p.note, p.by]);
  }
}

export function exportFilename(type, options = {}) {
  const date = new Date();
  const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  const labels = { products: '商品库', suppliers: '供应商', customers: '客户', sales: '销售单明细', purchases: '采购单明细', 'packages': '供应商直发包裹', 'purchase-returns': '采购退货明细', all: '全部业务数据', report: `经营报表-${options.from || ''}_${options.to || ''}` };
  return `${labels[type] || type}-${stamp}.xlsx`;
}

export { pick };
