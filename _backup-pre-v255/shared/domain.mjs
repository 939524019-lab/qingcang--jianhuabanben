/**
 * 轻仓礼盒 · 团队协作版业务逻辑
 * 轻资产模式：不管理仓库库存，围绕“客户订单 → 供应商采购 → 直发客户 → 收款”流转。
 * 所有写操作由服务端调用，保证三个人同时操作时不会互相覆盖。
 */

export const APP_VERSION = '2.54.0';
export const SCHEMA_VERSION = 3;
export const MAX_AUDIT = 5000;

/** 收款方式，用于流水记录 */
export const PAYMENT_METHODS = ['微信', '支付宝', '银行转账', '现金', '其他'];

/** 采购付款方式 */
export const PAYOUT_METHODS = PAYMENT_METHODS;

export const SALE_STATUS = {
  pending: { label: '待确认', tone: 'amber', next: ['processing', 'returned', 'cancelled'] },
  processing: { label: '处理中', tone: 'blue', next: ['shipped', 'returned', 'cancelled'] },
  shipped: { label: '已发货', tone: 'green', next: ['completed', 'returned'] },
  completed: { label: '已完成', tone: 'green', next: ['returned'] },
  returned: { label: '已退货', tone: 'gray', next: ['shipped'] },
  cancelled: { label: '已取消', tone: 'gray', next: [] },
};

/** 旧状态迁移：采购中/待发货 合并为「处理中」 */
export const LEGACY_SALE_STATUS = { purchasing: 'processing', ready: 'processing' };

export const PURCHASE_STATUS = {
  pending: { label: '待下单', tone: 'amber', next: ['ordered', 'cancelled'] },
  ordered: { label: '已下单', tone: 'blue', next: ['shipped', 'cancelled'] },
  shipped: { label: '已发货', tone: 'blue', next: ['received', 'cancelled'] },
  received: { label: '已到货', tone: 'green', next: [] },
  cancelled: { label: '已取消', tone: 'gray', next: [] },
};

export const PRODUCT_CATEGORIES = ['礼盒', '单品', '包装'];

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 规范化一条收款/付款流水。金额始终为正数。 */
function normalizePayment(raw, fallbackReceived = 0) {
  const amount = round2(Math.max(0, num(raw?.amount, 0)));
  return {
    id: text(raw?.id, 80) || newId('pay'),
    date: isDate(raw?.date) ? raw.date : dateISO(),
    amount,
    method: PAYMENT_METHODS.includes(raw?.method) ? raw.method : (text(raw?.method, 20) || '其他'),
    note: text(raw?.note, 200),
    by: text(raw?.by, 60),
    at: typeof raw?.at === 'string' ? raw.at : nowISO(),
  };
}

export function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round3(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

export function num(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.replace(/[,，\s¥￥]/g, '').trim();
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function text(value, max = 200) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max);
}

export function dateISO(value = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return dateISO(new Date());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const d = new Date(`${value}T00:00:00`);
  return !Number.isNaN(d.getTime()) && dateISO(d) === value;
}

export function nowISO() {
  return new Date().toISOString();
}

export function newId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function makeSettings(input = {}) {
  return {
    companyName: text(input.companyName, 60) || '我的礼盒工作室',
    phone: text(input.phone, 40),
    address: text(input.address, 120),
    printNote: text(input.printNote, 200) || '感谢信任，期待再次合作！',
    autoPurchase: input.autoPurchase !== false,
  };
}

export function createEmptyState() {
  const now = nowISO();
  return {
    version: SCHEMA_VERSION,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    settings: makeSettings(),
    users: [],
    suppliers: [],
    customers: [],
    products: [],
    sales: [],
    purchases: [],
    receipts: [],
    returnOrders: [],
    // 2.54.0 客户余额总账：现金退款支出单独记账，余额由单据派生
    refundPayouts: [],
    ledgerMigrated: false,
    ledgerMigratedAt: '',
    audit: [],
  };
}

function normalizeUser(raw) {
  return {
    id: text(raw?.id, 80) || newId('u'),
    username: text(raw?.username, 60).toLowerCase(),
    name: text(raw?.name, 60),
    role: raw?.role === 'admin' ? 'admin' : 'member',
    active: raw?.active !== false,
    passwordHash: text(raw?.passwordHash, 256),
    passwordSalt: text(raw?.passwordSalt, 128),
    createdAt: typeof raw?.createdAt === 'string' ? raw.createdAt : nowISO(),
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : nowISO(),
    lastLoginAt: typeof raw?.lastLoginAt === 'string' ? raw.lastLoginAt : '',
  };
}

