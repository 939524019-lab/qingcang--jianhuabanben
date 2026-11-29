/**
 * 将 Excel 解析后的行导入业务数据。
 * 主数据（商品/供应商/客户）按编码新增或更新；销售单/采购单按单号合并多行后新建。
 */
import {
  addCustomer, addProduct, addSupplier, appendAudit, createPurchase, createSale,
  dateISO, num, round2, round3, SALE_STATUS, PURCHASE_STATUS, PRODUCT_CATEGORIES,
  updateCustomer, updateProduct, updateSupplier,
} from '../shared/domain.mjs';
import { TYPE_DEFS } from './xlsx.mjs';

function normalizeHeader(value) {
  return String(value ?? '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');
}

function get(row, names) {
  for (const name of names) {
    const key = normalizeHeader(name);
    if (row[key] !== undefined && row[key] !== '') return row[key];
  }
  return '';
}

function parseNumber(value, fallback = 0) {
  if (typeof value === 'number') return value;
  const text = String(value ?? '').replace(/[¥￥,\s]/g, '');
  if (!text) return fallback;
  const n = Number(text);
  return Number.isFinite(n) ? n : fallback;
}

function parseDate(value) {
  if (!value) return dateISO();
  if (typeof value === 'number' && value > 20000) {
    const d = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  const normalized = String(value).trim().replace(/[./]/g, '-');
  const parts = normalized.split('-');
  if (parts.length === 3) {
    const [y, m, d] = parts.map((x) => Number(x));
    if (y && m && d) return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  return normalized;
}

function isInactive(value) {
  const text = String(value ?? '').trim();
  return ['停用', '禁用', '否', '0', '不启用', '下架'].includes(text);
}

function findCustomer(state, value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  return state.customers.find((c) => c.code.toLowerCase() === text || c.name.toLowerCase() === text) || null;
}
function findSupplier(state, value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  return state.suppliers.find((s) => s.code.toLowerCase() === text || s.name.toLowerCase() === text) || null;
}
function findProduct(state, value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  return state.products.find((p) => p.code.toLowerCase() === text || p.name.toLowerCase() === text) || null;
}

function saleStatus(value) {
  const text = String(value ?? '').trim();
  if (!text) return 'pending';
  // 兼容旧模板里的状态名
  const legacy = { 采购中: 'processing', 待发货: 'processing', 处理中: 'processing' };
  if (legacy[text]) return legacy[text];
  if (text === '已发货') return 'shipped';
  if (['部分发货', '已发货（部分）', '已发货(部分)'].includes(text)) return 'partial';
  const entry = Object.entries(SALE_STATUS).find(([key, meta]) => key === text || meta.label === text);
  return entry ? entry[0] : null;
}
function purchaseStatus(value) {
  const text = String(value ?? '').trim();
  if (!text) return 'pending';
  if (['已下单', '供应商已发', '已发货', 'ordered', 'shipped'].includes(text)) return 'ordered';
  if (['已到货', '已收货', 'received'].includes(text)) return 'received';
  if (['已取消', 'cancelled', 'canceled'].includes(text)) return 'cancelled';
  if (['待下单', 'pending'].includes(text)) return 'pending';
  const entry = Object.entries(PURCHASE_STATUS).find(([key, meta]) => key === text || meta.label === text);
  return entry ? entry[0] : null;
}

function first(group, rowKey) {
  for (const row of group) {
    const value = get(row.values, rowKey);
    if (value !== '') return value;
  }
  return '';
}

export function importRows(state, type, rows, actor) {
  let next = state;
  let created = 0;
  let updated = 0;
  const errors = [];

  const fail = (rowNumber, message) => {
    if (errors.length < 100) errors.push({ row: rowNumber, message });
  };

  if (type === 'products') {
    for (const item of rows) {
      const row = item.values;
      const code = get(row, ['商品编码', '编码']).trim();
      const name = get(row, ['商品名称', '品名', '名称']).trim();
      const existing = code ? next.products.find((p) => p.code.toLowerCase() === code.toLowerCase()) : null;
      if (!name && !existing) { fail(item.rowNumber, '商品名称不能为空'); continue; }
      const supplierText = get(row, ['供应商编码', '供应商名称', '供应商']);
      const supplier = supplierText ? findSupplier(next, supplierText) : null;
      if (supplierText && !supplier) { fail(item.rowNumber, `供应商不存在：${supplierText}`); continue; }
      const categoryText = get(row, ['分类']);
      const category = PRODUCT_CATEGORIES.includes(categoryText) ? categoryText : existing?.category || '礼盒';
      const statusText = get(row, ['状态']);
      const active = statusText === '' ? (existing ? existing.active : true) : !isInactive(statusText);
      const payload = {
        code: code || existing?.code || '',
        name: name || existing?.name || '',
        category,
        spec: get(row, ['规格']) || existing?.spec || '',
        unit: get(row, ['单位']) || existing?.unit || '盒',
        supplierId: supplier?.id || existing?.supplierId || '',
        costPrice: get(row, ['成本价', '采购价']) !== '' ? parseNumber(get(row, ['成本价', '采购价'])) : existing?.costPrice ?? 0,
        salePrice: get(row, ['销售价', '售价']) !== '' ? parseNumber(get(row, ['销售价', '售价'])) : existing?.salePrice ?? 0,
        note: get(row, ['备注']) || existing?.note || '',
        active,
      };
      let result = existing ? updateProduct(next, existing.id, payload, actor) : addProduct(next, payload, actor);
      if (!result.ok) { fail(item.rowNumber, result.error); continue; }
      next = result.state;
      if (!existing && !active) {
        const createdProduct = next.products.find((p) => p.code.toLowerCase() === payload.code.toLowerCase()) || next.products.at(-1);
        if (createdProduct) {
          result = updateProduct(next, createdProduct.id, { ...payload, code: createdProduct.code, active: false }, actor);
          if (result.ok) next = result.state;
        }
      }
      if (existing) updated += 1; else created += 1;
    }
  } else if (type === 'suppliers' || type === 'customers') {
    const isSupplier = type === 'suppliers';
    const list = isSupplier ? next.suppliers : next.customers;
    for (const item of rows) {
      const row = item.values;
      const code = get(row, ['供应商编码', '客户编码', '编码']).trim();
      const name = get(row, [isSupplier ? '供应商名称' : '客户名称', '名称']).trim();
      const existing = code ? list.find((x) => x.code.toLowerCase() === code.toLowerCase()) : null;
      if (!name && !existing) { fail(item.rowNumber, `${isSupplier ? '供应商' : '客户'}名称不能为空`); continue; }
      const statusText = get(row, ['状态']);
      const active = statusText === '' ? (existing ? existing.active : true) : !isInactive(statusText);
      const textOr = (names, fallback) => String(get(row, names) ?? '').trim() || fallback;
      const numberOr = (names, fallback) => {
        const raw = get(row, names);
        return raw === '' ? fallback : parseNumber(raw, fallback);
      };
      const payload = {
        code: code || existing?.code || '',
        name: name || existing?.name || '',
        contact: get(row, ['联系人']) || existing?.contact || '',
        phone: get(row, ['电话', '手机', '联系电话']) || existing?.phone || '',
        address: get(row, [isSupplier ? '地址' : '收货地址', '地址']) || existing?.address || '',
        note: get(row, ['备注']) || existing?.note || '',
        settleType: textOr(['结算方式'], existing?.settleType || '现结'),
        active,
      };
      if (isSupplier) {
        payload.accountDays = Math.max(0, Math.floor(numberOr(['账期天数', '账期'], existing?.accountDays || 0)));
        payload.leadTime = textOr(['交期', '交货期'], existing?.leadTime || '');
      } else {
        payload.type = textOr(['客户类型', '类型'], existing?.type || '终端客户');
        payload.creditDays = Math.max(0, Math.floor(numberOr(['账期天数', '账期'], existing?.creditDays || 0)));
        payload.creditLimit = round2(Math.max(0, numberOr(['授信额度', '信用额度'], existing?.creditLimit || 0)));
        payload.discount = Math.min(100, Math.max(0, numberOr(['协议折扣', '折扣'], existing?.discount || 0)));
      }
      let result = isSupplier
        ? existing ? updateSupplier(next, existing.id, payload, actor) : addSupplier(next, payload, actor)
        : existing ? updateCustomer(next, existing.id, payload, actor) : addCustomer(next, payload, actor);
      if (!result.ok) { fail(item.rowNumber, result.error); continue; }
      next = result.state;
      if (!existing && !active) {
        const createdRow = (isSupplier ? next.suppliers : next.customers)
          .find((x) => x.code.toLowerCase() === payload.code.toLowerCase() || x.name === payload.name);
        if (createdRow) {
          result = isSupplier
            ? updateSupplier(next, createdRow.id, { ...payload, code: createdRow.code, active: false }, actor)
            : updateCustomer(next, createdRow.id, { ...payload, code: createdRow.code, active: false }, actor);
          if (result.ok) next = result.state;
        }
      }
      if (existing) updated += 1; else created += 1;
    }
  } else if (type === 'sales') {
    const groups = new Map();
    for (const item of rows) {
      const groupKey = get(item.values, ['销售单编号', '客户单号', '客户订单号', '销售单号', '订单号', '分组号', '分组', '订单分组']).trim() || `__single_${item.rowNumber}`;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(item);
    }
    for (const [groupKey, group] of groups) {
      const firstRow = group[0];
      const customerText = first(group, ['客户编码', '客户编号', '客户名称', '客户']);
      const customer = findCustomer(next, customerText);
      if (!customer) { fail(firstRow.rowNumber, `客户不存在：${customerText || '未填写'}`); continue; }
      const customerDiscount = Math.min(100, Math.max(0, Number(customer.discount || 0)));
      const statusText = first(group, ['状态']);
      const status = saleStatus(statusText);
      if (!status) { fail(firstRow.rowNumber, `销售状态不正确：${statusText}`); continue; }
      const lines = [];
      let lineError = '';
      for (const item of group) {
        const productText = get(item.values, ['商品编码', '商品名称', '编码', '品名']);
        const product = findProduct(next, productText);
        if (!product) { lineError = `商品不存在：${productText || '未填写'}`; break; }
        const qty = round3(parseNumber(get(item.values, ['数量']), 0));
        if (!(qty > 0)) { lineError = `商品 ${product.code} 数量必须大于 0`; break; }
        lines.push({
          productId: product.id,
          qty,
          price: get(item.values, ['单价', '销售价', '价格']) !== '' ? round2(parseNumber(get(item.values, ['单价', '销售价', '价格']), product.salePrice)) : round2(product.salePrice * (1 - customerDiscount / 100)),
        });
      }
      if (lineError) { fail(firstRow.rowNumber, lineError); continue; }
      const explicitNo = groupKey.startsWith('__single_') ? '' : groupKey;
      // 旧模板填的 XS 系统单号继续保留；其他值视为客户自己的订单号（客户单号）
      const looksLikeSystemNo = /^XS\d{8}-\d{3,}$/i.test(explicitNo);
      const result = createSale(next, {
        no: looksLikeSystemNo ? explicitNo : '',
        customerOrderNo: looksLikeSystemNo ? '' : explicitNo,
        customerId: customer.id,
        date: parseDate(first(group, ['日期', '下单日期'])),
        contact: first(group, ['联系人']),
        phone: first(group, ['电话', '手机']),
        address: first(group, ['收货地址', '地址']),
        note: first(group, ['备注']),
        freight: parseNumber(first(group, ['运费', '运费（客户承担）', '运费(客户承担)']), 0),
        freightCost: parseNumber(first(group, ['实付运费', '实付运费（选填）', '实付运费(选填)']), 0),
        received: parseNumber(first(group, ['已收款', '收款']), 0),
        status,
        shippingCompany: first(group, ['物流公司', '快递公司']),
        trackingNo: first(group, ['物流单号', '快递单号']),
        lines,
      }, actor);
      if (!result.ok) { fail(firstRow.rowNumber, result.error); continue; }
      next = result.state;
      created += 1;
    }
  } else if (type === 'purchases') {
    const groups = new Map();
    for (const item of rows) {
      const groupKey = get(item.values, ['采购单号', '分组号', '分组', '订单分组']).trim() || `__single_${item.rowNumber}`;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(item);
    }
    for (const [groupKey, group] of groups) {
      const firstRow = group[0];
      const supplierText = first(group, ['供应商编码', '供应商名称', '供应商']);
      const supplier = findSupplier(next, supplierText);
      if (!supplier) { fail(firstRow.rowNumber, `供应商不存在：${supplierText || '未填写'}`); continue; }
      const statusText = first(group, ['状态']);
      const status = purchaseStatus(statusText);
      if (!status) { fail(firstRow.rowNumber, `采购状态不正确：${statusText}`); continue; }
      const salesNo = first(group, ['关联销售单号', '关联销售单']);
      const linkedSale = salesNo ? next.sales.find((s) => s.no === salesNo) : null;
      if (salesNo && !linkedSale) { fail(firstRow.rowNumber, `关联销售单不存在：${salesNo}`); continue; }
      const lines = [];
      let lineError = '';
      for (const item of group) {
        const productText = get(item.values, ['商品编码', '商品名称', '编码', '品名']);
        const product = findProduct(next, productText);
        if (!product) { lineError = `商品不存在：${productText || '未填写'}`; break; }
        const qty = round3(parseNumber(get(item.values, ['数量']), 0));
        if (!(qty > 0)) { lineError = `商品 ${product.code} 数量必须大于 0`; break; }
        lines.push({
          productId: product.id,
          qty,
          cost: get(item.values, ['采购价', '成本价', '进价']) !== '' ? round2(parseNumber(get(item.values, ['采购价', '成本价', '进价']), product.costPrice)) : product.costPrice,
        });
      }
      if (lineError) { fail(firstRow.rowNumber, lineError); continue; }
      const explicitNo = groupKey.startsWith('__single_') ? '' : groupKey;
      const result = createPurchase(next, {
        no: explicitNo,
        supplierId: supplier.id,
        salesId: linkedSale?.id || '',
        date: parseDate(first(group, ['日期', '下单日期'])),
        expectedDate: first(group, ['预计到货', '到货日期']),
        freight: parseNumber(first(group, ['运费', '运费（我方承担）', '运费(我方承担)']), 0),
        paid: parseNumber(first(group, ['已付款', '付款']), 0),
        status,
        shippingCompany: first(group, ['物流公司', '快递公司']),
        trackingNo: first(group, ['物流单号', '快递单号']),
        note: first(group, ['备注']),
        lines,
      }, actor);
      if (!result.ok) { fail(firstRow.rowNumber, result.error); continue; }
      next = result.state;
      created += 1;
    }
  } else {
    return { ok: false, error: `不支持的导入类型：${type}`, result: null };
  }

  if (created + updated > 0) {
    appendAudit(next, actor, 'data.import', type, '', '', `Excel 导入${TYPE_DEFS[type]?.label || type}：新增/导入 ${created}，更新 ${updated}，失败 ${errors.length}`, { type, created, updated, failed: errors.length });
  }
  if (created + updated === 0) {
    return { ok: false, error: errors[0]?.message || '没有可导入的数据', state, result: { created, updated, failed: errors.length, errors } };
  }
  return { ok: true, state: next, result: { created, updated, failed: errors.length, errors } };
}