export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return createEmptyState();
  const state = createEmptyState();
  state.revision = Math.max(0, Math.floor(num(raw.revision, 0)));
  state.createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : state.createdAt;
  state.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : state.updatedAt;
  state.settings = makeSettings(raw.settings || {});

  // 退货单：负数销售单，单独一张表，关联原销售单
  state.returnOrders = (Array.isArray(raw.returnOrders) ? raw.returnOrders : [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      id: text(r.id, 80) || newId('rt'),
      no: text(r.no, 40),
      date: isDate(r.date) ? r.date : dateISO(),
      originalSaleId: text(r.originalSaleId, 80),
      originalSaleNo: text(r.originalSaleNo, 40),
      customerId: text(r.customerId, 80),
      customerName: text(r.customerName, 120),
      items: (Array.isArray(r.items) ? r.items : []).map((i) => ({
        lineId: text(i.lineId, 80),
        code: text(i.code, 60),
        name: text(i.name, 120),
        qty: Math.max(0, Math.floor(num(i.qty, 0))),
        unitPrice: round2(num(i.unitPrice, 0)),
        amount: round2(num(i.amount, 0)),
      })),
      freight: round2(num(r.freight, 0)),
      amount: round2(num(r.amount, 0)),
      refundNo: text(r.refundNo, 40),
      refundShortfall: round2(Math.max(0, num(r.refundShortfall, 0))),
      reason: text(r.reason, 200),
      by: text(r.by, 60),
      at: typeof r.at === 'string' ? r.at : nowISO(),
    }));

  state.users = (Array.isArray(raw.users) ? raw.users : [])
    .filter((u) => u && typeof u === 'object')
    .map(normalizeUser)
    .filter((u) => u.username && u.name);

  for (const item of Array.isArray(raw.suppliers) ? raw.suppliers : []) {
    if (!item || typeof item !== 'object') continue;
    state.suppliers.push({
      id: text(item.id, 80) || newId('s'),
      code: text(item.code, 40),
      name: text(item.name, 120),
      contact: text(item.contact, 60),
      phone: text(item.phone, 40),
      address: text(item.address, 160),
      note: text(item.note, 300),
      refundCredit: round2(Math.max(0, num(item.refundCredit, 0))),
      active: item.active !== false,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }

  for (const item of Array.isArray(raw.customers) ? raw.customers : []) {
    if (!item || typeof item !== 'object') continue;
    state.customers.push({
      id: text(item.id, 80) || newId('c'),
      code: text(item.code, 40),
      name: text(item.name, 120),
      contact: text(item.contact, 60),
      phone: text(item.phone, 40),
      address: text(item.address, 160),
      note: text(item.note, 300),
      refundCredit: round2(Math.max(0, num(item.refundCredit, 0))),
      // 2.54.0 迁移时点余额，只作为历史快照展示，不参与实时余额计算
      openingBalance: round2(num(item.openingBalance, 0)),
      openingBalanceAt: typeof item.openingBalanceAt === 'string' ? item.openingBalanceAt : '',
      active: item.active !== false,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }

  for (const item of Array.isArray(raw.products) ? raw.products : []) {
    if (!item || typeof item !== 'object') continue;
    state.products.push({
      id: text(item.id, 80) || newId('p'),
      code: text(item.code, 60),
      name: text(item.name, 120),
      spec: text(item.spec, 100),
      unit: text(item.unit, 20) || '盒',
      category: PRODUCT_CATEGORIES.includes(item.category) ? item.category : '礼盒',
      supplierId: text(item.supplierId, 80),
      costPrice: round2(Math.max(0, num(item.costPrice, 0))),
      salePrice: round2(Math.max(0, num(item.salePrice, 0))),
      note: text(item.note, 300),
      refundCredit: round2(Math.max(0, num(item.refundCredit, 0))),
      active: item.active !== false,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }

  const supplierIds = new Set(state.suppliers.map((s) => s.id));
  const customerIds = new Set(state.customers.map((c) => c.id));
  const productById = new Map(state.products.map((p) => [p.id, p]));

  for (const item of Array.isArray(raw.sales) ? raw.sales : []) {
    if (!item || typeof item !== 'object') continue;
    const customer = state.customers.find((c) => c.id === item.customerId);
    const lines = (Array.isArray(item.lines) ? item.lines : [])
      .filter((line) => line && typeof line === 'object')
      .map((line) => {
        const product = productById.get(String(line.productId || ''));
        return {
          id: text(line.id, 80) || newId('sl'),
          productId: String(line.productId || ''),
          code: text(line.code ?? product?.code, 60),
          name: text(line.name ?? product?.name, 120),
          spec: text(line.spec ?? product?.spec, 100),
          unit: text(line.unit ?? product?.unit, 20),
          price: round2(num(line.price, product?.salePrice ?? 0)),
          qty: round3(num(line.qty, 0)),
          returnedQty: Math.max(0, Math.floor(num(line.returnedQty, 0))),
          amount: 0,
          unitCost: round2(num(line.unitCost, product?.costPrice ?? 0)),
          cost: 0,
        };
      });
    const payments = (Array.isArray(item.payments) ? item.payments : [])
      .filter((p) => p && typeof p === 'object' && num(p.amount, 0) > 0)
      .map((p) => normalizePayment(p));
    const legacyReceived = round2(Math.max(0, num(item.received, 0)));
    // 旧数据只有 received 没有流水：补一条「历史收款」，保证金额可追溯
    if (!payments.length && legacyReceived > 0) {
      payments.push(normalizePayment({
        amount: legacyReceived,
        date: isDate(item.date) ? item.date : dateISO(),
        method: '其他',
        note: '历史收款（升级前录入）',
        by: text(item.createdByName, 60),
        at: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      }));
    }
    state.sales.push({
      id: text(item.id, 80) || newId('so'),
      no: text(item.no, 40),
      date: isDate(item.date) ? item.date : dateISO(),
      customerId: text(item.customerId, 80),
      customerName: text(item.customerName ?? customer?.name, 120),
      contact: text(item.contact ?? customer?.contact, 60),
      phone: text(item.phone ?? customer?.phone, 40),
      address: text(item.address ?? customer?.address, 200),
      status: SALE_STATUS[LEGACY_SALE_STATUS[item.status] || item.status] ? (LEGACY_SALE_STATUS[item.status] || item.status) : 'pending',
      lines,
      goodsAmount: 0,
      freight: round2(Math.max(0, num(item.freight, 0))),
      freightCost: round2(Math.max(0, num(item.freightCost, 0))),
      totalQty: 0,
      totalAmount: 0,
      totalCost: 0,
      profit: 0,
      payments,
      received: round2(payments.reduce((sum, p) => sum + p.amount, 0)),
      note: text(item.note, 500),
      shippingCompany: text(item.shippingCompany, 60),
      trackingNo: text(item.trackingNo, 80),
      shippedAt: typeof item.shippedAt === 'string' ? item.shippedAt : '',
      completedAt: typeof item.completedAt === 'string' ? item.completedAt : '',
      cancelledAt: typeof item.cancelledAt === 'string' ? item.cancelledAt : '',
      cancelReason: text(item.cancelReason, 200),
      returnedAt: typeof item.returnedAt === 'string' ? item.returnedAt : '',
      returnReason: text(item.returnReason, 200),
      returns: (Array.isArray(item.returns) ? item.returns : []).filter((x) => x && typeof x === 'object').map((x) => ({
        id: text(x.id, 80) || newId('rt'),
        date: isDate(x.date) ? x.date : dateISO(),
        items: (Array.isArray(x.items) ? x.items : []).map((y) => ({
          lineId: text(y.lineId, 80),
          name: text(y.name, 120),
          qty: Math.max(0, Math.floor(num(y.qty, 0))),
          unitPrice: round2(num(y.unitPrice, 0)),
          amount: round2(num(y.amount, 0)),
        })),
        freight: round2(Math.max(0, num(x.freight, 0))),
        amount: round2(num(x.amount, 0)),
        reason: text(x.reason, 200),
        by: text(x.by, 60),
        at: typeof x.at === 'string' ? x.at : nowISO(),
        fullReturn: x.fullReturn === true,
        detachedAmount: round2(Math.max(0, num(x.detachedAmount, 0))),
        prevStatus: text(x.prevStatus, 20),
        refundNo: text(x.refundNo, 40),
        refundShortfall: round2(Math.max(0, num(x.refundShortfall, 0))),
        returnOrderId: text(x.returnOrderId, 80),
        refundIds: (Array.isArray(x.refundIds) ? x.refundIds : []).map((r) => ({
          no: text(r.no, 40),
          amount: round2(num(r.amount, 0)),
          refundId: text(r.refundId, 80),
          receiptId: text(r.receiptId, 80),
        })),
      })),
      returnedAmount: round2(Math.max(0, num(item.returnedAmount, 0))),
      createdBy: text(item.createdBy, 80),
      createdByName: text(item.createdByName, 60),
      updatedBy: text(item.updatedBy, 80),
      updatedByName: text(item.updatedByName, 60),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }

  for (const item of Array.isArray(raw.purchases) ? raw.purchases : []) {
    if (!item || typeof item !== 'object') continue;
    const supplier = state.suppliers.find((s) => s.id === item.supplierId);
    const lines = (Array.isArray(item.lines) ? item.lines : [])
      .filter((line) => line && typeof line === 'object')
      .map((line) => {
        const product = productById.get(String(line.productId || ''));
        return {
          productId: String(line.productId || ''),
          code: text(line.code ?? product?.code, 60),
          name: text(line.name ?? product?.name, 120),
          spec: text(line.spec ?? product?.spec, 100),
          unit: text(line.unit ?? product?.unit, 20),
          cost: round2(num(line.cost, product?.costPrice ?? 0)),
          qty: round3(num(line.qty, 0)),
          amount: 0,
        };
      });
    const payments = (Array.isArray(item.payments) ? item.payments : [])
      .filter((p) => p && typeof p === 'object' && num(p.amount, 0) > 0)
      .map((p) => normalizePayment(p));
    const legacyPaid = round2(Math.max(0, num(item.paid, 0)));
    if (!payments.length && legacyPaid > 0) {
      payments.push(normalizePayment({
        amount: legacyPaid,
        date: isDate(item.date) ? item.date : dateISO(),
        method: '其他',
        note: '历史付款（升级前录入）',
        by: text(item.createdByName, 60),
        at: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      }));
    }
    state.purchases.push({
      id: text(item.id, 80) || newId('po'),
      no: text(item.no, 40),
      date: isDate(item.date) ? item.date : dateISO(),
      supplierId: text(item.supplierId, 80),
      supplierName: text(item.supplierName ?? supplier?.name, 120),
      salesId: text(item.salesId, 80),
      salesNo: text(item.salesNo, 40),
      status: PURCHASE_STATUS[item.status] ? item.status : 'pending',
      lines,
      goodsAmount: 0,
      freight: round2(Math.max(0, num(item.freight, 0))),
      totalQty: 0,
      totalAmount: 0,
      payments,
      paid: round2(payments.reduce((sum, p) => sum + p.amount, 0)),
      expectedDate: isDate(item.expectedDate) ? item.expectedDate : '',
      shippingCompany: text(item.shippingCompany, 60),
      trackingNo: text(item.trackingNo, 80),
      note: text(item.note, 500),
      receivedAt: typeof item.receivedAt === 'string' ? item.receivedAt : '',
      cancelledAt: typeof item.cancelledAt === 'string' ? item.cancelledAt : '',
      cancelReason: text(item.cancelReason, 200),
      createdBy: text(item.createdBy, 80),
      createdByName: text(item.createdByName, 60),
      updatedBy: text(item.updatedBy, 80),
      updatedByName: text(item.updatedByName, 60),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }

  // ---------- 收款单（预收款/整笔到账归集）----------
  const saleById = new Map(state.sales.map((s) => [s.id, s]));
  const rawReceipts = Array.isArray(raw.receipts) ? raw.receipts : [];
  for (const item of rawReceipts) {
    if (!item || typeof item !== 'object') continue;
    const customer = state.customers.find((c) => c.id === item.customerId);
    const amount = round2(Math.max(0, num(item.amount, 0)));
    const allocations = (Array.isArray(item.allocations) ? item.allocations : [])
      .filter((a) => a && typeof a === 'object' && saleById.has(String(a.saleId || '')) && num(a.amount, 0) > 0)
      .map((a) => ({
        id: text(a.id, 80) || newId('ra'),
        saleId: String(a.saleId),
        saleNo: text(a.saleNo ?? saleById.get(String(a.saleId))?.no, 40),
        amount: round2(num(a.amount, 0)),
        at: typeof a.at === 'string' ? a.at : '',
        by: text(a.by, 60),
      }));
    const refunds = (Array.isArray(item.refunds) ? item.refunds : [])
      .filter((x) => x && typeof x === 'object' && num(x.amount, 0) > 0)
      .map((x) => ({
        id: text(x.id, 80) || newId('rf'),
        no: text(x.no, 40),
        date: isDate(x.date) ? x.date : dateISO(),
        amount: round2(num(x.amount, 0)),
        method: PAYMENT_METHODS.includes(x.method) ? x.method : (text(x.method, 20) || '其他'),
        note: text(x.note, 200),
        saleId: text(x.saleId, 80),
        saleNo: text(x.saleNo, 40),
        by: text(x.by, 60),
        at: typeof x.at === 'string' ? x.at : nowISO(),
      }));
    state.receipts.push({
      id: text(item.id, 80) || newId('rc'),
      no: text(item.no, 40),
      customerId: text(item.customerId, 80),
      customerName: text(item.customerName ?? customer?.name, 120),
      date: isDate(item.date) ? item.date : dateISO(),
      amount,
      method: PAYMENT_METHODS.includes(item.method) ? item.method : (text(item.method, 20) || '其他'),
      note: text(item.note, 300),
      allocations,
      refunds,
      cancelledAt: typeof item.cancelledAt === 'string' ? item.cancelledAt : '',
      cancelReason: text(item.cancelReason, 200),
      createdBy: text(item.createdBy, 80),
      createdByName: text(item.createdByName, 60),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowISO(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowISO(),
    });
  }
  // 迁移旧版 sale.payments：每笔转成一张收款单，保证金额可追溯
  const allocatedPaymentIds = new Set();
  for (const r of state.receipts) for (const a of r.allocations) if (a.id) allocatedPaymentIds.add(a.id);
  for (const sale of state.sales) {
    for (const payment of sale.payments || []) {
      if (allocatedPaymentIds.has(payment.id)) continue;
      const amount = round2(Math.max(0, num(payment.amount, 0)));
      if (!(amount > 0)) continue;
      state.receipts.push({
        id: newId('rc'),
        no: generateDocumentNo(state, 'receipt', payment.date),
        customerId: sale.customerId,
        customerName: sale.customerName,
        date: isDate(payment.date) ? payment.date : sale.date,
        amount,
        method: PAYMENT_METHODS.includes(payment.method) ? payment.method : '其他',
        note: text(payment.note, 300) || '历史收款（升级前录入）',
        allocations: [{ id: payment.id, saleId: sale.id, saleNo: sale.no, amount, at: typeof payment.at === 'string' ? payment.at : nowISO(), by: text(payment.by, 60) || sale.createdByName }],
        cancelledAt: '',
        cancelReason: '',
        createdBy: sale.createdBy,
        createdByName: text(payment.by, 60) || sale.createdByName,
        createdAt: typeof payment.at === 'string' ? payment.at : sale.createdAt,
        updatedAt: nowISO(),
      });
      allocatedPaymentIds.add(payment.id);
    }
  }

  // ---------- 现金退款支出（2.54.0 余额总账）----------
  state.refundPayouts = (Array.isArray(raw.refundPayouts) ? raw.refundPayouts : [])
    .filter((x) => x && typeof x === 'object' && num(x.amount, 0) > 0)
    .map((x) => {
      const customer = state.customers.find((c) => c.id === x.customerId);
      return {
        id: text(x.id, 80) || newId('rp'),
        no: text(x.no, 40),
        customerId: text(x.customerId, 80),
        customerName: text(x.customerName ?? customer?.name, 120),
        date: isDate(x.date) ? x.date : dateISO(),
        amount: round2(num(x.amount, 0)),
        method: PAYMENT_METHODS.includes(x.method) ? x.method : (text(x.method, 20) || '其他'),
        note: text(x.note, 200),
        saleId: text(x.saleId, 80),
        saleNo: text(x.saleNo, 40),
        // payRefundCredit 结清旧「应退挂账」时，同时冲减旧字段，撤销支出时再补回
        legacyCredit: round2(Math.max(0, num(x.legacyCredit, 0))),
        by: text(x.by, 60),
        at: typeof x.at === 'string' ? x.at : nowISO(),
      };
    });
  state.ledgerMigrated = raw.ledgerMigrated === true;
  state.ledgerMigratedAt = typeof raw.ledgerMigratedAt === 'string' ? raw.ledgerMigratedAt : '';

  for (const item of Array.isArray(raw.audit) ? raw.audit : []) {
    if (!item || typeof item !== 'object') continue;
    state.audit.push({
      id: text(item.id, 80) || newId('a'),
      at: typeof item.at === 'string' ? item.at : nowISO(),
      userId: text(item.userId, 80),
      userName: text(item.userName, 60),
      action: text(item.action, 60),
      targetType: text(item.targetType, 40),
      targetId: text(item.targetId, 80),
      targetNo: text(item.targetNo, 80),
      summary: text(item.summary, 300),
      detail: item.detail && typeof item.detail === 'object' ? item.detail : null,
    });
  }
  state.audit = state.audit.slice(-MAX_AUDIT);

  // 引用不存在的供应商时保留空值，避免静默删数据。
  for (const p of state.products) if (p.supplierId && !supplierIds.has(p.supplierId)) p.supplierId = '';
  for (const s of state.sales) if (s.customerId && !customerIds.has(s.customerId)) s.customerId = '';

  recalcAll(state);
  return state;
}

export function validateState(state) {
  const errors = [];
  if (!state || typeof state !== 'object') return ['数据格式不正确'];
  for (const key of ['users', 'suppliers', 'customers', 'products', 'sales', 'purchases', 'audit']) {
    if (!Array.isArray(state[key])) errors.push(`数据缺少 ${key}`);
  }
  if (errors.length) return errors;

  const userIds = new Set();
  const usernames = new Set();
  for (const u of state.users) {
    if (u.id && userIds.has(u.id)) errors.push(`成员 ID 重复：${u.username}`);
    userIds.add(u.id);
    if (!u.username) errors.push('账号用户名不能为空');
    if (!u.name) errors.push(`账号 ${u.username} 缺少姓名`);
    if (usernames.has(u.username)) errors.push(`用户名重复：${u.username}`);
    usernames.add(u.username);
    if (!['admin', 'member'].includes(u.role)) errors.push(`账号角色不正确：${u.username}`);
    if (!u.passwordHash || !u.passwordSalt) errors.push(`账号 ${u.username} 缺少密码信息`);
  }

  const supplierCodes = new Set();
  const supplierIds = new Set();
  for (const s of state.suppliers) {
    if (supplierIds.has(s.id)) errors.push(`供应商 ID 重复：${s.code}`);
    supplierIds.add(s.id);
    if (!s.code) errors.push('供应商编码不能为空');
    if (!s.name) errors.push('供应商名称不能为空');
    const key = s.code.toLowerCase();
    if (supplierCodes.has(key)) errors.push(`供应商编码重复：${s.code}`);
    supplierCodes.add(key);
  }

  const customerCodes = new Set();
  const customerIds = new Set();
  for (const c of state.customers) {
    if (customerIds.has(c.id)) errors.push(`客户 ID 重复：${c.code}`);
    customerIds.add(c.id);
    if (!c.code) errors.push('客户编码不能为空');
    if (!c.name) errors.push('客户名称不能为空');
    const key = c.code.toLowerCase();
    if (customerCodes.has(key)) errors.push(`客户编码重复：${c.code}`);
    customerCodes.add(key);
  }

  const productCodes = new Set();
  const productIds = new Set();
  for (const p of state.products) {
    if (!p.code) errors.push('商品编码不能为空');
    if (!p.name) errors.push('商品名称不能为空');
    if (productIds.has(p.id)) errors.push(`商品 ID 重复：${p.code}`);
    const key = p.code.toLowerCase();
    if (productCodes.has(key)) errors.push(`商品编码重复：${p.code}`);
    productCodes.add(key);
    productIds.add(p.id);
    if (p.supplierId && !supplierIds.has(p.supplierId)) errors.push(`商品 ${p.code} 的供应商不存在`);
    if (p.costPrice < 0 || p.salePrice < 0) errors.push(`商品价格不能为负数：${p.code}`);
  }

  const documentNos = new Set();
  const saleIds = new Set();
  for (const sale of state.sales) {
    if (!sale.no) errors.push('销售单编号不能为空');
    if (documentNos.has(sale.no)) errors.push(`单号重复：${sale.no}`);
    documentNos.add(sale.no);
    if (saleIds.has(sale.id)) errors.push(`销售单 ID 重复：${sale.no}`);
    saleIds.add(sale.id);
    if (!sale.customerId || !customerIds.has(sale.customerId)) errors.push(`销售单 ${sale.no} 的客户不存在`);
    if (!SALE_STATUS[sale.status]) errors.push(`销售单状态不正确：${sale.no}`);
    if (!sale.lines.length) errors.push(`销售单没有商品：${sale.no}`);
    const used = new Set();
    for (const line of sale.lines) {
      if (!productIds.has(line.productId)) errors.push(`销售单 ${sale.no} 的商品不存在：${line.code}`);
      if (used.has(line.productId)) errors.push(`销售单 ${sale.no} 商品重复：${line.code}`);
      used.add(line.productId);
      if (!(line.qty > 0)) errors.push(`销售单 ${sale.no} 的数量必须大于 0`);
      if (line.price < 0) errors.push(`销售单 ${sale.no} 的价格不能为负数`);
    }
    if (sale.received < 0) errors.push(`销售单 ${sale.no} 的收款不能为负数`);
    if (sale.freight < 0) errors.push(`销售单 ${sale.no} 的运费不能为负数`);
    if (sale.freightCost < 0) errors.push(`销售单 ${sale.no} 的实付运费不能为负数`);
    if (sale.received > sale.totalAmount + 0.005) errors.push(`销售单 ${sale.no} 的收款 ${sale.received} 超过订单金额 ${sale.totalAmount}`);
    for (const payment of sale.payments || []) {
      if (!(payment.amount > 0)) errors.push(`销售单 ${sale.no} 存在金额无效的收款记录`);
      if (!isDate(payment.date)) errors.push(`销售单 ${sale.no} 有收款记录日期不正确`);
    }
  }

  for (const po of state.purchases) {
    if (!po.no) errors.push('采购单编号不能为空');
    if (documentNos.has(po.no)) errors.push(`单号重复：${po.no}`);
    documentNos.add(po.no);
    if (!po.supplierId || !supplierIds.has(po.supplierId)) errors.push(`采购单 ${po.no} 的供应商不存在`);
    if (!PURCHASE_STATUS[po.status]) errors.push(`采购单状态不正确：${po.no}`);
    if (!po.lines.length) errors.push(`采购单没有商品：${po.no}`);
    const used = new Set();
    for (const line of po.lines) {
      if (!productIds.has(line.productId)) errors.push(`采购单 ${po.no} 的商品不存在：${line.code}`);
      if (used.has(line.productId)) errors.push(`采购单 ${po.no} 商品重复：${line.code}`);
      used.add(line.productId);
      if (!(line.qty > 0)) errors.push(`采购单 ${po.no} 的数量必须大于 0`);
      if (line.cost < 0) errors.push(`采购单 ${po.no} 的成本不能为负数`);
    }
    if (po.freight < 0) errors.push(`采购单 ${po.no} 的运费不能为负数`);
  }

  const receiptNos = new Set();
  for (const receipt of state.receipts || []) {
    if (!receipt.no) errors.push('收款单编号不能为空');
    if (receiptNos.has(receipt.no)) errors.push(`收款单号重复：${receipt.no}`);
    receiptNos.add(receipt.no);
    if (!receipt.customerId || !customerIds.has(receipt.customerId)) errors.push(`收款单 ${receipt.no} 的客户不存在`);
    if (!(receipt.amount > 0)) errors.push(`收款单 ${receipt.no} 的金额必须大于 0`);
    if (!isDate(receipt.date)) errors.push(`收款单 ${receipt.no} 的日期不正确`);
    // 已作废的收款单不再参与账务，其历史核销允许指向已删除的销售单
    if (receipt.cancelledAt) continue;
    const allocated = round2((receipt.allocations || []).reduce((sum, a) => sum + num(a.amount, 0), 0));
    const refunded = round2((receipt.refunds || []).reduce((sum, r) => sum + num(r.amount, 0), 0));
    if (allocated > receipt.amount + 0.005) errors.push(`收款单 ${receipt.no} 核销金额超过收款金额`);
    if (allocated + refunded > receipt.amount + 0.005) errors.push(`收款单 ${receipt.no} 核销加退款超过收款金额`);
    for (const refund of receipt.refunds || []) {
      if (!(refund.amount > 0)) errors.push(`收款单 ${receipt.no} 的退款金额必须大于 0`);
      if (!isDate(refund.date)) errors.push(`收款单 ${receipt.no} 的退款日期不正确`);
    }
    for (const alloc of receipt.allocations || []) {
      if (!saleIds.has(alloc.saleId)) errors.push(`收款单 ${receipt.no} 核销的销售单不存在：${alloc.saleNo || alloc.saleId}`);
      if (!(alloc.amount > 0)) errors.push(`收款单 ${receipt.no} 的核销金额必须大于 0`);
    }
  }

  // 现金退款支出（余额总账）
  const payoutNos = new Set();
  for (const payout of state.refundPayouts || []) {
    if (payout.no) {
      if (payoutNos.has(payout.no)) errors.push(`现金退款单号重复：${payout.no}`);
      payoutNos.add(payout.no);
    }
    if (!payout.customerId || !customerIds.has(payout.customerId)) errors.push(`现金退款 ${payout.no || payout.id} 的客户不存在`);
    if (!(payout.amount > 0)) errors.push(`现金退款 ${payout.no || payout.id} 的金额必须大于 0`);
    if (!isDate(payout.date)) errors.push(`现金退款 ${payout.no || payout.id} 的日期不正确`);
  }

  return [...new Set(errors)];
}

export function recalcAll(state) {
  const productById = new Map((state.products || []).map((p) => [p.id, p]));
  // 收款总额由收款单的核销明细汇总，sale.payments 只是给界面看的镜像
  const receiptPayments = new Map();
  for (const receipt of state.receipts || []) {
    if (receipt.cancelledAt) continue;
    for (const alloc of receipt.allocations || []) {
      const amount = round2(num(alloc.amount, 0));
      if (!(amount > 0)) continue;
      if (!alloc.id) alloc.id = newId('ra');
      if (!receiptPayments.has(alloc.saleId)) receiptPayments.set(alloc.saleId, []);
      receiptPayments.get(alloc.saleId).push({
        id: alloc.id,
        receiptId: receipt.id,
        receiptNo: receipt.no,
        date: receipt.date,
        amount,
        method: receipt.method,
        note: receipt.note,
        by: receipt.createdByName,
        at: receipt.createdAt,
      });
    }
  }
  for (const sale of state.sales || []) {
    for (const line of sale.lines || []) {
      const product = productById.get(line.productId);
      if (product) {
        if (!line.code) line.code = product.code;
        if (!line.name) line.name = product.name;
        if (!line.spec) line.spec = product.spec;
        if (!line.unit) line.unit = product.unit;
      }
      line.price = round2(num(line.price, 0));
      line.qty = round3(num(line.qty, 0));
      line.amount = round2(line.qty * line.price);
      line.unitCost = round2(num(line.unitCost, product?.costPrice ?? 0));
      line.cost = round2(line.qty * line.unitCost);
    }
    sale.totalQty = round3((sale.lines || []).reduce((sum, line) => sum + line.qty, 0));
    sale.goodsAmount = round2((sale.lines || []).reduce((sum, line) => sum + line.amount, 0));
    sale.freight = round2(Math.max(0, num(sale.freight, 0)));
    sale.freightCost = round2(Math.max(0, num(sale.freightCost, 0)));
    // 销售运费由客户承担：freight 计入订单金额（应收）；freightCost 是我们实际付给物流的钱，计入成本
    sale.totalAmount = round2(sale.goodsAmount + sale.freight);
    sale.totalCost = round2((sale.lines || []).reduce((sum, line) => sum + line.cost, 0) + sale.freightCost);
    sale.returnedCost = round2((sale.lines || []).reduce((sum, line) => sum + num(line.unitCost, 0) * num(line.returnedQty, 0), 0));
    sale.returnedGoodsAmount = round2((sale.returns || []).reduce((sum, r) => sum + (r.items || []).reduce((x, i) => x + num(i.amount, 0), 0), 0));
    // 运费由客户承担、我们不垫付：毛利只算货品，运费收入与运费支出都不进毛利
    sale.profit = round2(sale.goodsAmount - sale.returnedGoodsAmount - (sale.totalCost - sale.returnedCost - sale.freightCost));
    // 部分退货后：净额 = 原金额 − 已退金额，净成本按退回数量扣减，报表用净额
    sale.netAmount = round2(sale.totalAmount - num(sale.returnedAmount, 0));
    sale.netCost = round2(sale.totalCost - sale.returnedCost);
    sale.netProfit = round2(sale.goodsAmount - sale.returnedGoodsAmount - (sale.netCost - sale.freightCost));
    sale.payments = receiptPayments.get(sale.id) || [];
    // 收款总额始终由收款单核销明细汇总，避免覆盖式修改导致账实不符
    sale.received = round2(sale.payments.reduce((sum, p) => sum + num(p.amount, 0), 0));
  }
  for (const po of state.purchases || []) {
    for (const line of po.lines || []) {
      const product = productById.get(line.productId);
      if (product) {
        if (!line.code) line.code = product.code;
        if (!line.name) line.name = product.name;
        if (!line.spec) line.spec = product.spec;
        if (!line.unit) line.unit = product.unit;
      }
      line.cost = round2(num(line.cost, 0));
      line.qty = round3(num(line.qty, 0));
      line.amount = round2(line.qty * line.cost);
    }
    po.totalQty = round3((po.lines || []).reduce((sum, line) => sum + line.qty, 0));
    po.goodsAmount = round2((po.lines || []).reduce((sum, line) => sum + line.amount, 0));
    po.freight = round2(Math.max(0, num(po.freight, 0)));
    // 采购运费由我方承担：计入采购总成本（应付供应商/物流）
    po.totalAmount = round2(po.goodsAmount + po.freight);
    if (!Array.isArray(po.payments)) po.payments = [];
    po.paid = round2(po.payments.reduce((sum, p) => sum + num(p.amount, 0), 0));
  }
  return state;
}

function fail(error, extra = {}) {
  return { ok: false, error, ...extra };
}

function finalize(state, actor, action, targetType, targetId, targetNo, summary, detail = null) {
  recalcAll(state);
  const errors = validateState(state);
  if (errors.length) return fail(errors[0], { errors });
  state.updatedAt = nowISO();
  appendAudit(state, actor, action, targetType, targetId, targetNo, summary, detail);
  return { ok: true, state };
}

export function appendAudit(state, actor, action, targetType, targetId, targetNo, summary, detail = null) {
  if (!actor) return;
  state.audit.push({
    id: newId('a'),
    at: nowISO(),
    userId: actor.id || '',
    userName: actor.name || actor.username || '未知成员',
    action: text(action, 60),
    targetType: text(targetType, 40),
    targetId: text(targetId, 80),
    targetNo: text(targetNo, 80),
    summary: text(summary, 300),
    detail: detail && typeof detail === 'object' ? detail : null,
  });
  if (state.audit.length > MAX_AUDIT) state.audit = state.audit.slice(-MAX_AUDIT);
}

export function generateDocumentNo(state, type, date = dateISO()) {
  const d = isDate(date) ? date : dateISO();
  const prefix = type === 'purchase' ? 'CG' : type === 'receipt' ? 'SK' : type === 'return' ? 'TH' : 'XS';
  const list = type === 'purchase' ? state.purchases || [] : type === 'receipt' ? state.receipts || [] : type === 'return' ? state.returnOrders || [] : state.sales || [];
  const compact = d.replaceAll('-', '');
  let max = 0;
  const re = new RegExp(`^${prefix}${compact}-(\\d+)$`);
  for (const doc of list) {
    const match = re.exec(doc.no || '');
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${compact}-${String(max + 1).padStart(3, '0')}`;
}

export function nextCode(list, prefix, width = 3) {
  let max = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`, 'i');
  for (const item of list || []) {
    const match = re.exec(item.code || '');
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${String(max + 1).padStart(width, '0')}`;
}

export function paymentStatus(total, received) {
  const t = round2(Math.max(0, num(total, 0)));
  const r = round2(Math.min(t, Math.max(0, num(received, 0))));
  if (t <= 0 || r >= t) return { key: 'paid', label: '已收款', tone: 'green', unpaid: 0 };
  if (r > 0) return { key: 'partial', label: '部分收款', tone: 'amber', unpaid: round2(t - r) };
  return { key: 'unpaid', label: '未收款', tone: 'red', unpaid: t };
}

export function purchasePaymentStatus(total, paid) {
  const t = round2(Math.max(0, num(total, 0)));
  const p = round2(Math.min(t, Math.max(0, num(paid, 0))));
  if (t <= 0 || p >= t) return { key: 'paid', label: '已付清', tone: 'green', unpaid: 0 };
  if (p > 0) return { key: 'partial', label: '部分付款', tone: 'amber', unpaid: round2(t - p) };
  return { key: 'unpaid', label: '未付款', tone: 'red', unpaid: t };
}

function actorName(actor) {
  return actor?.name || actor?.username || '未知成员';
}

/* ---------------- 商品 / 供应商 / 客户 ---------------- */
export function addProduct(state, input, actor) {
  const next = clone(state);
  const code = text(input.code, 60) || nextCode(next.products, 'SP');
  const name = text(input.name, 120);
  if (!name) return fail('请填写商品名称');
  if (next.products.some((p) => p.code.toLowerCase() === code.toLowerCase())) return fail(`商品编码「${code}」已存在`);
  if (input.supplierId && !next.suppliers.some((s) => s.id === input.supplierId)) return fail('所选供应商不存在');
  const product = {
    id: newId('p'),
    code,
    name,
    spec: text(input.spec, 100),
    unit: text(input.unit, 20) || '盒',
    category: PRODUCT_CATEGORIES.includes(input.category) ? input.category : '礼盒',
    supplierId: text(input.supplierId, 80),
    costPrice: round2(Math.max(0, num(input.costPrice, 0))),
    salePrice: round2(Math.max(0, num(input.salePrice, 0))),
    note: text(input.note, 300),
    active: true,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.products.push(product);
  return finalize(next, actor, 'product.create', 'product', product.id, product.code, `新增商品「${product.name}」`);
}

export function updateProduct(state, id, input, actor) {
  const next = clone(state);
  const product = next.products.find((p) => p.id === id);
  if (!product) return fail('商品不存在');
  const code = text(input.code, 60);
  const name = text(input.name, 120);
  if (!code) return fail('请填写商品编码');
  if (!name) return fail('请填写商品名称');
  if (next.products.some((p) => p.id !== id && p.code.toLowerCase() === code.toLowerCase())) return fail(`商品编码「${code}」已存在`);
  if (input.supplierId && !next.suppliers.some((s) => s.id === input.supplierId)) return fail('所选供应商不存在');
  product.code = code;
  product.name = name;
  product.spec = text(input.spec, 100);
  product.unit = text(input.unit, 20) || '盒';
  product.category = PRODUCT_CATEGORIES.includes(input.category) ? input.category : product.category;
  product.supplierId = text(input.supplierId, 80);
  product.costPrice = round2(Math.max(0, num(input.costPrice, 0)));
  product.salePrice = round2(Math.max(0, num(input.salePrice, 0)));
  product.note = text(input.note, 300);
  if (typeof input.active === 'boolean') product.active = input.active;
  product.updatedAt = nowISO();
  return finalize(next, actor, 'product.update', 'product', product.id, product.code, `修改商品「${product.name}」`);
}

export function toggleProduct(state, id, actor) {
  const next = clone(state);
  const product = next.products.find((p) => p.id === id);
  if (!product) return fail('商品不存在');
  product.active = !product.active;
  product.updatedAt = nowISO();
  return finalize(next, actor, 'product.toggle', 'product', product.id, product.code, `${product.active ? '启用' : '停用'}商品「${product.name}」`);
}

export function deleteProduct(state, id, actor) {
  const next = clone(state);
  const product = next.products.find((p) => p.id === id);
  if (!product) return fail('商品不存在');
  if (next.sales.some((s) => s.lines.some((l) => l.productId === id))
    || next.purchases.some((p) => p.lines.some((l) => l.productId === id))) {
    return fail('该商品已有销售或采购记录，不能删除，建议停用');
  }
  next.products = next.products.filter((p) => p.id !== id);
  return finalize(next, actor, 'product.delete', 'product', id, product.code, `删除商品「${product.name}」`);
}

export function addSupplier(state, input, actor) {
  const next = clone(state);
  const code = text(input.code, 40) || nextCode(next.suppliers, 'S');
  const name = text(input.name, 120);
  if (!name) return fail('请填写供应商名称');
  if (next.suppliers.some((s) => s.code.toLowerCase() === code.toLowerCase())) return fail(`供应商编码「${code}」已存在`);
  const row = {
    id: newId('s'), code, name,
    contact: text(input.contact, 60),
    phone: text(input.phone, 40),
    address: text(input.address, 160),
    note: text(input.note, 300),
    active: true,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.suppliers.push(row);
  return finalize(next, actor, 'supplier.create', 'supplier', row.id, row.code, `新增供应商「${row.name}」`);
}

export function updateSupplier(state, id, input, actor) {
  const next = clone(state);
  const row = next.suppliers.find((s) => s.id === id);
  if (!row) return fail('供应商不存在');
  const code = text(input.code, 40);
  const name = text(input.name, 120);
  if (!code || !name) return fail('供应商编码和名称不能为空');
  if (next.suppliers.some((s) => s.id !== id && s.code.toLowerCase() === code.toLowerCase())) return fail(`供应商编码「${code}」已存在`);
  row.code = code;
  row.name = name;
  row.contact = text(input.contact, 60);
  row.phone = text(input.phone, 40);
  row.address = text(input.address, 160);
  row.note = text(input.note, 300);
  if (typeof input.active === 'boolean') row.active = input.active;
  row.updatedAt = nowISO();
  return finalize(next, actor, 'supplier.update', 'supplier', row.id, row.code, `修改供应商「${row.name}」`);
}

export function toggleSupplier(state, id, actor) {
  const next = clone(state);
  const row = next.suppliers.find((s) => s.id === id);
  if (!row) return fail('供应商不存在');
  row.active = !row.active;
  row.updatedAt = nowISO();
  return finalize(next, actor, 'supplier.toggle', 'supplier', row.id, row.code, `${row.active ? '启用' : '停用'}供应商「${row.name}」`);
}

export function deleteSupplier(state, id, actor) {
  const next = clone(state);
  const row = next.suppliers.find((s) => s.id === id);
  if (!row) return fail('供应商不存在');
  if (next.products.some((p) => p.supplierId === id) || next.purchases.some((p) => p.supplierId === id)) {
    return fail('该供应商已关联商品或采购单，不能删除，建议停用');
  }
  next.suppliers = next.suppliers.filter((s) => s.id !== id);
  return finalize(next, actor, 'supplier.delete', 'supplier', id, row.code, `删除供应商「${row.name}」`);
}

export function addCustomer(state, input, actor) {
  const next = clone(state);
  const code = text(input.code, 40) || nextCode(next.customers, 'C');
  const name = text(input.name, 120);
  if (!name) return fail('请填写客户名称');
  if (next.customers.some((c) => c.code.toLowerCase() === code.toLowerCase())) return fail(`客户编码「${code}」已存在`);
  const row = {
    id: newId('c'), code, name,
    contact: text(input.contact, 60),
    phone: text(input.phone, 40),
    address: text(input.address, 160),
    note: text(input.note, 300),
    active: true,
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.customers.push(row);
  return finalize(next, actor, 'customer.create', 'customer', row.id, row.code, `新增客户「${row.name}」`);
}

export function updateCustomer(state, id, input, actor) {
  const next = clone(state);
  const row = next.customers.find((c) => c.id === id);
  if (!row) return fail('客户不存在');
  const code = text(input.code, 40);
  const name = text(input.name, 120);
  if (!code || !name) return fail('客户编码和名称不能为空');
  if (next.customers.some((c) => c.id !== id && c.code.toLowerCase() === code.toLowerCase())) return fail(`客户编码「${code}」已存在`);
  row.code = code;
  row.name = name;
  row.contact = text(input.contact, 60);
  row.phone = text(input.phone, 40);
  row.address = text(input.address, 160);
  row.note = text(input.note, 300);
  if (typeof input.active === 'boolean') row.active = input.active;
  row.updatedAt = nowISO();
  return finalize(next, actor, 'customer.update', 'customer', row.id, row.code, `修改客户「${row.name}」`);
}

export function toggleCustomer(state, id, actor) {
  const next = clone(state);
  const row = next.customers.find((c) => c.id === id);
  if (!row) return fail('客户不存在');
  row.active = !row.active;
  row.updatedAt = nowISO();
  return finalize(next, actor, 'customer.toggle', 'customer', row.id, row.code, `${row.active ? '启用' : '停用'}客户「${row.name}」`);
}

export function deleteCustomer(state, id, actor) {
  const next = clone(state);
  const row = next.customers.find((c) => c.id === id);
  if (!row) return fail('客户不存在');
  if (next.sales.some((s) => s.customerId === id)) return fail('该客户已有销售单，不能删除，建议停用');
  const hasMoney = (next.receipts || []).some((r) => r.customerId === id)
    || (next.returnOrders || []).some((r) => r.customerId === id)
    || (next.refundPayouts || []).some((r) => r.customerId === id);
  if (hasMoney || Math.abs(customerBalance(next, id)) > 0.005) return fail('该客户还有收款/退货/退款记录或余额，不能删除，建议停用');
  next.customers = next.customers.filter((c) => c.id !== id);
  return finalize(next, actor, 'customer.delete', 'customer', id, row.code, `删除客户「${row.name}」`);
}

/* ---------------- 销售单 ---------------- */
function normalizeSaleLines(state, lines) {
  const result = [];
  const used = new Set();
  for (const line of Array.isArray(lines) ? lines : []) {
    const product = state.products.find((p) => p.id === line.productId)
      || state.products.find((p) => p.code.toLowerCase() === text(line.code, 60).toLowerCase())
      || state.products.find((p) => p.name.toLowerCase() === text(line.name, 120).toLowerCase());
    if (!product) return { error: `找不到商品：${line.code || line.name || '未选择商品'}` };
    if (!product.active) return { error: `商品「${product.name}」已停用` };
    // 同一商品重复填写时自动合并数量，不再报错
    if (used.has(product.id)) {
      const existing = result.find((x) => x.productId === product.id);
      const extraQty = round3(num(line.qty, 0));
      if (!(extraQty > 0)) return { error: `商品「${product.name}」的数量必须大于 0` };
      existing.qty = round3(existing.qty + extraQty);
      existing.amount = round2(existing.qty * existing.price);
      existing.cost = round2(existing.qty * existing.unitCost);
      continue;
    }
    used.add(product.id);
    const qty = round3(num(line.qty, 0));
    const price = round2(num(line.price, product.salePrice));
    if (!(qty > 0)) return { error: `商品「${product.name}」的数量必须大于 0` };
    if (price < 0) return { error: `商品「${product.name}」的价格不能为负数` };
    result.push({
      id: newId('sl'),
      productId: product.id,
      code: product.code,
      name: product.name,
      spec: product.spec,
      unit: product.unit,
      price,
      qty,
      returnedQty: 0,
      amount: round2(qty * price),
      unitCost: round2(product.costPrice),
      cost: round2(qty * product.costPrice),
    });
  }
  return { lines: result };
}

function normalizePurchaseLines(state, lines) {
  const result = [];
  const used = new Set();
  for (const line of Array.isArray(lines) ? lines : []) {
    const product = state.products.find((p) => p.id === line.productId)
      || state.products.find((p) => p.code.toLowerCase() === text(line.code, 60).toLowerCase());
    if (!product) return { error: `找不到商品：${line.code || line.name || '未选择商品'}` };
    if (!product.active) return { error: `商品「${product.name}」已停用` };
    if (used.has(product.id)) return { error: `商品「${product.name}」重复，请合并数量` };
    used.add(product.id);
    const qty = round3(num(line.qty, 0));
    const cost = round2(num(line.cost, product.costPrice));
    if (!(qty > 0)) return { error: `商品「${product.name}」的数量必须大于 0` };
    if (cost < 0) return { error: `商品「${product.name}」的成本不能为负数` };
    result.push({
      productId: product.id,
      code: product.code,
      name: product.name,
      spec: product.spec,
      unit: product.unit,
      cost,
      qty,
      amount: round2(qty * cost),
    });
  }
  return { lines: result };
}

function customerSnapshot(state, customerId) {
  const customer = state.customers.find((c) => c.id === customerId);
  if (!customer) return null;
  return {
    customerId: customer.id,
    customerName: customer.name,
    contact: customer.contact,
    phone: customer.phone,
    address: customer.address,
  };
}

export function createSale(state, input, actor) {
  const next = clone(state);
  const snapshot = customerSnapshot(next, input.customerId);
  if (!snapshot) return fail('请选择客户');
  if (!snapshot.customerName) return fail('客户名称不能为空');
  if (!next.customers.find((c) => c.id === input.customerId)?.active) return fail('该客户已停用');
  const normalized = normalizeSaleLines(next, input.lines);
  if (normalized.error) return fail(normalized.error);
  if (!normalized.lines.length) return fail('请至少添加一个商品');
  const date = isDate(input.date) ? input.date : dateISO();
  let no = text(input.no, 40) || generateDocumentNo(next, 'sale', date);
  if (next.sales.some((s) => s.no === no)) return fail(`销售单号「${no}」已存在，请刷新`);
  const requestedStatus = SALE_STATUS[input.status] ? input.status : 'pending';
  const sale = {
    id: newId('so'),
    no,
    date,
    ...snapshot,
    contact: text(input.contact, 60) || snapshot.contact,
    phone: text(input.phone, 40) || snapshot.phone,
    address: text(input.address, 200) || snapshot.address,
    status: requestedStatus,
    lines: normalized.lines,
    goodsAmount: 0,
    freight: round2(Math.max(0, num(input.freight, 0))),
    freightCost: round2(Math.max(0, num(input.freightCost, 0))),
    totalQty: 0,
    totalAmount: 0,
    totalCost: 0,
    profit: 0,
    payments: [],
    received: 0,
    note: text(input.note, 500),
    shippingCompany: text(input.shippingCompany, 60),
    trackingNo: text(input.trackingNo, 80),
    shippedAt: ['shipped', 'completed'].includes(requestedStatus) ? nowISO() : '',
    completedAt: requestedStatus === 'completed' ? nowISO() : '',
    cancelledAt: requestedStatus === 'cancelled' ? nowISO() : '',
    cancelReason: text(input.cancelReason, 200),
    returnedAt: '',
    returnReason: '',
    returns: [],
    returnedAmount: 0,
    createdBy: actor.id,
    createdByName: actorName(actor),
    updatedBy: actor.id,
    updatedByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.sales.push(sale);
  recalcAll(next);
  const autoPo = autoPurchaseForSale(next, sale, actor);
  // 兼容旧客户端：仍接受开单时的 received（不再校验、不再强制核销到本单），
  // 记成一张普通收款单，超出订单金额的部分自动留作客户余额。
  // 2.54.0 的新界面不再传这个字段，余额由总账派生。
  const initialReceived = round2(Math.max(0, num(input.received, 0)));
  if (initialReceived > 0) {
    const applied = round2(Math.min(initialReceived, num(sale.totalAmount, 0)));
    const paid = pushReceipt(next, {
      customerId: sale.customerId,
      amount: initialReceived,
      date,
      method: text(input.paymentMethod, 20) || '其他',
      note: text(input.paymentNote, 200) || '开单时录入（兼容旧版首款）',
      allocations: applied > 0.005 ? [{ saleId: sale.id, amount: applied }] : [],
    }, actor);
    if (!paid.ok) return paid;
  }
  return finalize(next, actor, 'sale.create', 'sale', sale.id, sale.no,
    `新建销售单 ${sale.no} · ${sale.customerName} · ${sale.totalAmount} 元${autoPo ? `（已自动生成采购单 ${autoPo.no}）` : ''}`);
}

export function updateSale(state, id, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (input.expectedUpdatedAt && input.expectedUpdatedAt !== sale.updatedAt) {
    return fail('这张单刚被其他人修改过，请刷新后再改，避免覆盖对方的修改');
  }
  if (input.customerId) {
    const snapshot = customerSnapshot(next, input.customerId);
    if (!snapshot) return fail('客户不存在');
    Object.assign(sale, snapshot);
  }
  if (Array.isArray(input.lines)) {
    if (!['pending', 'processing'].includes(sale.status)) return fail('已发货或已完成的销售单不能修改商品明细');
    const normalized = normalizeSaleLines(next, input.lines);
    if (normalized.error) return fail(normalized.error);
    if (!normalized.lines.length) return fail('请至少添加一个商品');
    sale.lines = normalized.lines;
  }
  if (input.date && isDate(input.date)) sale.date = input.date;
  if (input.contact !== undefined) sale.contact = text(input.contact, 60);
  if (input.phone !== undefined) sale.phone = text(input.phone, 40);
  if (input.address !== undefined) sale.address = text(input.address, 200);
  if (input.note !== undefined) sale.note = text(input.note, 500);
  if (input.freight !== undefined) sale.freight = round2(Math.max(0, num(input.freight, 0)));
  if (input.freightCost !== undefined) sale.freightCost = round2(Math.max(0, num(input.freightCost, 0)));
  if (input.shippingCompany !== undefined) sale.shippingCompany = text(input.shippingCompany, 60);
  if (input.trackingNo !== undefined) sale.trackingNo = text(input.trackingNo, 80);
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  if (sale.received > sale.totalAmount + 0.005) {
    return fail(`订单金额改为 ${sale.totalAmount} 元，但已收款 ${sale.received} 元，请先调整收款流水`);
  }
  const editNote = actor.id !== sale.createdBy && sale.createdBy
    ? `（${actorName(actor)} 修改了 ${sale.createdByName || '他人'} 创建的单据）` : '';
  return finalize(next, actor, 'sale.update', 'sale', sale.id, sale.no, `修改销售单 ${sale.no}${editNote}`, { received: sale.received, totalAmount: sale.totalAmount });
}

/**
 * 单独修改运费：不受「已完成/已发货」限制，方便后期和物流核对后改。
 * 销售运费由客户承担，改大改小都会影响订单金额和待收；若已收款超过新金额则拒绝。
 */
export function updateSaleFreight(state, id, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的销售单不能修改运费');
  const freight = round2(Math.max(0, num(input.freight, sale.freight)));
  const freightCost = round2(Math.max(0, num(input.freightCost, sale.freightCost)));
  const oldFreight = sale.freight;
  const oldFreightCost = sale.freightCost;
  sale.freight = freight;
  sale.freightCost = freightCost;
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  if (sale.received > sale.totalAmount + 0.005) {
    return fail(`改后订单金额为 ${sale.totalAmount} 元，但已收款 ${sale.received} 元，请先处理收款再改运费`);
  }
  return finalize(
    next, actor, 'sale.freight', 'sale', sale.id, sale.no,
    `修改销售单 ${sale.no} 运费：${oldFreight} → ${freight} 元（实付 ${oldFreightCost} → ${freightCost}）`,
    { oldFreight, freight, oldFreightCost, freightCost, totalAmount: sale.totalAmount },
  );
}

export function changeSaleStatus(state, id, status, actor, extra = {}, options = {}) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  const current = SALE_STATUS[sale.status];
  if (!current) return fail('销售单状态异常');
  // options.skipFlow：批量改状态允许跨状态（如待确认直接发货），但仍禁止取消/退货
  if (!options.skipFlow && !current.next.includes(status)) return fail(`不能从「${current.label}」变为「${SALE_STATUS[status]?.label || status}」`);
  if (status === 'cancelled' && ['shipped', 'completed'].includes(sale.status)) return fail('已发货的订单不能直接取消，请先与客户确认');
  if (status === 'shipped') {
    sale.shippingCompany = text(extra.shippingCompany ?? sale.shippingCompany, 60);
    sale.trackingNo = text(extra.trackingNo ?? sale.trackingNo, 80);
    sale.shippedAt = nowISO();
  }
  if (status === 'completed') sale.completedAt = nowISO();
  let movedToAdvance = 0;
  let returnedValue = 0;
  let reverseInfo = { reversed: 0, reallocated: 0 };
  if (status === 'cancelled') {
    sale.cancelledAt = nowISO();
    sale.cancelReason = text(extra.reason, 200);
    // 已收款不悬空：解除核销，款项留在收款单里成为客户预收余额
    movedToAdvance = detachSaleAllocations(next, sale.id);
  }
  if (status === 'returned') {
    if (['cancelled', 'returned'].includes(sale.status)) return fail('已取消或已退货的订单不能再退货');
    const returnDate = isDate(extra.returnDate) ? extra.returnDate
      : (isDate(extra.refundDate) ? extra.refundDate : dateISO());
    sale.returnedAt = nowISO();
    sale.returnReason = text(extra.reason, 200);
    // 解除核销只影响单据展示的「已收」，不改变客户余额（余额由收款/退货/销售单据派生）
    movedToAdvance = detachSaleAllocations(next, sale.id);
    // 2.54.0：整单退货只增加客户余额，不再自动发现金、不生成 TK 退款单
    const remainingItems = sale.lines
      .map((line) => ({
        lineId: line.id,
        name: line.name,
        qty: Math.max(0, num(line.qty, 0) - num(line.returnedQty, 0)),
        unitPrice: num(line.price, 0),
        amount: round2(Math.max(0, num(line.qty, 0) - num(line.returnedQty, 0)) * num(line.price, 0)),
      }))
      .filter((item) => item.qty > 0);
    for (const line of sale.lines) line.returnedQty = num(line.qty, 0);
    if (!Array.isArray(sale.returns)) sale.returns = [];
    const prevFreight = round2((sale.returns || []).reduce((sum, r) => sum + num(r.freight, 0), 0));
    const remainingFreight = remainingItems.length
      ? round2(Math.max(0, num(sale.freight, 0) - prevFreight))
      : 0;
    const remainingGoods = round2(remainingItems.reduce((sum, i) => sum + num(i.amount, 0), 0));
    returnedValue = round2(remainingGoods + remainingFreight);
    const record = {
      id: newId('rt'),
      date: returnDate,
      items: remainingItems,
      freight: remainingFreight,
      amount: returnedValue,
      detachedAmount: movedToAdvance,
      prevStatus: sale.status,
      reason: text(extra.reason, 200),
      by: actorName(actor),
      at: nowISO(),
      fullReturn: true,
      refundNo: '',
      refundIds: [],
    };
    sale.returns.push(record);
    sale.returnedAmount = round2(num(sale.returnedAmount, 0) + returnedValue);
    // 整单退货：生成负数退货单，关联原销售单
    if (remainingItems.length) {
      const returnOrder = pushReturnOrder(next, sale, {
        items: remainingItems,
        goodsAmount: remainingGoods,
        freight: remainingFreight,
        reason: text(extra.reason, 200) || '整单退货',
        date: returnDate,
      }, actor);
      record.returnOrderId = returnOrder.id;
    }
  }
  if (status === 'shipped' && sale.status === 'returned') {
    // 撤销退货：冲回退货入账（删除整单退货记录与负数退货单），再尽量重新核销
    sale.returnedAt = '';
    sale.returnReason = '';
    reverseInfo = reverseFullReturn(next, sale, actor);
  }
  const oldLabel = current.label;
  sale.status = status;
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  const balanceNow = customerBalance(next, sale.customerId);
  let summary;
  if (status === 'returned') {
    summary = `销售单 ${sale.no}：${oldLabel} → 已退货，退货入账 ${returnedValue} 元${movedToAdvance > 0 ? `（原已收 ${movedToAdvance} 元转为客户余额）` : ''}，客户余额 ${balanceNow} 元`;
  } else if (status === 'shipped' && oldLabel === '已退货') {
    summary = `销售单 ${sale.no}：撤销退货，冲回退货入账 ${reverseInfo.reversed} 元${reverseInfo.reallocated > 0 ? `，重新核销 ${reverseInfo.reallocated} 元` : ''}，客户余额 ${balanceNow} 元`;
  } else if (movedToAdvance > 0) {
    summary = `销售单 ${sale.no}：${oldLabel} → 已取消，已收 ${movedToAdvance} 元转为客户预收余额`;
  } else {
    summary = `销售单 ${sale.no}：${oldLabel} → ${SALE_STATUS[status].label}`;
  }
  return finalize(next, actor, 'sale.status', 'sale', sale.id, sale.no, summary, {
    from: current.label,
    to: SALE_STATUS[status].label,
    movedToAdvance,
    returned: returnedValue,
    reversed: reverseInfo.reversed,
    balanceAfter: balanceNow,
  });
}

/** 收款单可用余额 = 金额 - 已核销 - 已退款 */
function receiptNetRemaining(receipt) {
  const allocated = (receipt.allocations || []).reduce((sum, a) => sum + num(a.amount, 0), 0);
  const refunded = (receipt.refunds || []).reduce((sum, r) => sum + num(r.amount, 0), 0);
  return round2(num(receipt.amount, 0) - allocated - refunded);
}

/** 已发货满 3 天自动确认收货（闭环）；返回变更数量 */
export function autoCompleteShipped(state, now = Date.now()) {
  const limit = 3 * 24 * 60 * 60 * 1000;
  let changed = 0;
  for (const sale of state.sales || []) {
    if (sale.status !== 'shipped') continue;
    const shippedAt = Date.parse(sale.shippedAt || '');
    if (!Number.isFinite(shippedAt)) continue;
    if (now - shippedAt < limit) continue;
    sale.status = 'completed';
    sale.completedAt = nowISO();
    sale.updatedAt = nowISO();
    sale.updatedByName = '系统自动';
    if (!Array.isArray(state.audit)) state.audit = [];
    state.audit.push({
      id: newId('a'), at: nowISO(), action: 'sale.autoComplete', entity: 'sale', entityId: sale.id, entityNo: sale.no,
      by: 'system', byName: '系统自动', summary: `销售单 ${sale.no} 发货满 3 天，自动确认收货完成`,
    });
    changed += 1;
  }
  if (changed) recalcAll(state);
  return changed;
}

/* ---------------- 客户余额总账（2.54.0） ---------------- */

/**
 * 旧数据兼容：v2.43 之前退货只写内联记录（sale.returns / returnedAmount），没有独立退货单。
 * 这里把「没有退货单覆盖」的退货金额折算出来，避免迁移后历史退货被漏算、余额偏高。
 * - 已整单退货（status=returned）：应冲减整单金额，缺多少退货单就补多少；
 * - 部分退货：按 sale.returnedAmount 与已有退货单的差额补足。
 */
function legacyReturnAmount(sale, returnOrders) {
  const orderReturned = round2((returnOrders || [])
    .filter((r) => r.originalSaleId === sale.id)
    .reduce((sum, r) => sum + Math.abs(num(r.amount, 0)), 0));
  if (sale.status === 'returned') return round2(Math.max(0, num(sale.totalAmount, 0) - orderReturned));
  return round2(Math.max(0, num(sale.returnedAmount, 0) - orderReturned));
}

/**
 * 客户余额分项：
 * 余额 = Σ收款 + Σ退货 − Σ销售毛额 − Σ现金退款（旧退款记录 + 新 refundPayouts）
 * 正数 = 客户预收；负数 = 客户欠款。
 * openingBalance 只是迁移时点的历史快照，不参与实时计算，避免和单据重复记账。
 */
export function customerBalanceDetail(state, customerId) {
  const customer = (state.customers || []).find((c) => c.id === customerId) || null;
  const sales = (state.sales || []).filter((s) => s.customerId === customerId && s.status !== 'cancelled');
  const receipts = (state.receipts || []).filter((r) => r.customerId === customerId && !r.cancelledAt);
  const returns = (state.returnOrders || []).filter((r) => {
    if (r.customerId !== customerId) return false;
    const sale = (state.sales || []).find((s) => s.id === r.originalSaleId);
    // 原销售单已取消/不存在时退货单不再计入，避免重复冲减
    return !sale || sale.status !== 'cancelled';
  });
  const payouts = (state.refundPayouts || []).filter((x) => x.customerId === customerId);
  const sum = (rows, fn) => round2(rows.reduce((acc, row) => acc + fn(row), 0));
  const receiptsAmount = sum(receipts, (r) => num(r.amount, 0));
  let returnsAmount = sum(returns, (r) => Math.abs(num(r.amount, 0)));
  // 旧版内联退货没有独立退货单，按 sale.returnedAmount / 状态折算补足
  for (const sale of sales) returnsAmount = round2(returnsAmount + legacyReturnAmount(sale, returns));
  const salesAmount = sum(sales, (s) => num(s.totalAmount, 0));
  // 旧版退款记录（挂在收款单下）只读保留，仍按现金退款扣减；新退款记在 refundPayouts
  const legacyRefunds = sum(receipts, (r) => (r.refunds || []).reduce((x, y) => x + num(y.amount, 0), 0));
  const payoutAmount = sum(payouts, (p) => num(p.amount, 0));
  const refunds = round2(legacyRefunds + payoutAmount);
  return {
    customerId,
    customerName: customer?.name || '',
    openingBalance: round2(num(customer?.openingBalance, 0)),
    openingBalanceAt: customer?.openingBalanceAt || '',
    receipts: receiptsAmount,
    returns: returnsAmount,
    sales: salesAmount,
    legacyRefunds,
    payouts: payoutAmount,
    refunds,
    balance: round2(receiptsAmount + returnsAmount - salesAmount - refunds),
    counts: {
      sales: sales.length,
      receipts: receipts.length,
      returns: returns.length,
      payouts: payouts.length,
    },
  };
}

/** 客户余额（正=预收，负=欠款） */
export function customerBalance(state, customerId) {
  return customerBalanceDetail(state, customerId).balance;
}

/** 所有客户的余额列表，首页/客户列表 KPI 用 */
export function customerBalances(state) {
  return (state.customers || []).map((customer) => {
    const detail = customerBalanceDetail(state, customer.id);
    return {
      customerId: customer.id,
      code: customer.code,
      name: customer.name,
      active: customer.active !== false,
      ...detail,
    };
  });
}

/** 客户余额流水：按业务日期从早到晚，带每笔变动后的余额 */
export function customerBalanceEntries(state, customerId) {
  const detail = customerBalanceDetail(state, customerId);
  const entries = [];
  const saleRows = (state.sales || []).filter((s) => s.customerId === customerId && s.status !== 'cancelled');
  const receiptRows = (state.receipts || []).filter((r) => r.customerId === customerId && !r.cancelledAt);
  const returnRows = (state.returnOrders || []).filter((r) => {
    if (r.customerId !== customerId) return false;
    const sale = (state.sales || []).find((s) => s.id === r.originalSaleId);
    return !sale || sale.status !== 'cancelled';
  });
  const payoutRows = (state.refundPayouts || []).filter((x) => x.customerId === customerId);

  for (const sale of saleRows) {
    entries.push({
      id: sale.id, kind: 'sale', type: '销售开单', date: sale.date, at: sale.createdAt,
      no: sale.no, amount: -round2(num(sale.totalAmount, 0)), by: sale.createdByName, note: sale.note || '',
    });
    // 旧版内联退货补一条流水，保证流水合计与余额一致
    const legacyReturn = legacyReturnAmount(sale, returnRows);
    if (legacyReturn > 0.005) {
      const rec = [...(sale.returns || [])].reverse()[0] || null;
      entries.push({
        id: `legacy-return-${sale.id}`, kind: 'return', type: '退货（历史）',
        date: rec?.date || sale.date, at: rec?.at || sale.createdAt,
        no: rec?.refundNo || '', amount: legacyReturn, by: rec?.by || '',
        note: rec?.reason || '历史内联退货', saleNo: sale.no,
      });
    }
  }
  for (const receipt of receiptRows) {
    entries.push({
      id: receipt.id, kind: 'receipt', type: '收款', date: receipt.date, at: receipt.createdAt,
      no: receipt.no, amount: round2(num(receipt.amount, 0)), method: receipt.method,
      by: receipt.createdByName, note: receipt.note || '',
    });
    for (const refund of receipt.refunds || []) {
      entries.push({
        id: refund.id, kind: 'refund', type: '现金退款', date: refund.date, at: refund.at,
        no: refund.no, amount: -round2(num(refund.amount, 0)), method: refund.method,
        by: refund.by, note: refund.note || '', saleNo: refund.saleNo || '',
      });
    }
  }
  for (const ret of returnRows) {
    entries.push({
      id: ret.id, kind: 'return', type: '退货', date: ret.date, at: ret.at,
      no: ret.no, amount: round2(Math.abs(num(ret.amount, 0))), by: ret.by,
      note: ret.reason || '', saleNo: ret.originalSaleNo || '',
    });
  }
  for (const payout of payoutRows) {
    entries.push({
      id: payout.id, kind: 'payout', type: '现金退款', date: payout.date, at: payout.at,
      no: payout.no, amount: -round2(num(payout.amount, 0)), method: payout.method,
      by: payout.by, note: payout.note || '', saleNo: payout.saleNo || '',
    });
  }

  const KIND_ORDER = { receipt: 0, sale: 1, return: 2, payout: 3, refund: 4 };
  const sortKey = (entry) => `${entry.date}|${entry.at || entry.date}|${KIND_ORDER[entry.kind] ?? 9}|${entry.no || ''}`;
  entries.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  let running = 0;
  for (const entry of entries) {
    running = round2(running + entry.amount);
    entry.balanceAfter = running;
  }
  return { balance: detail.balance, openingBalance: detail.openingBalance, entries };
}

/**
 * 客户余额总账迁移：把历史单据折算成每个客户的期初余额快照，幂等。
 * 迁移不改变现有余额（余额始终由单据派生），只写 openingBalance/ledgerMigrated 作为基线。
 * 入参应为 normalizeState 后的 state（迁移脚本先 normalize 再调用）。
 */
export function migrateToBalanceState(state, actor) {
  if (state.ledgerMigrated) {
    const rows = customerBalances(state);
    return {
      ok: true,
      state,
      changed: 0,
      total: round2(rows.reduce((sum, row) => sum + row.balance, 0)),
      rows,
    };
  }
  const next = clone(state);
  if (!Array.isArray(next.refundPayouts)) next.refundPayouts = [];
  const at = nowISO();
  const rows = [];
  let total = 0;
  for (const customer of next.customers || []) {
    const detail = customerBalanceDetail(next, customer.id);
    customer.openingBalance = detail.balance;
    customer.openingBalanceAt = at;
    customer.updatedAt = at;
    total = round2(total + detail.balance);
    rows.push({ customerId: customer.id, code: customer.code, name: customer.name, ...detail });
  }
  next.ledgerMigrated = true;
  next.ledgerMigratedAt = at;
  next.version = SCHEMA_VERSION;
  recalcAll(next);
  const result = finalize(
    next, actor, 'data.migrateBalance', 'settings', '', '',
    `客户余额总账迁移：${rows.length} 个客户，余额合计 ${total} 元`,
    { total, count: rows.length, at },
  );
  return { ...result, changed: rows.length, total, rows };
}

/** 客户往来账：余额、余额流水 + 兼容旧界面的聚合字段 */
export function customerLedger(state, customerId) {
  const detail = customerBalanceDetail(state, customerId);
  const ledger = customerBalanceEntries(state, customerId);
  const sales = (state.sales || []).filter((s) => s.customerId === customerId && s.status !== 'cancelled');
  const active = sales.filter((s) => s.status !== 'returned');
  const receipts = (state.receipts || []).filter((r) => r.customerId === customerId && !r.cancelledAt);
  const returns = (state.returnOrders || []).filter((r) => r.customerId === customerId);
  const sum = (rows, fn) => round2(rows.reduce((acc, row) => acc + fn(row), 0));
  return {
    customerId,
    // 新口径：客户余额总账
    balance: detail.balance,
    prepaid: round2(Math.max(0, detail.balance)),
    owed: round2(Math.max(0, -detail.balance)),
    balanceDetail: detail,
    openingBalance: detail.openingBalance,
    entries: ledger.entries,
    // 兼容旧字段
    salesCount: active.length,
    salesAmount: sum(active, (s) => num(s.netAmount, s.totalAmount)),
    unpaid: sum(active, (s) => Math.max(0, num(s.netAmount, s.totalAmount) - num(s.received, 0))),
    returnedCount: returns.length,
    returnedAmount: detail.returns,
    receivedAmount: detail.receipts,
    refundedAmount: detail.refunds,
    refundCredit: round2(Math.max(0, num((state.customers || []).find((x) => x.id === customerId)?.refundCredit, 0))),
    advance: sum(receipts, (r) => {
      const allocated = (r.allocations || []).reduce((x, y) => x + num(y.amount, 0), 0);
      const refunded = (r.refunds || []).reduce((x, y) => x + num(y.amount, 0), 0);
      return Math.max(0, num(r.amount, 0) - allocated - refunded);
    }),
  };
}

/** 生成现金退款支出单号：XJ + 年月 + 序号（按月递增） */
function generatePayoutNo(state, date) {
  const compact = (isDate(date) ? date : dateISO()).replaceAll('-', '').slice(0, 6);
  let max = 0;
  const re = new RegExp(`^XJ${compact}-(\\d+)$`);
  for (const payout of state.refundPayouts || []) {
    const match = re.exec(payout.no || '');
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `XJ${compact}-${String(max + 1).padStart(3, '0')}`;
}

/**
 * 内部：记录一笔「现金退款支出」，直接减少客户余额。
 * 与旧版退款不同，这里不动收款单，也不生成 TK 退款单。
 */
function pushCustomerPayout(next, customer, amount, meta, actor) {
  if (!Array.isArray(next.refundPayouts)) next.refundPayouts = [];
  const balance = customerBalance(next, customer.id);
  if (amount > balance + 0.005) {
    return { ok: false, error: `客户当前余额为 ${balance} 元，不能现金退款 ${amount} 元` };
  }
  const date = isDate(meta.date) ? meta.date : dateISO();
  const payout = {
    id: newId('rp'),
    no: generatePayoutNo(next, date),
    customerId: customer.id,
    customerName: customer.name,
    date,
    amount: round2(amount),
    method: PAYMENT_METHODS.includes(meta.method) ? meta.method : (text(meta.method, 20) || '其他'),
    note: text(meta.note, 200),
    saleId: text(meta.saleId, 80),
    saleNo: text(meta.saleNo, 40),
    legacyCredit: round2(Math.max(0, num(meta.legacyCredit, 0))),
    by: actorName(actor),
    at: nowISO(),
  };
  next.refundPayouts.push(payout);
  return { ok: true, payout, balanceBefore: balance, balanceAfter: round2(balance - amount) };
}

/**
 * 2.54.0 现金退款：把客户余额退给客户，单独记录 refundPayouts，余额相应减少。
 * 不再限制「只能退未核销的预收」，而是按客户余额总账判断，退货形成的正余额也能直接退。
 */
export function refundPrepayment(state, input, actor) {
  const next = clone(state);
  const customer = next.customers.find((c) => c.id === input.customerId);
  if (!customer) return fail('客户不存在');
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('退款金额必须大于 0');
  if (!isDate(input.date)) return fail('请选择退款日期');
  const method = PAYMENT_METHODS.includes(input.method) ? input.method : (text(input.method, 20) || '其他');
  const note = text(input.note, 200);
  // 可选的关联销售单（退货退款时用），只用于追溯，不影响余额计算
  let linkedSale = null;
  if (input.saleId) {
    linkedSale = next.sales.find((s) => s.id === input.saleId && s.customerId === customer.id);
    if (!linkedSale) return fail('关联的销售单不存在或不属于该客户');
  }
  const push = pushCustomerPayout(next, customer, amount, {
    date: input.date, method, note,
    saleId: linkedSale?.id || '', saleNo: linkedSale?.no || '',
  }, actor);
  if (!push.ok) return fail(push.error);
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.refund', 'customer', customer.id, customer.name,
    `现金退款 ${amount} 元给 ${customer.name}（${method}，客户余额 ${push.balanceBefore} → ${push.balanceAfter}）`,
    { amount, method, balanceBefore: push.balanceBefore, balanceAfter: push.balanceAfter, payoutNo: push.payout.no, saleNo: push.payout.saleNo },
  );
}

/** 撤销一笔现金退款支出：金额回到客户余额（旧应退挂账同步补回） */
export function voidCustomerPayout(state, payoutId, actor) {
  const next = clone(state);
  const payout = (next.refundPayouts || []).find((x) => x.id === payoutId);
  if (!payout) return fail('现金退款记录不存在');
  const balanceBefore = customerBalance(next, payout.customerId);
  next.refundPayouts = next.refundPayouts.filter((x) => x.id !== payoutId);
  if (payout.legacyCredit > 0) {
    const customer = next.customers.find((c) => c.id === payout.customerId);
    if (customer) {
      customer.refundCredit = round2(num(customer.refundCredit, 0) + payout.legacyCredit);
      customer.updatedAt = nowISO();
    }
  }
  recalcAll(next);
  const balanceAfter = customerBalance(next, payout.customerId);
  return finalize(
    next, actor, 'customer.payout.void', 'customer', payout.customerId, payout.customerName,
    `撤销现金退款 ${payout.no} ${payout.amount} 元（${payout.customerName}），客户余额 ${balanceBefore} → ${balanceAfter}`,
    { amount: payout.amount, payoutNo: payout.no, balanceBefore, balanceAfter },
  );
}

/** 销售单自动生成采购单（只记成本与数量），已有未取消采购单时跳过 */
function autoPurchaseForSale(next, sale, actor) {
  if (next.settings?.autoPurchase === false) return null;
  if (!sale.lines?.length) return null;
  if ((next.purchases || []).some((p) => p.salesId === sale.id && p.status !== 'cancelled')) return null;
  let supplier = next.suppliers.find((s) => s.code === 'AUTO');
  if (!supplier) {
    supplier = {
      id: newId('s'), code: 'AUTO', name: '自动采购', contact: '', phone: '', address: '',
      note: '销售单自动生成采购单时使用', active: true, createdAt: nowISO(), updatedAt: nowISO(),
    };
    next.suppliers.push(supplier);
  }
  const normalized = normalizePurchaseLines(next, sale.lines.map((l) => ({
    productId: l.productId, cost: l.unitCost, qty: l.qty,
  })));
  if (normalized.error || !normalized.lines.length) return null;
  const purchase = {
    id: newId('po'),
    no: generateDocumentNo(next, 'purchase', sale.date),
    date: sale.date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    salesId: sale.id,
    salesNo: sale.no,
    status: 'pending',
    lines: normalized.lines,
    goodsAmount: 0,
    freight: 0,
    totalQty: 0,
    totalAmount: 0,
    payments: [],
    paid: 0,
    expectedDate: '',
    shippingCompany: '',
    trackingNo: '',
    note: `由销售单 ${sale.no} 自动生成`,
    receivedAt: '',
    cancelledAt: '',
    cancelReason: '',
    createdBy: actor.id,
    createdByName: actorName(actor),
    updatedBy: actor.id,
    updatedByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.purchases.push(purchase);
  recalcAll(next);
  return purchase;
}

/** 生成一张负数退货单（独立表，关联原销售单） */
function pushReturnOrder(state, sale, { items, goodsAmount, freight = 0, refundNo = '', refundShortfall = 0, reason = '', date }, actor) {
  const day = isDate(date) ? date : dateISO();
  const order = {
    id: newId('rt'),
    no: generateDocumentNo(state, 'return', day),
    date: day,
    originalSaleId: sale.id,
    originalSaleNo: sale.no,
    customerId: sale.customerId,
    customerName: sale.customerName,
    items: (items || []).map((i) => ({
      lineId: i.lineId || '',
      code: i.code || '',
      name: i.name || '',
      qty: Math.max(0, Math.floor(num(i.qty, 0))),
      unitPrice: round2(num(i.unitPrice, i.price ?? 0)),
      amount: round2(num(i.amount, 0)),
    })),
    freight: round2(freight),
    amount: -round2(num(goodsAmount, 0) + num(freight, 0)),
    refundNo: text(refundNo, 40),
    refundShortfall: round2(Math.max(0, num(refundShortfall, 0))),
    reason: text(reason, 200),
    by: actorName(actor),
    at: nowISO(),
  };
  if (!Array.isArray(state.returnOrders)) state.returnOrders = [];
  state.returnOrders.push(order);
  return order;
}

/** 从某张销售单的核销里扣掉指定金额（部分退货用），余额变成预收 */
function detachSaleAmount(state, saleId, amount) {
  let need = round2(amount);
  if (need <= 0.005) return 0;
  let moved = 0;
  for (const receipt of state.receipts || []) {
    if (receipt.cancelledAt) continue;
    for (const alloc of receipt.allocations || []) {
      if (need <= 0.005) break;
      if (alloc.saleId !== saleId) continue;
      const take = round2(Math.min(alloc.amount, need));
      alloc.amount = round2(alloc.amount - take);
      need = round2(need - take);
      moved = round2(moved + take);
    }
    receipt.allocations = (receipt.allocations || []).filter((a) => a.amount > 0.005);
    receipt.updatedAt = nowISO();
  }
  return moved;
}

/**
 * 部分退货：按商品数量退，运费可单独退。
 * 退货金额 = Σ(单价 × 退货数量) + 退运费，作为正数计入客户余额；
 * 不发现金、不生成 TK 退款单，需要退款时由 refundPrepayment 单独记支出。
 */
export function partialReturn(state, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === input.id);
  if (!sale) return fail('销售单不存在');
  if (['cancelled', 'returned'].includes(sale.status)) return fail('已取消或已退货的订单不能再退货');
  const items = (input.items || []).filter((item) => num(item.qty, 0) > 0);
  const freight = round2(Math.max(0, num(input.freight, 0)));
  if (!items.length && freight <= 0) return fail('请选择要退的商品数量，或填写退运费');
  const detail = [];
  let goodsAmount = 0;
  // 同一行在本次请求里重复出现时按累计数量校验，避免两次都通过、把已退数量退超
  const requestedByLine = new Map();
  for (const item of items) {
    const line = sale.lines.find((l) => l.id === item.lineId || l.productId === item.lineId);
    if (!line) return fail('商品明细不存在');
    const already = num(line.returnedQty, 0) + (requestedByLine.get(line.id) || 0);
    const qty = Math.floor(num(item.qty, 0));
    if (qty > line.qty - already) return fail(`${line.name} 最多还能退 ${line.qty - already} 件`);
    requestedByLine.set(line.id, (requestedByLine.get(line.id) || 0) + qty);
    const amount = round2(line.price * qty);
    goodsAmount = round2(goodsAmount + amount);
    detail.push({ lineId: line.id, name: line.name, qty, unitPrice: line.price, amount });
  }
  const amount = round2(goodsAmount + freight);
  // 2.54.0：退货只增加客户余额，不发现金、不生成退款单。
  // 已收部分先解除核销（只影响单据展示的「已收」，不改变客户余额）；
  // 超出已收的部分自然形成正余额（负余额即欠款，不再记应退挂账）。
  const detachAmount = round2(Math.min(amount, Math.max(0, num(sale.received, 0))));
  const detached = detachSaleAmount(next, sale.id, detachAmount);
  if (detached + 0.005 < detachAmount) return fail('本单已收款状态异常，请刷新后重试');
  for (const d of detail) {
    const line = sale.lines.find((l) => l.id === d.lineId);
    line.returnedQty = num(line.returnedQty, 0) + d.qty;
  }
  if (!Array.isArray(sale.returns)) sale.returns = [];
  const record = {
    id: newId('rt'),
    date: isDate(input.date) ? input.date : dateISO(),
    items: detail,
    freight,
    amount,
    detachedAmount: detachAmount,
    prevStatus: sale.status,
    reason: text(input.reason, 200),
    by: actorName(actor),
    at: nowISO(),
    refundNo: '',
    refundShortfall: 0,
    refundIds: [],
  };
  sale.returns.push(record);
  sale.returnedAmount = round2((sale.returnedAmount || 0) + amount);
  // 部分退货：同样生成负数退货单
  const returnOrder = pushReturnOrder(next, sale, {
    items: detail,
    goodsAmount: round2(goodsAmount),
    freight,
    reason: text(input.reason, 200) || '部分退货',
    date: isDate(input.date) ? input.date : dateISO(),
  }, actor);
  record.returnOrderId = returnOrder.id;
  const allReturned = sale.lines.every((l) => num(l.returnedQty, 0) >= l.qty);
  if (allReturned) {
    sale.status = 'returned';
    sale.returnedAt = nowISO();
    sale.returnReason = sale.returnReason || '全部退货';
  }
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  const balanceAfter = customerBalance(next, sale.customerId);
  const summary = `销售单 ${sale.no} 部分退货：${detail.map((d) => `${d.name}×${d.qty}`).join('、') || '仅退运费'}${freight > 0 ? `，退运费 ${freight} 元` : ''}，退货入账 ${amount} 元，客户余额 ${balanceAfter} 元`;
  return finalize(next, actor, 'sale.partialReturn', 'sale', sale.id, sale.no, summary, {
    amount, items: detail, freight, detached: detachAmount, balanceAfter,
  });
}

/** 从客户预收余额里核销指定金额到某张销售单（撤销退货时用，仅供单据展示，不影响余额） */
function allocateToSaleFromPool(state, sale, amount, actor) {
  let need = round2(Math.min(num(amount, 0), Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0))));
  if (need <= 0.005) return 0;
  const receipts = (state.receipts || [])
    .filter((r) => !r.cancelledAt && r.customerId === sale.customerId)
    .sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  let moved = 0;
  for (const receipt of receipts) {
    if (need <= 0.005) break;
    const remaining = receiptNetRemaining(receipt);
    if (remaining <= 0.005) continue;
    const take = round2(Math.min(remaining, need));
    receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount: take, at: nowISO(), by: actorName(actor) });
    receipt.updatedAt = nowISO();
    moved = round2(moved + take);
    need = round2(need - take);
  }
  return moved;
}

/** 删除/撤销退货后恢复销售单状态：优先回到退货前状态，否则按物流时间推断 */
function restoreSaleStatusAfterReturn(sale, record) {
  if (sale.status !== 'returned') return;
  const allReturned = sale.lines.every((l) => num(l.returnedQty, 0) >= num(l.qty, 0));
  if (allReturned) return;
  const prev = record?.prevStatus;
  if (prev && SALE_STATUS[prev] && !['returned', 'cancelled'].includes(prev)) sale.status = prev;
  else if (sale.completedAt) sale.status = 'completed';
  else if (sale.shippedAt) sale.status = 'shipped';
  else sale.status = 'processing';
  if (!(sale.returns || []).length) {
    sale.returnedAt = '';
    sale.returnReason = '';
  }
}

/** 撤销一次部分退货：恢复已退数量、冲回退货入账（余额回落），并把原核销尽量补回本单 */
export function voidPartialReturn(state, saleId, returnId, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === saleId);
  if (!sale) return fail('销售单不存在');
  const record = (sale.returns || []).find((r) => r.id === returnId);
  if (!record) return fail('退货记录不存在');
  const balanceBefore = customerBalance(next, sale.customerId);
  // 1. 恢复已退数量
  for (const item of record.items || []) {
    const line = sale.lines.find((l) => l.id === item.lineId);
    if (!line) continue;
    line.returnedQty = Math.max(0, num(line.returnedQty, 0) - num(item.qty, 0));
  }
  sale.returns = (sale.returns || []).filter((r) => r.id !== returnId);
  // 同步删除对应的负数退货单，余额随之回落
  if (record.returnOrderId) {
    next.returnOrders = (next.returnOrders || []).filter((r) => r.id !== record.returnOrderId);
  }
  sale.returnedAmount = round2(Math.max(0, num(sale.returnedAmount, 0) - num(record.amount, 0)));
  // 2. 把这次退货解除的核销补回本单（只影响单据展示的「已收」，不改变余额）
  const restoreAmount = round2(num(record.detachedAmount,
    Math.min(num(record.amount, 0), Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0)))));
  allocateToSaleFromPool(next, sale, restoreAmount, actor);
  restoreSaleStatusAfterReturn(sale, record);
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  const balanceAfter = customerBalance(next, sale.customerId);
  return finalize(next, actor, 'sale.partialReturn.void', 'sale', sale.id, sale.no,
    `撤销销售单 ${sale.no} 的部分退货（${record.items.map((i) => `${i.name}×${i.qty}`).join('、') || '仅退运费'}），退货入账 ${record.amount} 元已冲回，客户余额 ${balanceBefore} → ${balanceAfter} 元`,
    { returnId, amount: record.amount, balanceBefore, balanceAfter });
}

/** 批量改状态：只改状态与物流，不改单据内容；任一失败则整批不生效 */
export function batchChangeSaleStatus(state, ids, status, actor, extra = {}) {
  if (!['processing', 'shipped', 'completed'].includes(status)) return fail('批量改状态只支持处理中 / 已发货 / 已完成');
  let next = state;
  const changed = [];
  for (const id of ids) {
    const result = changeSaleStatus(next, id, status, actor, extra, { skipFlow: true });
    if (!result.ok) return fail(`销售单 ${next.sales.find((s) => s.id === id)?.no || id}：${result.error}`);
    next = result.state;
    changed.push(id);
  }
  return { ok: true, state: next, changed };
}

/** 撤销退货时，尽可能地用客户预收余额把这张单重新核销回来 */
function reallocateToSale(state, sale, actor) {
  let need = round2(Math.max(0, sale.totalAmount - sale.received));
  if (need <= 0.005) return 0;
  const pool = (state.receipts || [])
    .filter((r) => !r.cancelledAt && r.customerId === sale.customerId)
    .sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`))
    .map((r) => ({ receipt: r, remaining: receiptNetRemaining(r) }))
    .filter((p) => p.remaining > 0.005);
  let moved = 0;
  for (const p of pool) {
    if (need <= 0.005) break;
    const take = round2(Math.min(p.remaining, need));
    p.receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount: take, at: nowISO(), by: actorName(actor) });
    p.receipt.updatedAt = nowISO();
    moved = round2(moved + take);
    need = round2(need - take);
  }
  return moved;
}

/** 撤销整单退货：删除整单退货记录与负数退货单，恢复已退数量，并尽量把核销补回本单 */
function reverseFullReturn(state, sale, actor) {
  const returns = sale.returns || [];
  const record = [...returns].reverse().find((r) => r.fullReturn) || returns[returns.length - 1];
  if (!record) return { reversed: 0, reallocated: 0 };
  // 旧数据退货记录金额可能是「已收」而不是退货货值，优先取负数退货单金额
  const order = record.returnOrderId
    ? (state.returnOrders || []).find((r) => r.id === record.returnOrderId)
    : null;
  const reversed = round2(Math.abs(num(order?.amount, num(record.amount, 0))));
  for (const item of record.items || []) {
    const line = sale.lines.find((l) => l.id === item.lineId);
    if (!line) continue;
    line.returnedQty = Math.max(0, num(line.returnedQty, 0) - num(item.qty, 0));
  }
  if (record.returnOrderId) {
    state.returnOrders = (state.returnOrders || []).filter((r) => r.id !== record.returnOrderId);
  }
  sale.returns = returns.filter((r) => r !== record);
  sale.returnedAmount = round2(Math.max(0, num(sale.returnedAmount, 0) - reversed));
  const restoreAmount = round2(num(record.detachedAmount,
    Math.min(reversed, Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0)))));
  const reallocated = allocateToSaleFromPool(state, sale, restoreAmount, actor);
  return { reversed, reallocated };
}

/** 撤销一笔退款：金额回到该收款单的预收余额。 */
export function voidRefund(state, receiptId, refundId, actor) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('已作废的收款单不能撤销退款');
  const refund = (receipt.refunds || []).find((x) => x.id === refundId);
  if (!refund) return fail('退款记录不存在');
  receipt.refunds = receipt.refunds.filter((x) => x.id !== refundId);
  receipt.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.refund.void', 'receipt', receipt.id, receipt.no,
    `撤销退款 ${refund.no || ''} ${refund.amount} 元（${receipt.no}），金额回到预收余额`,
    { amount: refund.amount, refundNo: refund.no || '', receiptNo: receipt.no },
  );
}

/** 把某张销售单的收款核销全部解除，金额留在收款单里作为预收 */
function detachSaleAllocations(state, saleId) {
  let moved = 0;
  for (const receipt of state.receipts || []) {
    if (receipt.cancelledAt) continue;
    const before = receipt.allocations || [];
    const keep = before.filter((a) => a.saleId !== saleId);
    if (keep.length === before.length) continue;
    for (const a of before) if (a.saleId === saleId) moved = round2(moved + num(a.amount, 0));
    receipt.allocations = keep;
    receipt.updatedAt = nowISO();
    if (!receipt.note) receipt.note = '订单取消，款项转为预收';
  }
  return moved;
}

/**
 * 生成一张收款单。allocations 是核销到销售单的明细，可以为空（纯预收款）。
 */
function pushReceipt(next, input, actor) {
  const customer = next.customers.find((c) => c.id === input.customerId);
  if (!customer) return fail('客户不存在');
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('收款金额必须大于 0');
  if (!isDate(input.date)) return fail('请选择收款日期');
  const allocations = [];
  let allocated = 0;
  for (const item of input.allocations || []) {
    const sale = next.sales.find((s) => s.id === item.saleId);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能核销`);
    const a = round2(num(item.amount, 0));
    if (!(a > 0)) return fail(`销售单 ${sale.no} 的核销金额必须大于 0`);
    const unpaid = round2(Math.max(0, sale.totalAmount - sale.received));
    if (a > unpaid + 0.005) return fail(`销售单 ${sale.no} 核销 ${a} 元超过待收 ${unpaid} 元`);
    if (allocations.some((x) => x.saleId === sale.id)) return fail(`销售单 ${sale.no} 重复核销`);
    allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount: a, at: nowISO(), by: actorName(actor) });
    allocated = round2(allocated + a);
  }
  if (allocated > amount + 0.005) return fail(`核销合计 ${allocated} 元超过收款金额 ${amount} 元`);
  const date = input.date;
  const receipt = {
    id: newId('rc'),
    no: generateDocumentNo(next, 'receipt', date),
    customerId: customer.id,
    customerName: customer.name,
    date,
    amount,
    method: PAYMENT_METHODS.includes(input.method) ? input.method : (text(input.method, 20) || '其他'),
    note: text(input.note, 300),
    allocations,
    refunds: [],
    cancelledAt: '',
    cancelReason: '',
    createdBy: actor.id,
    createdByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.receipts.push(receipt);
  recalcAll(next);
  return { ok: true, receipt };
}

/** 新增一笔收款（可核销到一张或多张销售单；不传 allocations 就是预收款）。 */
export function createReceipt(state, input, actor) {
  const next = clone(state);
  const result = pushReceipt(next, input, actor);
  if (!result.ok) return result;
  const { receipt } = result;
  const allocText = receipt.allocations.length ? `核销 ${receipt.allocations.length} 张单` : '预收款未核销';
  return finalize(
    next, actor, 'receipt.create', 'receipt', receipt.id, receipt.no,
    `收款单 ${receipt.no} · ${receipt.customerName} · ${receipt.amount} 元（${receipt.method}，${allocText}）`,
    { amount: receipt.amount, allocations: receipt.allocations.length, method: receipt.method },
  );
}

/**
 * 新增一笔销售收款（2.54.0）：直接记一张客户收款单，余额由总账派生。
 * 不再强制把整笔钱核销到这张单：有钱先抵扣本单待收，超出部分自动留作客户余额；
 * 也不会因为超过待收金额而拒绝，避免客户多打款时无法入账。
 */
export function addSalePayment(state, id, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的销售单不能记收款');
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('本次收款金额必须大于 0');
  if (!isDate(input.date)) return fail('请选择收款日期');
  const unpaid = round2(Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0)));
  const allocated = round2(Math.min(amount, unpaid));
  const baseNote = text(input.note, 200);
  const note = baseNote
    ? `${baseNote}（销售单 ${sale.no}）`
    : (amount - allocated > 0.005
      ? `销售单 ${sale.no} 收款，抵扣 ${allocated} 元，余额 ${round2(amount - allocated)} 元`
      : `销售单 ${sale.no} 收款`);
  const result = pushReceipt(next, {
    customerId: sale.customerId,
    amount,
    date: input.date,
    method: input.method,
    note,
    allocations: allocated > 0.005 ? [{ saleId: sale.id, amount: allocated }] : [],
  }, actor);
  if (!result.ok) return result;
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  const balanceAfter = customerBalance(next, sale.customerId);
  return finalize(
    next, actor, 'sale.payment', 'sale', sale.id, sale.no,
    `销售单 ${sale.no} 收款 ${amount} 元（${input.method || '其他'}），抵扣本单 ${allocated} 元，客户余额 ${balanceAfter} 元`,
    {
      amount, allocated, balanceAfter, saleId: sale.id, saleNo: sale.no,
      receivedAfter: sale.received, totalAmount: sale.totalAmount, receiptNo: result.receipt.no,
    },
  );
}

/** 删除一笔收款：从收款单里移除该核销明细，收款单空了就删掉。 */
export function removeSalePayment(state, id, paymentId, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  const receipt = (next.receipts || []).find((r) => (r.allocations || []).some((a) => a.id === paymentId));
  if (!receipt) return fail('收款记录不存在');
  const alloc = receipt.allocations.find((a) => a.id === paymentId);
  receipt.allocations = receipt.allocations.filter((a) => a.id !== paymentId);
  // 只有「整张收款单就是为了这一笔」时才删除；否则金额留作预收，避免钱凭空消失
  const onlyForThis = receipt.allocations.length === 0 && Math.abs(receipt.amount - alloc.amount) < 0.005;
  if (onlyForThis) next.receipts = next.receipts.filter((r) => r.id !== receipt.id);
  else if (!receipt.note) receipt.note = '删除核销后转为预收';
  receipt.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'sale.payment.remove', 'sale', sale.id, sale.no,
    `删除销售单 ${sale.no} 的一笔收款 ${alloc.amount} 元（${receipt.no}）`,
    { amount: alloc.amount, method: receipt.method, date: receipt.date, receiptNo: receipt.no },
  );
}

/** 把预收款核销到销售单。 */
export function allocateReceipt(state, receiptId, allocations, actor) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('已作废的收款单不能核销');
  const remaining = receiptNetRemaining(receipt);
  let total = 0;
  for (const item of allocations || []) {
    const sale = next.sales.find((s) => s.id === item.saleId);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能核销`);
    const amount = round2(num(item.amount, 0));
    if (!(amount > 0)) return fail(`销售单 ${sale.no} 的核销金额必须大于 0`);
    const unpaid = round2(Math.max(0, sale.totalAmount - sale.received));
    if (amount > unpaid + 0.005) return fail(`销售单 ${sale.no} 核销 ${amount} 元超过待收 ${unpaid} 元`);
    receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount, at: nowISO(), by: actorName(actor) });
    total = round2(total + amount);
  }
  if (!(total > 0)) return fail('请填写核销金额');
  if (total > remaining + 0.005) return fail(`核销合计 ${total} 元超过收款单可用余额 ${remaining} 元`);
  receipt.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.allocate', 'receipt', receipt.id, receipt.no,
    `收款单 ${receipt.no} 核销 ${total} 元到 ${(allocations || []).length} 张销售单`,
    { total, receiptNo: receipt.no },
  );
}

/** 作废收款单：核销全部撤销，销售单待收自动恢复。 */
export function cancelReceipt(state, receiptId, reason, actor) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('该收款单已经作废');
  receipt.cancelledAt = nowISO();
  receipt.cancelReason = text(reason, 200);
  receipt.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.cancel', 'receipt', receipt.id, receipt.no,
    `作废收款单 ${receipt.no}（${receipt.amount} 元）${reason ? `：${receipt.cancelReason}` : ''}`,
    { amount: receipt.amount, reason: receipt.cancelReason },
  );
}

/**
 * 批量填写物流：微信群里收到一串单号后，一次写入多张单并自动置为「已发货」。
 * 已取消/已完成的单会被拒绝，整批不生效。
 */
export function updateSalesLogisticsBatch(state, items, actor, options = {}) {
  const next = clone(state);
  if (!Array.isArray(items) || !items.length) return fail('请选择要填写物流的销售单');
  const markShipped = options.markShipped !== false;
  const applied = [];
  const seenTracking = new Map();
  for (const item of items) {
    const sale = next.sales.find((s) => s.id === item.id);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能填写物流`);
    if (sale.status === 'completed') return fail(`销售单 ${sale.no} 已完成，不能再改物流`);
    const trackingNo = text(item.trackingNo, 80);
    const shippingCompany = text(item.shippingCompany, 60) || sale.shippingCompany;
    if (!trackingNo && !shippingCompany) return fail(`销售单 ${sale.no} 缺少物流信息`);
    if (trackingNo) {
      if (!/^[A-Za-z0-9-]{6,40}$/.test(trackingNo)) {
        return fail(`物流单号「${trackingNo}」格式不正确（应为 6-40 位字母数字）`);
      }
      const key = trackingNo.toUpperCase();
      if (seenTracking.has(key)) {
        return fail(`物流单号 ${trackingNo} 重复（${seenTracking.get(key)} 与 ${sale.no}）`);
      }
      seenTracking.set(key, sale.no);
      const used = (next.sales || []).find((s) => s.id !== sale.id && s.status !== 'cancelled' && String(s.trackingNo || '').toUpperCase() === key);
      if (used) return fail(`物流单号 ${trackingNo} 已被销售单 ${used.no} 使用`);
    }
    sale.trackingNo = trackingNo;
    sale.shippingCompany = shippingCompany;
    if (markShipped && ['pending', 'processing'].includes(sale.status)) {
      sale.status = 'shipped';
      sale.shippedAt = nowISO();
    }
    sale.updatedBy = actor.id;
    sale.updatedByName = actorName(actor);
    sale.updatedAt = nowISO();
    applied.push(sale);
  }
  recalcAll(next);
  return finalize(
    next, actor, 'sale.logistics.batch', 'sale', applied[0].id, `${applied.length} 张销售单`,
    `批量填写物流 ${applied.length} 张单${markShipped ? '（自动置为已发货）' : '（仅填单号，未改状态）'}`,
    { count: applied.length, saleNos: applied.map((s) => s.no), markShipped },
  );
}

/**
 * 合并核销：把一个客户名下多张收款单的预收余额，一次性核销到多张销售单。
 * 余额按收款单日期从早到晚依次扣减，余额不足则整批拒绝。
 */
export function allocateCustomerAdvance(state, customerId, allocations, actor) {
  const next = clone(state);
  const customer = next.customers.find((c) => c.id === customerId);
  if (!customer) return fail('客户不存在');
  const receipts = (next.receipts || [])
    .filter((r) => !r.cancelledAt && r.customerId === customerId)
    .sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  const pool = receipts.map((r) => ({ receipt: r, remaining: receiptNetRemaining(r) })).filter((p) => p.remaining > 0.005);
  const available = round2(pool.reduce((sum, p) => sum + p.remaining, 0));
  if (available <= 0) return fail(`${customer.name} 没有可用的预收余额`);

  const items = (allocations || []).filter((item) => num(item.amount, 0) > 0);
  if (!items.length) return fail('请填写核销金额');
  let total = 0;
  for (const item of items) {
    const sale = next.sales.find((s) => s.id === item.saleId);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (sale.customerId !== customerId) return fail(`销售单 ${sale.no} 不属于该客户`);
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能核销`);
    const amount = round2(num(item.amount, 0));
    const unpaid = round2(Math.max(0, sale.totalAmount - sale.received));
    if (amount > unpaid + 0.005) return fail(`销售单 ${sale.no} 核销 ${amount} 元超过待收 ${unpaid} 元`);
    total = round2(total + amount);
  }
  if (total > available + 0.005) return fail(`核销合计 ${total} 元超过预收余额 ${available} 元`);

  for (const item of items) {
    const sale = next.sales.find((s) => s.id === item.saleId);
    let need = round2(num(item.amount, 0));
    for (const p of pool) {
      if (need <= 0.005) break;
      if (p.remaining <= 0.005) continue;
      const take = round2(Math.min(p.remaining, need));
      p.receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount: take, at: nowISO(), by: actorName(actor) });
      p.receipt.updatedAt = nowISO();
      p.remaining = round2(p.remaining - take);
      need = round2(need - take);
    }
  }
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.allocate.merge', 'customer', customer.id, customer.name,
    `合并核销 ${customer.name} 的预收款 ${total} 元到 ${items.length} 张销售单`,
    { customerId, total, saleNos: items.map((i) => next.sales.find((s) => s.id === i.saleId)?.no) },
  );
}

/** 撤销收款单里的某一笔核销：金额回到该单的预收余额。 */
export function voidReceiptAllocation(state, receiptId, allocationId, actor) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('已作废的收款单不能撤销核销');
  const alloc = (receipt.allocations || []).find((a) => a.id === allocationId);
  if (!alloc) return fail('核销明细不存在');
  receipt.allocations = receipt.allocations.filter((a) => a.id !== allocationId);
  receipt.updatedAt = nowISO();
  if (!receipt.note) receipt.note = '撤销核销后转为预收';
  recalcAll(next);
  return finalize(
    next, actor, 'receipt.allocation.void', 'receipt', receipt.id, receipt.no,
    `撤销收款单 ${receipt.no} 的一笔核销：${alloc.saleNo} · ${alloc.amount} 元（金额回到预收余额）`,
    { saleNo: alloc.saleNo, amount: alloc.amount },
  );
}

/** 删除已作废的收款单（仅用于清理录错的单）。 */
/** 管理员可删除全部；普通成员只能删除自己创建的单据 */
function canDeleteDoc(actor, doc) {
  if (!actor) return false;
  if (actor.role === 'admin') return true;
  return Boolean(doc?.createdBy) && doc.createdBy === actor.id;
}

/** 删除采购单：未付款、且是本人创建（或管理员）才允许 */
export function deletePurchase(state, id, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (!canDeleteDoc(actor, po)) return fail('只能删除自己创建的采购单，或联系管理员');
  const paid = round2(num(po.paid, 0));
  next.purchases = next.purchases.filter((p) => p.id !== id);
  recalcAll(next);
  return finalize(next, actor, 'purchase.delete', 'purchase', po.id, po.no,
    `删除采购单 ${po.no}（${po.supplierName} · ${po.totalAmount} 元）${paid > 0 ? `，已付款 ${paid} 元与付款记录一并删除` : ''}${po.salesNo ? `，解除与销售单 ${po.salesNo} 的关联` : ''}`,
    { amount: po.totalAmount, paid });
}

/** 批量删除采购单（有付款的会阻止整批） */
export function batchDeletePurchases(state, ids, actor) {
  if (!Array.isArray(ids) || !ids.length) return fail('请选择要删除的采购单');
  let next = state;
  for (const id of ids) {
    const result = deletePurchase(next, id, actor);
    if (!result.ok) return fail(result.error);
    next = result.state;
  }
  return { ok: true, state: next, deleted: ids.length };
}

export function deleteReceipt(state, receiptId, actor) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (!canDeleteDoc(actor, receipt)) return fail('只能删除自己创建的收款单，或联系管理员');
  if (!receipt.cancelledAt) {
    const refunded = round2((receipt.refunds || []).reduce((sum, x) => sum + num(x.amount, 0), 0));
    // 旧退款记录只读保留：删除收款单会连同退款记录一起消失，先要求撤销退款
    if (refunded > 0.005) return fail('该收款单已有退款记录，请先撤销退款再删除');
  }
  const balanceBefore = customerBalance(next, receipt.customerId);
  next.receipts = next.receipts.filter((r) => r.id !== receiptId);
  recalcAll(next);
  const balanceAfter = customerBalance(next, receipt.customerId);
  return finalize(
    next, actor, 'receipt.delete', 'receipt', receipt.id, receipt.no,
    `删除${receipt.cancelledAt ? '已作废' : ''}收款单 ${receipt.no}（${receipt.amount} 元），客户余额 ${balanceBefore} → ${balanceAfter} 元`,
    { amount: receipt.amount, no: receipt.no, balanceBefore, balanceAfter },
  );
}

/**
 * 删除销售单（仅管理员）。为防账实不符，有收款或有关联采购单时禁止删除。
 */
/** 删除销售单前的影响评估 */
export function saleDeleteImpact(state, id) {
  const sale = (state.sales || []).find((s) => s.id === id);
  if (!sale) return { ok: false, error: '销售单不存在' };
  const receipts = (state.receipts || []).filter((r) => !r.cancelledAt && (r.allocations || []).some((a) => a.saleId === id));
  const allocated = round2(receipts.reduce((sum, r) => sum + (r.allocations || []).filter((a) => a.saleId === id).reduce((x, y) => x + num(y.amount, 0), 0), 0));
  const refunds = (state.receipts || []).flatMap((r) => (r.refunds || []).filter((x) => x.saleId === id));
  const returnOrders = (state.returnOrders || []).filter((r) => r.originalSaleId === id);
  const linked = (state.purchases || []).filter((p) => p.salesId === id && p.status !== 'cancelled');
  const autoLinked = linked.filter((p) => String(p.note || '').includes('自动生成') && num(p.paid, 0) <= 0.005);
  const manualLinked = linked.filter((p) => !autoLinked.includes(p));
  const refundAmount = round2(refunds.reduce((sum, x) => sum + num(x.amount, 0), 0));
  // 退货金额要包含旧版内联退货（没有退货单的那部分），否则删除预览会少算余额变化
  const orderReturned = round2(returnOrders.reduce((sum, r) => sum + Math.abs(num(r.amount, 0)), 0));
  const returnedAmount = round2(orderReturned + legacyReturnAmount(sale, returnOrders));
  const saleCounted = sale.status !== 'cancelled';
  // 删除销售单会同时删除负数退货单与该单旧退款：余额变化 = 销售毛额 − 退货 + 冲回退款
  const balanceChange = round2(
    (saleCounted ? num(sale.totalAmount, 0) : 0)
    - (saleCounted ? returnedAmount : 0)
    + refundAmount,
  );
  return {
    ok: true,
    saleNo: sale.no,
    customerName: sale.customerName,
    received: allocated,
    receiptCount: receipts.length,
    refundCount: refunds.length,
    refundAmount,
    returnCount: returnOrders.length,
    returnedAmount,
    autoPurchaseNos: autoLinked.map((p) => p.no),
    manualPurchaseNos: manualLinked.map((p) => p.no),
    manualPurchasePaid: round2(manualLinked.reduce((sum, p) => sum + num(p.paid, 0), 0)),
    canDelete: true,
    // 兼容旧界面：已收款转为客户预收；balanceChange 是余额总账的真实变化
    prepaymentIncrease: allocated,
    balanceChange,
  };
}

/** 批量删除销售单（任一失败整批不生效） */
export function batchDeleteSales(state, ids, actor) {
  if (!Array.isArray(ids) || !ids.length) return fail('请选择要删除的销售单');
  let next = state;
  let prepayment = 0;
  let balanceChange = 0;
  let returns = 0;
  let purchases = 0;
  for (const id of ids) {
    const impact = saleDeleteImpact(next, id);
    if (!impact.ok) return fail(impact.error || '销售单不存在');
    const result = deleteSale(next, id, actor);
    if (!result.ok) return fail(result.error);
    next = result.state;
    prepayment = round2(prepayment + impact.prepaymentIncrease);
    balanceChange = round2(balanceChange + impact.balanceChange);
    returns += impact.returnCount;
    purchases += impact.autoPurchaseNos.length + impact.manualPurchaseNos.length;
  }
  return { ok: true, state: next, deleted: ids.length, prepayment, balanceChange, returns, purchases };
}

/** 删除采购单前的影响评估 */
export function purchaseDeleteImpact(state, id) {
  const po = (state.purchases || []).find((p) => p.id === id);
  if (!po) return { ok: false, error: '采购单不存在' };
  return {
    ok: true,
    no: po.no,
    supplierName: po.supplierName,
    totalAmount: po.totalAmount,
    paid: po.paid,
    paymentCount: (po.payments || []).length,
    salesNo: po.salesNo || '',
    canDelete: true,
  };
}

/** 删除收款单前的影响评估 */
export function receiptDeleteImpact(state, id) {
  const receipt = (state.receipts || []).find((r) => r.id === id);
  if (!receipt) return { ok: false, error: '收款单不存在' };
  const allocated = round2((receipt.allocations || []).reduce((sum, a) => sum + num(a.amount, 0), 0));
  const refunded = round2((receipt.refunds || []).reduce((sum, x) => sum + num(x.amount, 0), 0));
  return {
    ok: true,
    no: receipt.no,
    amount: receipt.amount,
    allocated,
    refunded,
    saleCount: new Set((receipt.allocations || []).map((a) => a.saleId)).size,
    canDelete: refunded <= 0.005,
  };
}

/** 删除退货单前的影响评估：删除后退货入账冲回，客户余额回落 */
export function returnDeleteImpact(state, id) {
  const ro = (state.returnOrders || []).find((r) => r.id === id);
  if (!ro) return { ok: false, error: '退货单不存在' };
  const sale = (state.sales || []).find((s) => s.id === ro.originalSaleId);
  const counted = !sale || sale.status !== 'cancelled';
  const balanceBefore = customerBalance(state, ro.customerId);
  const balanceChange = counted ? -round2(Math.abs(num(ro.amount, 0))) : 0;
  // 旧版退货单可能带退款记录；2.54.0 起退款记录只读保留，删除退货单不会删退款
  const refunds = (state.receipts || []).flatMap((r) => (r.refunds || []).filter((x) => x.no && x.no === ro.refundNo));
  return {
    ok: true,
    no: ro.no,
    amount: ro.amount,
    saleNo: ro.originalSaleNo || '',
    customerName: ro.customerName || '',
    refundCount: refunds.length,
    refundAmount: round2(refunds.reduce((sum, x) => sum + num(x.amount, 0), 0)),
    balanceBefore,
    balanceChange,
    balanceAfter: round2(balanceBefore + balanceChange),
    canDelete: true,
  };
}

/** 删除退货单：冲回退货入账（余额回落）、恢复原销售单已退数量；旧退款记录只读保留 */
export function deleteReturnOrder(state, id, actor) {
  if (actor.role !== 'admin') return fail('只有管理员可以删除退货单');
  const next = clone(state);
  const ro = (next.returnOrders || []).find((r) => r.id === id);
  if (!ro) return fail('退货单不存在');
  const balanceBefore = customerBalance(next, ro.customerId);
  const sale = next.sales.find((s) => s.id === ro.originalSaleId);
  if (sale) {
    const returnRecord = (sale.returns || []).find((r) => r.returnOrderId === ro.id);
    for (const item of ro.items || []) {
      const line = sale.lines.find((l) => l.id === item.lineId || l.productId === item.lineId);
      if (line) line.returnedQty = Math.max(0, num(line.returnedQty, 0) - num(item.qty, 0));
    }
    sale.returns = (sale.returns || []).filter((r) => r.returnOrderId !== ro.id
      && !(ro.refundNo && r.refundNo === ro.refundNo));
    sale.returnedAmount = round2((sale.returns || []).reduce((sum, r) => sum + num(r.amount, 0), 0));
    restoreSaleStatusAfterReturn(sale, returnRecord);
    // 退货时解除的核销补回本单，恢复单据上的「已收」（只影响展示，不影响余额）
    const restoreAmount = round2(num(returnRecord?.detachedAmount,
      Math.min(Math.abs(num(ro.amount, 0)), Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0)))));
    allocateToSaleFromPool(next, sale, restoreAmount, actor);
    sale.updatedAt = nowISO();
    sale.updatedBy = actor.id;
    sale.updatedByName = actorName(actor);
  }
  next.returnOrders = (next.returnOrders || []).filter((r) => r.id !== id);
  recalcAll(next);
  const balanceAfter = customerBalance(next, ro.customerId);
  return finalize(next, actor, 'return.delete', 'return', ro.id, ro.no,
    `删除退货单 ${ro.no}（${ro.originalSaleNo || ''} · ${ro.customerName || ''} · ${Math.abs(num(ro.amount, 0))} 元），退货入账已冲回，客户余额 ${balanceBefore} → ${balanceAfter} 元`,
    { amount: ro.amount, balanceBefore, balanceAfter });
}

/** 结清客户应退挂账（2.54.0：本质就是一笔现金退款支出，减少客户余额） */
export function payRefundCredit(state, input, actor) {
  const next = clone(state);
  const customer = next.customers.find((c) => c.id === input.customerId);
  if (!customer) return fail('客户不存在');
  const credit = round2(num(customer.refundCredit, 0));
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('应退金额必须大于 0');
  const push = pushCustomerPayout(next, customer, amount, {
    date: isDate(input.date) ? input.date : dateISO(),
    method: input.method,
    note: text(input.note, 200) || '结清应退挂账',
    legacyCredit: Math.min(amount, credit),
  }, actor);
  if (!push.ok) return fail(push.error);
  // 旧「应退挂账」字段只用于兼容展示，实际余额已由 refundPayouts 扣减
  customer.refundCredit = round2(Math.max(0, credit - push.payout.legacyCredit));
  customer.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'customer.refundCredit.pay', 'customer', customer.id, customer.code,
    `结清应退 ${amount} 元 · ${customer.name}（现金退款 ${push.payout.no}，客户余额 ${push.balanceBefore} → ${push.balanceAfter}）`,
    { amount, payoutNo: push.payout.no, balanceBefore: push.balanceBefore, balanceAfter: push.balanceAfter });
}

/** 批量删除退货单（逐张冲回退货入账，余额回落） */
export function batchDeleteReturnOrders(state, ids, actor) {
  if (!Array.isArray(ids) || !ids.length) return fail('请选择退货单');
  let next = state;
  let balanceChange = 0;
  let legacyRefunded = 0;
  for (const id of ids) {
    const impact = returnDeleteImpact(next, id);
    if (!impact.ok) return fail(impact.error || '退货单不存在');
    const result = deleteReturnOrder(next, id, actor);
    if (!result.ok) return fail(result.error);
    next = result.state;
    balanceChange = round2(balanceChange + impact.balanceChange);
    legacyRefunded = round2(legacyRefunded + impact.refundAmount);
  }
  return { ok: true, state: next, deleted: ids.length, balanceChange, legacyRefunded, refunded: 0 };
}

export function deleteSale(state, id, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (!canDeleteDoc(actor, sale)) return fail('只能删除自己创建的销售单，或联系管理员');
  const impact = saleDeleteImpact(next, id);
  // 关联采购单（含手动）随销售单一起删除；已付款记录一并删除，供应商应付同步重算
  const linkedPurchases = (next.purchases || []).filter((p) => p.salesId === id);
  const removedPaid = round2(linkedPurchases.reduce((sum, p) => sum + num(p.paid, 0), 0));
  if (linkedPurchases.length) {
    next.purchases = (next.purchases || []).filter((p) => p.salesId !== id);
  }
  // 解除所有收款核销：已收金额转为客户预收，销售单删除后钱不悬空
  for (const receipt of next.receipts || []) {
    const hasAllocation = (receipt.allocations || []).some((a) => a.saleId === id);
    const refundsForSale = (receipt.refunds || []).filter((x) => x.saleId === id);
    if (hasAllocation) receipt.allocations = receipt.allocations.filter((a) => a.saleId !== id);
    // 删除销售单时一并冲回该单旧退款记录，余额变化按「销售 − 退货 + 退款」计算
    if (refundsForSale.length) receipt.refunds = (receipt.refunds || []).filter((x) => x.saleId !== id);
    if (hasAllocation || refundsForSale.length) receipt.updatedAt = nowISO();
  }
  // 关联退货单随原单删除（负数退货单不再有意义）
  if (impact.returnCount > 0) {
    next.returnOrders = (next.returnOrders || []).filter((r) => r.originalSaleId !== id);
  }
  next.sales = next.sales.filter((s) => s.id !== id);
  recalcAll(next);
  const balanceAfter = customerBalance(next, sale.customerId);
  const parts = [`删除销售单 ${sale.no} · ${sale.customerName} · ${sale.totalAmount} 元`];
  if (impact.balanceChange) {
    parts.push(`客户余额${impact.balanceChange > 0 ? '增加' : '减少'} ${Math.abs(impact.balanceChange)} 元，删除后 ${balanceAfter} 元`);
  }
  if (impact.returnCount) parts.push(`同时删除 ${impact.returnCount} 张退货单`);
  if (linkedPurchases.length) {
    parts.push(`同时删除采购单 ${linkedPurchases.map((p) => p.no).join('、')}${removedPaid > 0 ? `（含已付款 ${removedPaid} 元）` : ''}`);
  }
  return finalize(
    next, actor, 'sale.delete', 'sale', sale.id, sale.no,
    parts.join('；'),
    {
      no: sale.no, customerName: sale.customerName, totalAmount: sale.totalAmount,
      prepaymentIncrease: impact.prepaymentIncrease, balanceChange: impact.balanceChange,
      balanceAfter, removedPaid,
    },
  );
}

/**
 * 批量收款：一次提交多张销售单，合成一张收款单，服务端原子写入。
 * 任一张单校验失败则整批不生效，避免部分成功造成对账混乱。
 */
export function addSalePaymentsBatch(state, items, meta, actor) {
  const next = clone(state);
  if (!Array.isArray(items) || !items.length) return fail('请选择要收款的销售单');
  const date = isDate(meta?.date) ? meta.date : dateISO();
  const method = PAYMENT_METHODS.includes(meta?.method) ? meta.method : (text(meta?.method, 20) || '其他');
  const note = text(meta?.note, 200);
  const customers = new Set();
  const allocations = [];
  let total = 0;
  const seen = new Set();
  for (const item of items) {
    const sale = next.sales.find((s) => s.id === item.id);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (seen.has(sale.id)) return fail(`销售单 ${sale.no} 重复提交`);
    seen.add(sale.id);
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能收款`);
    const amount = round2(num(item.amount, 0));
    if (!(amount > 0)) return fail(`销售单 ${sale.no} 的收款金额必须大于 0`);
    const unpaid = round2(Math.max(0, sale.totalAmount - sale.received));
    if (amount > unpaid + 0.005) return fail(`销售单 ${sale.no} 收款 ${amount} 元超过待收 ${unpaid} 元`);
    customers.add(sale.customerId);
    allocations.push({ saleId: sale.id, amount });
    total = round2(total + amount);
  }
  if (customers.size > 1) return fail('批量收款只能选择同一客户的销售单，请按客户分开收');
  const customerId = [...customers][0];
  const result = pushReceipt(next, { customerId, amount: total, date, method, note, allocations }, actor);
  if (!result.ok) return result;
  for (const item of items) {
    const sale = next.sales.find((s) => s.id === item.id);
    if (!sale) continue;
    sale.updatedBy = actor.id;
    sale.updatedByName = actorName(actor);
    sale.updatedAt = nowISO();
  }
  recalcAll(next);
  const nos = items.map((x) => next.sales.find((s) => s.id === x.id)?.no).filter(Boolean);
  return finalize(
    next, actor, 'sale.payment.batch', 'receipt', result.receipt.id, result.receipt.no,
    `批量收款 ${items.length} 张单，合计 ${total} 元（${method}），收款单 ${result.receipt.no}`,
    { count: items.length, total, date, method, saleNos: nos, receiptNo: result.receipt.no },
  );
}

/** 兼容旧调用：把累计收款调到某个数。增加时生成一笔差额流水；减少时必须指定要删除的流水。 */
export function updateSalePayment(state, id, received, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  const value = round2(Math.max(0, num(received, 0)));
  if (value > sale.totalAmount) return fail('收款金额不能超过订单金额');
  const diff = round2(value - sale.received);
  if (diff > 0) {
    return addSalePayment(next, id, { amount: diff, date: dateISO(), method: '其他', note: '手动补记收款' }, actor);
  }
  if (diff < 0) {
    return fail(`不能直接减少累计收款，请删除对应的收款记录（当前已收 ${sale.received} 元，目标 ${value} 元）`);
  }
  return { ok: true, state: next };
}

/* ---------------- 采购单 ---------------- */
export function createPurchase(state, input, actor) {
  const next = clone(state);
  const supplier = next.suppliers.find((s) => s.id === input.supplierId);
  if (!supplier) return fail('请选择供应商');
  if (!supplier.active) return fail('该供应商已停用');
  const normalized = normalizePurchaseLines(next, input.lines);
  if (normalized.error) return fail(normalized.error);
  if (!normalized.lines.length) return fail('请至少添加一个商品');
  const date = isDate(input.date) ? input.date : dateISO();
  let no = text(input.no, 40) || generateDocumentNo(next, 'purchase', date);
  if (next.purchases.some((p) => p.no === no)) return fail(`采购单号「${no}」已存在，请刷新`);
  const linkedSale = input.salesId ? next.sales.find((s) => s.id === input.salesId) : null;
  const requestedStatus = PURCHASE_STATUS[input.status] ? input.status : 'pending';
  const initialPaid = round2(Math.max(0, num(input.paid, 0)));
  const purchase = {
    id: newId('po'),
    no,
    date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    salesId: linkedSale?.id || '',
    salesNo: linkedSale?.no || '',
    status: requestedStatus,
    lines: normalized.lines,
    goodsAmount: 0,
    freight: round2(Math.max(0, num(input.freight, 0))),
    totalQty: 0,
    totalAmount: 0,
    payments: initialPaid > 0
      ? [normalizePayment({
        date,
        amount: initialPaid,
        method: text(input.paymentMethod, 20) || '其他',
        note: text(input.paymentNote, 200) || '开单时录入',
        by: actorName(actor),
      })]
      : [],
    paid: 0,
    expectedDate: isDate(input.expectedDate) ? input.expectedDate : '',
    shippingCompany: text(input.shippingCompany, 60),
    trackingNo: text(input.trackingNo, 80),
    note: text(input.note, 500),
    receivedAt: requestedStatus === 'received' ? nowISO() : '',
    cancelledAt: requestedStatus === 'cancelled' ? nowISO() : '',
    cancelReason: text(input.cancelReason, 200),
    createdBy: actor.id,
    createdByName: actorName(actor),
    updatedBy: actor.id,
    updatedByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.purchases.push(purchase);
  recalcAll(next);
  if (purchase.paid > purchase.totalAmount) {
    return fail(`预付款 ${purchase.paid} 元超过采购金额 ${purchase.totalAmount} 元`);
  }
  return finalize(next, actor, 'purchase.create', 'purchase', purchase.id, purchase.no, `新建采购单 ${purchase.no} · ${purchase.supplierName} · ${purchase.totalAmount} 元`);
}

export function updatePurchase(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (input.expectedUpdatedAt && input.expectedUpdatedAt !== po.updatedAt) {
    return fail('这张采购单刚被其他人修改过，请刷新后再改，避免覆盖对方的修改');
  }
  if (['received', 'cancelled'].includes(po.status)) return fail('已到货或已取消的采购单不能修改');
  if (input.supplierId) {
    const supplier = next.suppliers.find((s) => s.id === input.supplierId);
    if (!supplier) return fail('供应商不存在');
    po.supplierId = supplier.id;
    po.supplierName = supplier.name;
  }
  if (Array.isArray(input.lines)) {
    if (!['pending', 'ordered'].includes(po.status)) return fail('采购单已发货，不能修改商品明细');
    const normalized = normalizePurchaseLines(next, input.lines);
    if (normalized.error) return fail(normalized.error);
    if (!normalized.lines.length) return fail('请至少添加一个商品');
    po.lines = normalized.lines;
  }
  if (input.date && isDate(input.date)) po.date = input.date;
  if (input.expectedDate !== undefined) po.expectedDate = isDate(input.expectedDate) ? input.expectedDate : '';
  if (input.note !== undefined) po.note = text(input.note, 500);
  if (input.freight !== undefined) po.freight = round2(Math.max(0, num(input.freight, 0)));
  if (input.salesId !== undefined) {
    const linked = input.salesId ? next.sales.find((s) => s.id === input.salesId) : null;
    po.salesId = linked?.id || '';
    po.salesNo = linked?.no || '';
  }
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  if (po.paid > po.totalAmount + 0.005) {
    return fail(`采购金额改为 ${po.totalAmount} 元，但已付款 ${po.paid} 元，请先调整付款流水`);
  }
  return finalize(next, actor, 'purchase.update', 'purchase', po.id, po.no, `修改采购单 ${po.no}`);
}

/**
 * 单独修改采购运费：采购运费由我方承担，计入采购总成本；不受到货状态限制。
 * 若已付款超过新金额则拒绝。
 */
export function updatePurchaseFreight(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能修改运费');
  const freight = round2(Math.max(0, num(input.freight, po.freight)));
  const oldFreight = po.freight;
  po.freight = freight;
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  if (po.paid > po.totalAmount + 0.005) {
    return fail(`改后采购金额为 ${po.totalAmount} 元，但已付款 ${po.paid} 元，请先处理付款再改运费`);
  }
  return finalize(
    next, actor, 'purchase.freight', 'purchase', po.id, po.no,
    `修改采购单 ${po.no} 运费：${oldFreight} → ${freight} 元`,
    { oldFreight, freight, totalAmount: po.totalAmount },
  );
}

export function changePurchaseStatus(state, id, status, actor, extra = {}) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  const current = PURCHASE_STATUS[po.status];
  if (!current) return fail('采购单状态异常');
  if (!current.next.includes(status)) return fail(`不能从「${current.label}」变为「${PURCHASE_STATUS[status]?.label || status}」`);
  if (status === 'shipped') {
    po.shippingCompany = text(extra.shippingCompany ?? po.shippingCompany, 60);
    po.trackingNo = text(extra.trackingNo ?? po.trackingNo, 80);
  }
  if (status === 'received') {
    po.receivedAt = nowISO();
    const payNow = round2(Math.max(0, num(extra.paid, 0)));
    if (payNow > 0) {
      const unpaid = round2(Math.max(0, po.totalAmount - po.paid));
      if (payNow > unpaid + 0.005) {
        return fail(`本次付款 ${payNow} 元超过待付金额 ${unpaid} 元`);
      }
      po.payments.push(normalizePayment({
        date: dateISO(),
        amount: payNow,
        method: extra.method || '其他',
        note: '到货时付款',
        by: actorName(actor),
      }));
    }
  }
  if (status === 'cancelled') {
    po.cancelledAt = nowISO();
    po.cancelReason = text(extra.reason, 200);
  }
  const oldLabel = current.label;
  po.status = status;
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'purchase.status', 'purchase', po.id, po.no, `采购单 ${po.no}：${oldLabel} → ${PURCHASE_STATUS[status].label}`, { from: oldLabel, to: PURCHASE_STATUS[status].label });
}

/** 新增一笔采购付款流水。 */
export function addPurchasePayment(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能记付款');
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('本次付款金额必须大于 0');
  const unpaid = round2(Math.max(0, po.totalAmount - po.paid));
  if (amount > unpaid + 0.005) return fail(`本次付款 ${amount} 元超过待付金额 ${unpaid} 元`);
  if (!isDate(input.date)) return fail('请选择付款日期');
  po.payments.push(normalizePayment({
    date: input.date,
    amount,
    method: input.method,
    note: input.note,
    by: actorName(actor),
  }));
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'purchase.payment', 'purchase', po.id, po.no,
    `采购单 ${po.no} 付款 ${amount} 元（${input.method || '其他'}），累计 ${po.paid}/${po.totalAmount}`,
    { amount, paidAfter: po.paid, totalAmount: po.totalAmount },
  );
}

export function removePurchasePayment(state, id, paymentId, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  const payment = po.payments.find((p) => p.id === paymentId);
  if (!payment) return fail('付款记录不存在');
  po.payments = po.payments.filter((p) => p.id !== paymentId);
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(
    next, actor, 'purchase.payment.remove', 'purchase', po.id, po.no,
    `删除采购单 ${po.no} 的一笔付款 ${payment.amount} 元（${payment.date}）`,
    { amount: payment.amount, method: payment.method, date: payment.date },
  );
}

export function updatePurchasePayment(state, id, paid, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  const value = round2(Math.max(0, num(paid, 0)));
  if (value > po.totalAmount) return fail('付款金额不能超过采购金额');
  const diff = round2(value - po.paid);
  if (diff > 0) {
    return addPurchasePayment(next, id, { amount: diff, date: dateISO(), method: '其他', note: '手动补记付款' }, actor);
  }
  if (diff < 0) {
    return fail(`不能直接减少累计付款，请删除对应的付款记录（当前已付 ${po.paid} 元，目标 ${value} 元）`);
  }
  return { ok: true, state: next };
}

export function updateSettings(state, input, actor) {
  const next = clone(state);
  next.settings = makeSettings({ ...next.settings, ...input });
  return finalize(next, actor, 'settings.update', 'settings', '', '', '修改店铺信息');
}

/* ---------------- 统计 ---------------- */
export function periodStats(state, from, to) {
  const start = isDate(from) ? from : dateISO();
  const end = isDate(to) ? to : start;
  const sales = (state.sales || []).filter((s) => s.date >= start && s.date <= end && s.status !== 'cancelled' && s.status !== 'returned');
  const purchases = (state.purchases || []).filter((p) => p.date >= start && p.date <= end && p.status !== 'cancelled');
  const sum = (rows, key) => round2(rows.reduce((acc, row) => acc + num(row[key]), 0));
  // 跨月退货：退货记在退货月（returnOrders.date），原销售月保持原金额
  const returnsInRange = (state.returnOrders || []).filter((r) => r.date >= start && r.date <= end
    && (state.sales || []).some((s) => s.id === r.originalSaleId && s.status !== 'cancelled' && s.status !== 'returned'));
  const returnGoodsAll = round2(returnsInRange.reduce((acc, r) => acc + (r.items || []).reduce((x, i) => x + num(i.amount, 0), 0), 0));
  const returnFreight = round2(returnsInRange.reduce((acc, r) => acc + num(r.freight, 0), 0));
  const returnCost = round2(returnsInRange.reduce((acc, r) => {
    const sale = (state.sales || []).find((s) => s.id === r.originalSaleId);
    return acc + (r.items || []).reduce((x, i) => {
      const line = (sale?.lines || []).find((l) => l.id === i.lineId || l.productId === i.lineId);
      return x + num(i.qty, 0) * num(line?.unitCost, 0);
    }, 0);
  }, 0));
  const salesAmount = round2(sum(sales, 'totalAmount') - returnGoodsAll - returnFreight);
  const salesCost = round2(sum(sales, 'totalCost') - returnCost);
  // 毛利只算货品（运费由客户承担、不垫付），再单独扣采购运费；退货按退货月扣减货品毛利
  const grossProfit = round2(sales.reduce((acc, s) => acc + (num(s.goodsAmount, 0) - (num(s.totalCost, 0) - num(s.freightCost, 0))), 0)
    - (returnGoodsAll - returnCost));
  const purchaseAmount = sum(purchases, 'totalAmount');
  // 方案 C：采购运费单独列示，并从毛利中扣除（商品成本价保持不变）
  const purchaseFreight = sum(purchases, 'freight');
  const profit = round2(grossProfit - purchaseFreight);
  const receivable = round2(sales.reduce((acc, s) => acc + Math.max(0, num(s.netAmount, s.totalAmount) - s.received), 0));
  const payable = round2(purchases.reduce((acc, p) => acc + Math.max(0, p.totalAmount - p.paid), 0));
  const statusCounts = {};
  for (const key of Object.keys(SALE_STATUS)) statusCounts[key] = 0;
  for (const sale of state.sales || []) statusCounts[sale.status] = (statusCounts[sale.status] || 0) + 1;

  const dailyMap = new Map();
  for (const sale of sales) {
    const row = dailyMap.get(sale.date) || { date: sale.date, sales: 0, purchase: 0, profit: 0, orders: 0 };
    row.sales = round2(row.sales + num(sale.totalAmount));
    row.profit = round2(row.profit + num(sale.goodsAmount) - (num(sale.totalCost) - num(sale.freightCost)));
    row.orders += 1;
    dailyMap.set(sale.date, row);
  }
  for (const r of returnsInRange) {
    const row = dailyMap.get(r.date) || { date: r.date, sales: 0, purchase: 0, profit: 0, orders: 0 };
    const goods = round2((r.items || []).reduce((x, i) => x + num(i.amount, 0), 0));
    const cost = round2((() => {
      const sale = (state.sales || []).find((s) => s.id === r.originalSaleId);
      return (r.items || []).reduce((x, i) => {
        const line = (sale?.lines || []).find((l) => l.id === i.lineId || l.productId === i.lineId);
        return x + num(i.qty, 0) * num(line?.unitCost, 0);
      }, 0);
    })());
    row.sales = round2(row.sales + num(r.amount, 0));
    row.profit = round2(row.profit - (goods - cost));
    dailyMap.set(r.date, row);
  }
  for (const po of purchases) {
    const row = dailyMap.get(po.date) || { date: po.date, sales: 0, purchase: 0, profit: 0, orders: 0 };
    row.purchase = round2(row.purchase + po.totalAmount);
    // 采购运费按天从毛利中扣除，保证每日毛利与汇总口径一致
    row.profit = round2(row.profit - num(po.freight));
    row.orders += 1;
    dailyMap.set(po.date, row);
  }

  const productMap = new Map();
  for (const sale of sales) {
    for (const line of sale.lines) {
      const row = productMap.get(line.productId) || { productId: line.productId, code: line.code, name: line.name, unit: line.unit, qty: 0, amount: 0, profit: 0 };
      row.qty = round3(row.qty + num(line.qty, 0));
      row.amount = round2(row.amount + num(line.qty, 0) * num(line.price, 0));
      row.profit = round2(row.profit + num(line.qty, 0) * (num(line.price, 0) - num(line.unitCost, 0)));
      productMap.set(line.productId, row);
    }
  }
  const topProducts = [...productMap.values()].sort((a, b) => b.amount - a.amount);
  const customerMap = new Map();
  for (const sale of sales) {
    const row = customerMap.get(sale.customerId) || { customerId: sale.customerId, name: sale.customerName, amount: 0, orders: 0 };
    row.amount = round2(row.amount + num(sale.totalAmount));
    row.orders += 1;
    customerMap.set(sale.customerId, row);
  }
  const topCustomers = [...customerMap.values()].sort((a, b) => b.amount - a.amount);

  return {
    from: start,
    to: end,
    salesCount: sales.length,
    purchaseCount: purchases.length,
    salesAmount,
    salesCost,
    grossProfit,
    purchaseFreight,
    profit,
    margin: salesAmount > 0 ? profit / salesAmount : 0,
    purchaseAmount,
    receivable,
    payable,
    salesQty: round3(sales.reduce((acc, s) => acc + s.totalQty, 0)),
    purchaseQty: round3(purchases.reduce((acc, p) => acc + p.totalQty, 0)),
    statusCounts,
    daily: [...dailyMap.values()].sort((a, b) => (a.date < b.date ? 1 : -1)),
    topProducts,
    topCustomers,
  };
}

export function dashboardStats(state) {
  const today = dateISO();
  const monthStart = `${today.slice(0, 7)}-01`;
  const month = periodStats(state, monthStart, today);
  const todayStats = periodStats(state, today, today);
  const pendingPurchases = (state.purchases || []).filter((p) => ['pending', 'ordered'].includes(p.status));
  const readyToShip = (state.sales || []).filter((s) => s.status === 'processing');
  const recentSales = [...(state.sales || [])].sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`)).slice(0, 6);
  // 2.54.0 余额总账 KPI：待收 = Σ负余额；预收 = Σ正余额
  const balanceRows = customerBalances(state);
  const prepaid = round2(balanceRows.reduce((sum, row) => sum + Math.max(0, row.balance), 0));
  const owed = round2(balanceRows.reduce((sum, row) => sum + Math.max(0, -row.balance), 0));
  return {
    monthStart,
    today,
    month,
    todayStats,
    pendingPurchases,
    readyToShip,
    recentSales,
    saleStatusCounts: month.statusCounts,
    balanceSummary: {
      prepaid,
      owed,
      net: round2(prepaid - owed),
      rows: balanceRows,
    },
  };
}

export function auditList(state, limit = 200) {
  return [...(state.audit || [])].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** 返回给浏览器看的副本，绝不包含密码散列。 */
export function publicState(state) {
  const copy = clone(state);
  // 审计日志最多只带最近 60 条，完整日志走 /api/audit，避免状态包过大
  copy.audit = (copy.audit || []).slice(-60);
  copy.users = copy.users.map((u) => ({
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    active: u.active,
    createdAt: u.createdAt,
    lastLoginAt: u.lastLoginAt,
  }));
  return copy;
}
























