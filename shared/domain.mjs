/**
 * 轻仓礼盒 · 团队协作版业务逻辑
 * 轻资产模式：不管理仓库库存，围绕“客户订单 → 供应商采购 → 直发客户 → 收款”流转。
 * 所有写操作由服务端调用，保证三个人同时操作时不会互相覆盖。
 */

export const APP_VERSION = '2.99.1-simp.1';
export const SCHEMA_VERSION = 4;
export const MAX_AUDIT = 5000;
export const MAX_CHANGE_EVENTS = 20000;

/** 角色：管理员 / 业务员 / 只读（可登记收款） */
export const USER_ROLES = {
  admin: { label: '管理员', tone: 'amber' },
  sales: { label: '业务员', tone: 'blue' },
  readonly: { label: '只读 + 收款', tone: 'gray' },
};
export const ROLE_KEYS = Object.keys(USER_ROLES);

export const QUOTE_STATUS = {
  draft: { label: '草稿', tone: 'gray' },
  sent: { label: '已发送', tone: 'blue' },
  confirmed: { label: '已确认', tone: 'amber' },
  converted: { label: '已转订单', tone: 'green' },
  expired: { label: '已过期', tone: 'red' },
  cancelled: { label: '已作废', tone: 'gray' },
};

/** 收款方式，用于流水记录 */
export const PAYMENT_METHODS = ['微信', '支付宝', '银行转账', '现金', '其他'];

/** 采购付款方式 */
export const PAYOUT_METHODS = PAYMENT_METHODS;

export const SALE_STATUS = {
  pending: { label: '待确认', tone: 'amber', next: ['processing', 'returned', 'cancelled'] },
  processing: { label: '进行中', tone: 'blue', next: ['partial', 'shipped', 'completed', 'returned', 'cancelled'] },
  partial: { label: '已发货', tone: 'blue', next: ['shipped', 'completed', 'returned', 'cancelled'] },
  shipped: { label: '已发货', tone: 'green', next: ['completed', 'returned'] },
  completed: { label: '已完成', tone: 'green', next: ['returned'] },
  returned: { label: '已退货', tone: 'gray', next: ['shipped'] },
  cancelled: { label: '已取消', tone: 'gray', next: [] },
};

/** 旧状态迁移：采购中/待发货 合并为「处理中」 */
export const LEGACY_SALE_STATUS = { purchasing: 'processing', ready: 'processing' };

export const PURCHASE_STATUS = {
  pending: { label: '待下单', tone: 'amber', next: ['ordered', 'cancelled'] },
  ordered: { label: '供应商已发', tone: 'blue', next: ['received', 'shipped', 'cancelled'] },
  // 旧数据/旧接口兼容：新界面不再提供这两个状态的人工流转
  shipped: { label: '已发货（历史）', tone: 'blue', next: ['received', 'cancelled'], legacy: true },
  received: { label: '已到货（历史）', tone: 'green', next: [], legacy: true },
  cancelled: { label: '已取消', tone: 'gray', next: [] },
};

export const PRODUCT_CATEGORIES = ['礼盒', '单品', '包装'];

export function clone(value) {
  // 实测（3 万单、23.7MB 状态）：JSON 往返 171ms，structuredClone 266ms —— JSON 更快，保留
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
    autoPurchase: true,
    advanceLimit: round2(Math.max(0, num(input.advanceLimit, 0))),
    approvalAmount: round2(Math.max(0, num(input.approvalAmount, 0))),
    pushWebhook: text(input.pushWebhook, 300),
    pushEnabled: input.pushEnabled !== false,
    // v2.79（T31）：季度（端午/中秋/春节）。封账后该季单据只读，但历史永远可查、可导出
    seasons: Array.isArray(input.seasons) ? input.seasons.map((s) => ({
      id: text(s.id, 40),
      name: text(s.name, 40),
      startDate: isDate(s.startDate) ? s.startDate : '',
      endDate: isDate(s.endDate) ? s.endDate : '',
      closedAt: text(s.closedAt, 40),
      closedByName: text(s.closedByName, 60),
      createdAt: text(s.createdAt, 40),
    })).filter((s) => s.id && s.name) : [],
    activeSeasonId: text(input.activeSeasonId, 40),
    partialStatusMigratedAt: text(input.partialStatusMigratedAt, 40),
    fulfillmentsMigratedAt: text(input.fulfillmentsMigratedAt, 40),
  };
}

/* ---------------- 季度（v2.79 / T31） ---------------- */

/** 某个日期落在哪一季（没配季节或没命中返回 null） */
export function seasonOfDate(state, date) {
  const d = isDate(date) ? date : '';
  if (!d) return null;
  return (state.settings?.seasons || []).find((s) => s.startDate && s.endDate && d >= s.startDate && d <= s.endDate) || null;
}

/** 单据是否属于已封账的季度；返回错误文案或空串 */
function seasonLockError(state, date) {
  const season = seasonOfDate(state, date);
  if (season && season.closedAt) {
    return `「${season.name}」已封账（${season.closedAt.slice(0, 10)}），该季单据只读；需要修改请管理员先撤销封账`;
  }
  return '';
}

export function activateSeason(state, seasonId, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以切换当前季度');
  const next = clone(state);
  const season = (next.settings.seasons || []).find((s) => s.id === seasonId);
  if (!season) return fail('季度不存在');
  next.settings.activeSeasonId = season.id;
  return finalize(next, actor, 'season.activate', 'settings', season.id, season.name,
    `把当前季度切换为「${season.name}」（只影响新增单据的默认季度标记）`);
}

export function createSeason(state, input, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以新建季度');
  const next = clone(state);
  const name = text(input?.name, 40);
  if (!name) return fail('请填写季度名称，例如 2027 春节');
  const startDate = isDate(input?.startDate) ? input.startDate : '';
  const endDate = isDate(input?.endDate) ? input.endDate : '';
  if (!startDate || !endDate) return fail('请填写季度起止日期');
  if (startDate > endDate) return fail('开始日期不能晚于结束日期');
  const seasons = next.settings.seasons || [];
  if (seasons.some((s) => s.name === name)) return fail(`季度「${name}」已存在`);
  // 日期不能和现有季度重叠（否则封账规则会有歧义）
  const overlap = seasons.find((s) => s.startDate && s.endDate && !(endDate < s.startDate || startDate > s.endDate));
  if (overlap) return fail(`与已有季度「${overlap.name}」（${overlap.startDate} ~ ${overlap.endDate}）日期重叠`);
  const season = {
    id: newId('se'), name, startDate, endDate, closedAt: '', closedByName: '', createdAt: nowISO(),
  };
  next.settings.seasons = [...seasons, season];
  next.settings.activeSeasonId = season.id;
  return finalize(next, actor, 'season.create', 'settings', season.id, name,
    `新建季度「${name}」（${startDate} ~ ${endDate}），并设为当前季`);
}

export function closeSeason(state, seasonId, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以封账');
  const next = clone(state);
  const season = (next.settings.seasons || []).find((s) => s.id === seasonId);
  if (!season) return fail('季度不存在');
  if (season.closedAt) return fail(`「${season.name}」已经封账了`);
  season.closedAt = nowISO();
  season.closedByName = actorName(actor);
  return finalize(next, actor, 'season.close', 'settings', season.id, season.name,
    `封账「${season.name}」（${season.startDate} ~ ${season.endDate}）：该季单据改为只读，历史仍可查询导出`);
}

export function reopenSeason(state, seasonId, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以撤销封账');
  const next = clone(state);
  const season = (next.settings.seasons || []).find((s) => s.id === seasonId);
  if (!season) return fail('季度不存在');
  if (!season.closedAt) return fail(`「${season.name}」没有封账`);
  const had = season.closedAt;
  season.closedAt = '';
  season.closedByName = '';
  return finalize(next, actor, 'season.reopen', 'settings', season.id, season.name,
    `撤销封账「${season.name}」（原封账时间 ${had.slice(0, 10)}）：该季单据恢复可编辑`);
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
    receiptAllocations: [],
    // v4：报价单、锁价记录、采购汇总视图、变更事件；后续包裹/关闭剩余预留
    quotes: [],
    priceLocks: [],
    purchaseViews: [],
    purchasePayments: [],
    h5Queries: [],
    h5Tokens: [],
    changeEvents: [],
    packages: [],
    closeRemaining: [],
    adjustments: [],
    returnOrders: [],
    // 2.54.0 客户余额总账：现金退款支出单独记账，余额由单据派生
    refundPayouts: [],
    ledgerMigrated: false,
    ledgerMigratedAt: '',
    audit: [],
  };
}

function normalizeUser(raw) {
  const role = raw?.role === 'admin' ? 'admin'
    : raw?.role === 'readonly' ? 'readonly'
      : 'sales'; // member 是 v3 的旧角色，迁移为业务员
  return {
    id: text(raw?.id, 80) || newId('u'),
    username: text(raw?.username, 60).toLowerCase(),
    name: text(raw?.name, 60),
    role,
    active: raw?.active !== false,
    passwordHash: text(raw?.passwordHash, 256),
    passwordSalt: text(raw?.passwordSalt, 128),
    createdAt: typeof raw?.createdAt === 'string' ? raw.createdAt : nowISO(),
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : nowISO(),
    lastLoginAt: typeof raw?.lastLoginAt === 'string' ? raw.lastLoginAt : '',
  };
}

/** 旧测试/旧调用里的 member 当作业务员处理 */
export function roleOf(actor) {
  if (!actor) return '';
  if (actor.role === 'admin') return 'admin';
  if (actor.role === 'readonly') return 'readonly';
  return 'sales';
}
export function isAdmin(actor) { return roleOf(actor) === 'admin'; }
export function canManageBusiness(actor) { return ['admin', 'sales'].includes(roleOf(actor)); }
export function canRegisterReceipt(actor) { return Boolean(actor && (actor.id || actor.username)); }

/** v3 → v4：给历史销售行补供应商/剩余数量/锁价记录；可重复执行且不重复造锁 */
function migrateLegacySalesToV4(state) {
  if (!Array.isArray(state.sales)) return;
  const lockByItem = new Set((state.priceLocks || []).map((l) => l.orderItemId).filter(Boolean));
  // v2.91 压测：按销售单/商品建索引，避免每张单都 filter 全量锁价与 purchaseViews（8 万单时 O(n²)）
  const locksBySale = new Map();
  for (const lock of state.priceLocks || []) {
    if (!locksBySale.has(lock.salesOrderId)) locksBySale.set(lock.salesOrderId, []);
    locksBySale.get(lock.salesOrderId).push(lock);
  }
  const viewSaleIds = new Set((state.purchaseViews || []).map((v) => v.salesOrderId).filter(Boolean));
  const productById = new Map((state.products || []).map((p) => [p.id, p]));
  for (const sale of state.sales) {
    if (!sale.businessUserId && sale.createdBy) sale.businessUserId = sale.createdBy;
    if (!sale.supplierId) {
      const ids = [...new Set((sale.lines || []).map((l) => l.supplierId).filter(Boolean))];
      if (ids.length === 1) sale.supplierId = ids[0];
    }
    for (const line of sale.lines || []) {
      if (!line.supplierId) line.supplierId = text(productById.get(line.productId)?.supplierId, 80);
      if (line.remainingQty === undefined) line.remainingQty = round3(Math.max(0, num(line.qty, 0) - num(line.returnedQty, 0)));
      if (line.closedRemainingQty === undefined) line.closedRemainingQty = 0;
      if (!line.priceLockId && !lockByItem.has(line.id) && num(line.unitCost, 0) > 0) {
        const lock = {
          id: newId('pl'),
          quoteId: '',
          salesOrderId: sale.id,
          orderItemId: line.id,
          supplierId: line.supplierId || sale.supplierId || '',
          lockCostPrice: round2(num(line.unitCost, 0)),
          lockTime: sale.date || dateISO(),
          priceSource: 'legacy-migration',
          attachment: '',
          lockedBy: sale.createdBy || '',
          lockedByName: sale.createdByName || '历史迁移',
          actualCostPrice: null,
          actualRecordedAt: '',
          diffAmount: 0,
          diffNote: 'v3 历史数据迁移，成本取自原销售行',
          createdAt: nowISO(),
        };
        state.priceLocks.push(lock);
        if (!locksBySale.has(sale.id)) locksBySale.set(sale.id, []);
        locksBySale.get(sale.id).push(lock);
        line.priceLockId = lock.id;
        lockByItem.add(line.id);
      }
    }
    const saleLocks = locksBySale.get(sale.id) || [];
    if (saleLocks.length && !viewSaleIds.has(sale.id)) {
      ensurePurchaseViews(state, sale, saleLocks, { createPurchaseView: true });
      viewSaleIds.add(sale.id);
    }
  }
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
        fulfillmentId: text(i.fulfillmentId, 80),
        fulfillmentNo: text(i.fulfillmentNo, 40),
        supplierId: text(i.supplierId, 80),
        supplierName: text(i.supplierName, 120),
      })),
      freight: round2(num(r.freight, 0)),
      amount: round2(num(r.amount, 0)),
      refundNo: text(r.refundNo, 40),
      refundShortfall: round2(Math.max(0, num(r.refundShortfall, 0))),
      reason: text(r.reason, 200),
      by: text(r.by, 60),
      at: typeof r.at === 'string' ? r.at : nowISO(),
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : nowISO(),
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : nowISO(),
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
      settleType: text(item.settleType, 40) || '现结',
      accountDays: Math.max(0, Math.floor(num(item.accountDays, 0))),
      invoiceCapability: text(item.invoiceCapability, 40),
      supportInsertCard: item.supportInsertCard === true,
      leadTime: text(item.leadTime, 60),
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
      type: text(item.type, 40) || '终端客户',
      settleType: text(item.settleType, 40) || '现结',
      creditLimit: round2(Math.max(0, num(item.creditLimit, 0))),
      creditDays: Math.max(0, Math.floor(num(item.creditDays, 0))),
      addresses: (Array.isArray(item.addresses) ? item.addresses : []).filter((a) => a && typeof a === 'object').map((a) => ({
        id: text(a.id, 80) || newId('ca'),
        receiver: text(a.receiver, 60),
        phone: text(a.phone, 40),
        region: text(a.region, 100),
        address: text(a.address, 200),
        tag: text(a.tag, 40),
        useCount: Math.max(0, Math.floor(num(a.useCount, 0))),
        lastUsedAt: typeof a.lastUsedAt === 'string' ? a.lastUsedAt : '',
      })),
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
      costPrice: round2(Math.max(0, num(item.costPrice ?? item.supplyPrice, 0))),
      supplyPrice: round2(Math.max(0, num(item.supplyPrice ?? item.costPrice, 0))),
      moq: Math.max(0, Math.floor(num(item.moq, 1))) || 1,
      ladderPrice: Array.isArray(item.ladderPrice) ? item.ladderPrice : [],
      lastPriceUpdateAt: typeof item.lastPriceUpdateAt === 'string' ? item.lastPriceUpdateAt : '',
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
          remainingQty: round3(Math.max(0, num(line.remainingQty, num(line.qty, 0) - num(line.returnedQty, 0)))),
          closedRemainingQty: round3(Math.max(0, num(line.closedRemainingQty, 0))),
          amount: 0,
          unitCost: round2(num(line.unitCost, product?.costPrice ?? 0)),
          cost: 0,
          supplierId: text(line.supplierId ?? product?.supplierId, 80),
          estFreight: round2(Math.max(0, num(line.estFreight, 0))),
          priceLockId: text(line.priceLockId, 80),
          cardContent: text(line.cardContent, 500),
          attachment: text(line.attachment, 300),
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
      orderGroupNo: text(item.orderGroupNo, 40),
      quoteId: text(item.quoteId, 80),
      supplierId: text(item.supplierId, 80),
      businessUserId: text(item.businessUserId, 80),
      creditWarning: text(item.creditWarning, 300),
      advanceWarning: text(item.advanceWarning, 300),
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
          fulfillmentId: text(y.fulfillmentId, 80),
          fulfillmentNo: text(y.fulfillmentNo, 40),
          supplierId: text(y.supplierId, 80),
          supplierName: text(y.supplierName, 120),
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
      supplierShipments: (Array.isArray(item.supplierShipments) ? item.supplierShipments : []).filter((x) => x && typeof x === 'object').map((x) => ({
        supplierId: text(x.supplierId, 80),
        supplierName: text(x.supplierName, 120),
        company: text(x.company, 60),
        trackingNo: text(x.trackingNo, 80),
        shippedAt: typeof x.shippedAt === 'string' ? x.shippedAt : '',
      })),
      fulfillments: (Array.isArray(item.fulfillments) ? item.fulfillments : []).filter((f) => f && typeof f === 'object').map((f) => ({
        id: text(f.id, 80) || newId('ff'),
        no: text(f.no, 40),
        parentSaleId: text(f.parentSaleId, 80),
        parentSaleNo: text(f.parentSaleNo, 40),
        supplierId: text(f.supplierId, 80),
        supplierName: text(f.supplierName, 120),
        lineIds: (Array.isArray(f.lineIds) ? f.lineIds : []).map((x) => text(x, 80)).filter(Boolean),
        actualFreight: round2(Math.max(0, num(f.actualFreight, 0))),
        status: text(f.status, 20) || 'pending',
        note: text(f.note, 300),
        createdAt: typeof f.createdAt === 'string' ? f.createdAt : nowISO(),
        updatedAt: typeof f.updatedAt === 'string' ? f.updatedAt : nowISO(),
      })),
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
    let resolvedSupplier = supplier;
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
          returnedQty: round3(Math.max(0, num(line.returnedQty, 0))),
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
    const linkedSale = state.sales.find((s) => s.id === text(item.salesId, 80));
    const linkedCustomer = state.customers.find((c) => c.id === text(item.customerId ?? linkedSale?.customerId, 80));
    // 旧自动采购单使用 AUTO 供应商：销售行只有一个真实供应商时，自动归到该供应商，方便对账
    if (linkedSale && (!resolvedSupplier || resolvedSupplier.code === 'AUTO' || resolvedSupplier.name === '自动采购')) {
      const ids = [...new Set(linkedSale.lines.map((l) => l.supplierId || state.products.find((p) => p.id === l.productId)?.supplierId).filter(Boolean))];
      if (ids.length === 1) {
        const real = state.suppliers.find((s) => s.id === ids[0]);
        if (real) resolvedSupplier = real;
      }
    }
    state.purchases.push({
      id: text(item.id, 80) || newId('po'),
      no: text(item.no, 40),
      date: isDate(item.date) ? item.date : dateISO(),
      supplierId: resolvedSupplier?.id || text(item.supplierId, 80),
      supplierName: resolvedSupplier?.name || text(item.supplierName, 120),
      fulfillmentId: text(item.fulfillmentId, 80),
      fulfillmentNo: text(item.fulfillmentNo, 40),
      salesId: text(item.salesId, 80),
      salesNo: text(item.salesNo, 40),
      customerId: text(item.customerId ?? linkedSale?.customerId, 80),
      customerName: text(item.customerName ?? linkedSale?.customerName ?? linkedCustomer?.name, 120),
      orderGroupNo: text(item.orderGroupNo ?? linkedSale?.orderGroupNo, 40),
      saleTotalAmount: round2(num(item.saleTotalAmount, linkedSale?.totalAmount ?? 0)),
      status: ['shipped', 'received'].includes(item.status) ? 'ordered' : (PURCHASE_STATUS[item.status] ? item.status : 'pending'),
      legacyStatus: ['shipped', 'received'].includes(item.status) ? item.status : '',
      lines,
      goodsAmount: 0,
      freight: round2(Math.max(0, num(item.freight, 0))),
      // 旧数据没有这两个标记：按备注推断自动采购，运费 > 0 时视为销售单带入
      freightAuto: item.freightAuto === true || (item.autoGenerated === true && num(item.freight, 0) > 0),
      autoGenerated: item.autoGenerated === true
        || (Boolean(text(item.salesId, 80)) && /自动生成/.test(String(item.note || ''))),
      returns: (Array.isArray(item.returns) ? item.returns : []).filter((r) => r && typeof r === 'object').map((r) => ({
        id: text(r.id, 80) || newId('prt'),
        no: text(r.no, 40),
        date: isDate(r.date) ? r.date : dateISO(),
        items: (Array.isArray(r.items) ? r.items : []).map((x) => ({
          lineId: text(x.lineId, 80), code: text(x.code, 60), name: text(x.name, 120),
          qty: round3(num(x.qty, 0)), cost: round2(num(x.cost, 0)), amount: round2(num(x.amount, 0)),
        })),
        goodsAmount: round2(num(r.goodsAmount, 0)), freight: round2(num(r.freight, 0)),
        amount: round2(num(r.amount, 0)), reason: text(r.reason, 200),
        status: ['pending', 'approved', 'rejected'].includes(r.status) ? r.status : 'approved',
        by: text(r.by, 60), byId: text(r.byId, 80), at: typeof r.at === 'string' ? r.at : nowISO(),
        approvedAt: typeof r.approvedAt === 'string' ? r.approvedAt : '', approvedBy: text(r.approvedBy, 60), approvedById: text(r.approvedById, 80),
        rejectedAt: typeof r.rejectedAt === 'string' ? r.rejectedAt : '', rejectedBy: text(r.rejectedBy, 60), rejectedById: text(r.rejectedById, 80),
        rejectReason: text(r.rejectReason, 200), approvalNote: text(r.approvalNote, 200),
        resultReadBy: (Array.isArray(r.resultReadBy) ? r.resultReadBy : []).map((x) => text(x, 80)).filter(Boolean),
        updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : nowISO(),
      })),
      returnedFreight: round2(Math.max(0, num(item.returnedFreight, 0))),
      returnedGoodsAmount: round2(Math.max(0, num(item.returnedGoodsAmount, 0))),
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
  // ---------- v4 报价单 / 锁价记录 / 采购汇总视图 / 变更事件 ----------
  state.quotes = (Array.isArray(raw.quotes) ? raw.quotes : [])
    .filter((q) => q && typeof q === 'object')
    .map((q) => {
      const customer = state.customers.find((c) => c.id === q.customerId);
      const items = (Array.isArray(q.items) ? q.items : []).filter((i) => i && typeof i === 'object').map((i) => {
        const product = productById.get(String(i.productId || ''));
        const supplierId = text(i.supplierId ?? product?.supplierId, 80);
        return {
          id: text(i.id, 80) || newId('qi'),
          productId: String(i.productId || ''),
          name: text(i.name ?? product?.name, 120),
          spec: text(i.spec ?? product?.spec, 100),
          unit: text(i.unit ?? product?.unit, 20) || '盒',
          qty: round3(Math.max(0, num(i.qty, 1))),
          unitPrice: round2(Math.max(0, num(i.unitPrice ?? product?.salePrice, 0))),
          costPrice: round2(Math.max(0, num(i.costPrice ?? product?.costPrice ?? product?.supplyPrice, 0))),
          supplierId,
          supplierName: text(i.supplierName ?? state.suppliers.find((s) => s.id === supplierId)?.name, 120),
          note: text(i.note, 300),
        };
      });
      return {
        id: text(q.id, 80) || newId('q'),
        no: text(q.no, 40),
        customerId: text(q.customerId, 80),
        customerName: text(q.customerName ?? customer?.name, 120),
        status: QUOTE_STATUS[q.status] ? q.status : 'draft',
        validUntil: isDate(q.validUntil) ? q.validUntil : '',
        freight: round2(Math.max(0, num(q.freight, 0))),
        taxNote: text(q.taxNote, 200),
        businessUserId: text(q.businessUserId, 80),
        businessUserName: text(q.businessUserName, 60),
        items,
        orderGroupNo: text(q.orderGroupNo, 40),
        convertedSaleIds: (Array.isArray(q.convertedSaleIds) ? q.convertedSaleIds : []).map((x) => String(x)),
        confirmedAt: typeof q.confirmedAt === 'string' ? q.confirmedAt : '',
        convertedAt: typeof q.convertedAt === 'string' ? q.convertedAt : '',
        note: text(q.note, 500),
        createdBy: text(q.createdBy, 80),
        createdByName: text(q.createdByName, 60),
        updatedBy: text(q.updatedBy, 80),
        updatedByName: text(q.updatedByName, 60),
        createdAt: typeof q.createdAt === 'string' ? q.createdAt : nowISO(),
        updatedAt: typeof q.updatedAt === 'string' ? q.updatedAt : nowISO(),
      };
    });

  state.priceLocks = (Array.isArray(raw.priceLocks) ? raw.priceLocks : [])
    .filter((l) => l && typeof l === 'object')
    .map((l) => {
      const cost = round2(Math.max(0, num(l.lockCostPrice, 0)));
      const actual = l.actualCostPrice === null || l.actualCostPrice === undefined || l.actualCostPrice === ''
        ? null : round2(Math.max(0, num(l.actualCostPrice, 0)));
      return {
        id: text(l.id, 80) || newId('pl'),
        quoteId: text(l.quoteId, 80),
        salesOrderId: text(l.salesOrderId, 80),
        orderItemId: text(l.orderItemId, 80),
        supplierId: text(l.supplierId, 80),
        lockCostPrice: cost,
        lockTime: isDate(l.lockTime) ? l.lockTime : dateISO(),
        priceSource: text(l.priceSource, 40) || 'manual',
        attachment: text(l.attachment, 300),
        lockedBy: text(l.lockedBy, 80),
        lockedByName: text(l.lockedByName, 60),
        actualCostPrice: actual,
        actualRecordedAt: typeof l.actualRecordedAt === 'string' ? l.actualRecordedAt : '',
        diffAmount: round2(actual === null ? 0 : actual - cost),
        diffNote: text(l.diffNote, 300),
        createdAt: typeof l.createdAt === 'string' ? l.createdAt : nowISO(),
      };
    });

  state.purchaseViews = (Array.isArray(raw.purchaseViews) ? raw.purchaseViews : [])
    .filter((v) => v && typeof v === 'object')
    .map((v) => ({
      id: text(v.id, 80) || newId('pv'),
      no: text(v.no, 40),
      salesOrderId: text(v.salesOrderId, 80),
      salesOrderNo: text(v.salesOrderNo, 40),
      supplierId: text(v.supplierId, 80),
      supplierName: text(v.supplierName, 120),
      lockIds: (Array.isArray(v.lockIds) ? v.lockIds : []).map((x) => String(x)),
      totalQty: round3(num(v.totalQty, 0)),
      totalCost: round2(num(v.totalCost, 0)),
      freight: round2(num(v.freight, 0)),
      paid: round2(Math.max(0, num(v.paid, 0))),
      orderChannel: text(v.orderChannel, 20) || 'system',
      pushedAt: typeof v.pushedAt === 'string' ? v.pushedAt : '',
      paymentStatus: text(v.paymentStatus, 20) || 'unpaid',
      note: text(v.note, 300),
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : nowISO(),
    }));

  state.purchasePayments = (Array.isArray(raw.purchasePayments) ? raw.purchasePayments : [])
    .filter((p) => p && typeof p === 'object' && num(p.amount, 0) > 0)
    .map((p) => ({
      id: text(p.id, 80) || newId('pp'),
      viewId: text(p.viewId, 80),
      supplierId: text(p.supplierId, 80),
      amount: round2(num(p.amount, 0)),
      date: isDate(p.date) ? p.date : dateISO(),
      method: PAYMENT_METHODS.includes(p.method) ? p.method : (text(p.method, 20) || '其他'),
      note: text(p.note, 200),
      by: text(p.by, 60),
      at: typeof p.at === 'string' ? p.at : nowISO(),
    }));

  state.changeEvents = (Array.isArray(raw.changeEvents) ? raw.changeEvents : [])
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({
      id: text(e.id, 80) || newId('ce'),
      entityType: text(e.entityType, 40),
      entityId: text(e.entityId, 80),
      field: text(e.field, 80),
      before: e.before === undefined ? null : e.before,
      after: e.after === undefined ? null : e.after,
      reason: text(e.reason, 300),
      action: text(e.action, 60),
      operatorId: text(e.operatorId, 80),
      operatorName: text(e.operatorName, 60),
      at: typeof e.at === 'string' ? e.at : nowISO(),
    }));

  state.h5Queries = (Array.isArray(raw.h5Queries) ? raw.h5Queries : [])
    .filter((q) => q && typeof q === 'object')
    .map((q) => ({
      id: text(q.id, 80) || newId('h5'),
      no: text(q.no, 60),
      ip: text(q.ip, 80),
      ok: q.ok !== false,
      reason: text(q.reason, 200),
      via: q.via === 'token' ? 'token' : 'code',
      at: typeof q.at === 'string' ? q.at : nowISO(),
    })).slice(-1000);

  state.h5Tokens = (Array.isArray(raw.h5Tokens) ? raw.h5Tokens : [])
    .filter((t) => t && typeof t === 'object' && t.token)
    .slice(-500);

  // v4 Phase 2：包裹、关闭剩余、调整项
  state.packages = (Array.isArray(raw.packages) ? raw.packages : [])
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({
      id: text(p.id, 80) || newId('pk'),
      no: text(p.no, 40),
      orderItemId: text(p.orderItemId, 80),
      salesOrderId: text(p.salesOrderId, 80),
      fulfillmentId: text(p.fulfillmentId, 80),
      fulfillmentNo: text(p.fulfillmentNo, 40),
      supplierId: text(p.supplierId, 80),
      qty: round3(Math.max(0, num(p.qty, 0))),
      receiver: text(p.receiver, 60),
      phone: text(p.phone, 40),
      region: text(p.region, 100),
      address: text(p.address, 200),
      status: ['pending', 'shipped', 'signed', 'exception', 'void'].includes(p.status) ? p.status : 'pending',
      expressCompany: text(p.expressCompany, 60),
      expressNo: text(p.expressNo, 80),
      freight: round2(Math.max(0, num(p.freight, 0))),
      shippedAt: typeof p.shippedAt === 'string' ? p.shippedAt : '',
      signedAt: typeof p.signedAt === 'string' ? p.signedAt : '',
      proof: text(p.proof, 300),
      exceptionReason: text(p.exceptionReason, 300),
      source: text(p.source, 30) || 'address-import',
      createdBy: text(p.createdBy, 80),
      createdAt: typeof p.createdAt === 'string' ? p.createdAt : nowISO(),
      updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : nowISO(),
    }));

  state.closeRemaining = (Array.isArray(raw.closeRemaining) ? raw.closeRemaining : [])
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({
      id: text(c.id, 80) || newId('cr'),
      salesOrderId: text(c.salesOrderId, 80),
      orderItemId: text(c.orderItemId, 80),
      qty: round3(Math.max(0, num(c.qty, 0))),
      reason: text(c.reason, 300),
      refundOrReturn: text(c.refundOrReturn, 20) || 'none',
      adjustmentId: text(c.adjustmentId, 80),
      operator: text(c.operator, 60),
      at: typeof c.at === 'string' ? c.at : nowISO(),
    }));

  state.adjustments = (Array.isArray(raw.adjustments) ? raw.adjustments : [])
    .filter((a) => a && typeof a === 'object')
    .map((a) => ({
      id: text(a.id, 80) || newId('adj'),
      type: text(a.type, 30),
      entityType: text(a.entityType, 30),
      entityId: text(a.entityId, 80),
      amount: round2(num(a.amount, 0)),
      note: text(a.note, 300),
      operator: text(a.operator, 60),
      at: typeof a.at === 'string' ? a.at : nowISO(),
    }));

  // 旧销售单补 v4 字段 + 锁价记录（历史迁移只做一次，已有锁价不重复）
  migrateLegacySalesToV4(state);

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
      reversedAt: typeof item.reversedAt === 'string' ? item.reversedAt : '',
      reversedBy: text(item.reversedBy, 60),
      reversalReason: text(item.reversalReason, 200),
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
  state.sequences = raw.sequences && typeof raw.sequences === 'object' && !Array.isArray(raw.sequences) ? { ...raw.sequences } : {};
  seedDocumentSequences(state);

  // 引用不存在的供应商时保留空值，避免静默删数据。
  for (const p of state.products) if (p.supplierId && !supplierIds.has(p.supplierId)) p.supplierId = '';
  for (const s of state.sales) if (s.customerId && !customerIds.has(s.customerId)) s.customerId = '';
  // 原销售单已删除时，清掉它的采购汇总和付款，避免供应商对账里残留「已删除的付款」
  const existingSaleIds = new Set(state.sales.map((s) => s.id));
  removePurchaseViews(state, (v) => !existingSaleIds.has(v.salesOrderId));
  recalcAll(state);
  return state;
}

export function validateState(state) {
  const errors = [];
  if (!state || typeof state !== 'object') return ['数据格式不正确'];
  for (const key of ['users', 'suppliers', 'customers', 'products', 'sales', 'purchases', 'audit', 'quotes', 'priceLocks', 'purchaseViews', 'purchasePayments', 'changeEvents', 'packages', 'closeRemaining', 'adjustments', 'h5Queries', 'h5Tokens']) {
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
    if (!['admin', 'sales', 'readonly', 'member'].includes(u.role)) errors.push(`账号角色不正确：${u.username}`);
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

/**
 * v4 数据迁移：把旧的「部分发货 partial」合并为「已发货 shipped」。
 * 包裹数量、剩余可发、收款、退货都不动；只改状态字面值，并留迁移标记。
 * 调用方负责持久化。
 */
export function migratePartialStatuses(state) {
  let count = 0;
  for (const sale of state.sales || []) {
    if (sale.status === 'partial') {
      sale.status = 'shipped';
      sale.statusMigratedFrom = 'partial';
      sale.updatedAt = nowISO();
      count += 1;
    }
  }
  if (count > 0) {
    state.settings = state.settings || {};
    state.settings.partialStatusMigratedAt = nowISO();
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAt = nowISO();
  }
  return count;
}

export function migrateFulfillments(state) {
  let count = 0;
  for (const sale of state.sales || []) {
    const before = Array.isArray(sale.fulfillments) ? sale.fulfillments.length : -1;
    const children = ensureSaleFulfillments(state, sale);
    if (before !== children.length) count += 1;
    for (const purchase of (state.purchases || []).filter((p) => p.salesId === sale.id && !p.fulfillmentId)) {
      const child = children.find((f) => f.supplierId === purchase.supplierId);
      if (child) {
        purchase.fulfillmentId = child.id;
        purchase.fulfillmentNo = child.no;
        purchase.updatedAt = nowISO();
        count += 1;
      }
    }
    for (const child of children) {
      child.actualFreight = round2((state.purchases || [])
        .filter((p) => p.salesId === sale.id && p.status !== 'cancelled' && p.fulfillmentId === child.id)
        .reduce((sum, p) => sum + num(p.freight, 0), 0));
    }
    for (const pkg of (state.packages || []).filter((p) => p.salesOrderId === sale.id && !p.fulfillmentId)) {
      const line = (sale.lines || []).find((l) => l.id === pkg.orderItemId);
      const child = line ? children.find((f) => f.supplierId === lineSupplierIdOf(state, line)) : null;
      if (child) {
        pkg.fulfillmentId = child.id;
        pkg.fulfillmentNo = child.no;
        pkg.updatedAt = nowISO();
        count += 1;
      }
    }
  }
  for (const ret of state.returnOrders || []) {
    for (const item of ret.items || []) {
      if (item.fulfillmentId) continue;
      const sale = (state.sales || []).find((s) => s.id === ret.originalSaleId);
      const line = sale?.lines?.find((l) => l.id === item.lineId || l.productId === item.lineId);
      const child = line ? (sale.fulfillments || []).find((f) => f.supplierId === lineSupplierIdOf(state, line)) : null;
      if (child) {
        item.fulfillmentId = child.id;
        item.fulfillmentNo = child.no;
        item.supplierName = child.supplierName;
        ret.updatedAt = nowISO();
        count += 1;
      }
    }
  }
  if (count > 0) {
    state.settings = state.settings || {};
    state.settings.fulfillmentsMigratedAt = nowISO();
    state.revision = Number(state.revision || 0) + 1;
    state.updatedAt = nowISO();
  }
  return count;
}

/**
 * 销售单履约状态：以包裹为唯一事实来源，自动推导。
 * 待确认/进行中/已发货/已完成；部分发货不再作为独立状态，仍用剩余数量显示进度。
 * 取消、退货、已完成不自动回退。
 */
export function saleFulfillmentStatus(state, sale, packageList = null) {
  if (!sale) return 'pending';
  if (['cancelled', 'returned', 'completed'].includes(sale.status)) return sale.status;
  const packages = packageList || (state.packages || []).filter((p) => p.salesOrderId === sale.id && p.status !== 'void');
  if (!packages.length) {
    if (sale.shippedAt) return 'shipped';
    if (sale.status === 'partial') return 'processing';
    return sale.status === 'pending' ? 'pending' : 'processing';
  }
  const statuses = packages.map((p) => p.status);
  if (statuses.every((s) => s === 'signed')) return 'completed';
  if (statuses.every((s) => ['shipped', 'signed'].includes(s))) return 'shipped';
  if (statuses.some((s) => ['shipped', 'signed'].includes(s))) return 'shipped';
  return sale.status === 'pending' ? 'pending' : 'processing';
}

function syncSaleFulfillment(state, sale, packageList = null) {
  if (!sale || ['cancelled', 'returned', 'completed'].includes(sale.status)) return;
  const target = saleFulfillmentStatus(state, sale, packageList);
  if (!target || target === sale.status) return;
  sale.status = target;
  sale.updatedAt = nowISO();
  if (target === 'completed') sale.completedAt = sale.completedAt || nowISO();
  if (['partial', 'shipped'].includes(target) && !sale.shippedAt) {
    const packages = packageList || (state.packages || []);
    const shipped = packages.find((p) => p.salesOrderId === sale.id && p.shippedAt);
    sale.shippedAt = shipped?.shippedAt || nowISO();
  }
}

function recalcPurchaseCore(po, productById) {
  if (!Array.isArray(po.returns)) po.returns = [];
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
    line.returnedQty = round3(Math.max(0, Math.min(line.qty, num(line.returnedQty, 0))));
    line.amount = round2(Math.max(0, line.qty - line.returnedQty) * line.cost);
  }
  po.totalQty = round3((po.lines || []).reduce((sum, line) => sum + Math.max(0, line.qty - line.returnedQty), 0));
  po.returnedQty = round3((po.lines || []).reduce((sum, line) => sum + line.returnedQty, 0));
  po.goodsAmount = round2((po.lines || []).reduce((sum, line) => sum + line.amount, 0));
  po.freight = round2(Math.max(0, num(po.freight, 0)));
  po.returnedFreight = round2(Math.max(0, num(po.returnedFreight, 0)));
  po.returnedGoodsAmount = round2((po.lines || []).reduce((sum, line) => sum + line.returnedQty * line.cost, 0));
  // 采购运费由我方承担：计入采购总成本（应付供应商/物流）；退货时供应商退回的运费冲减
  po.totalAmount = round2(po.goodsAmount + Math.max(0, po.freight - po.returnedFreight));
  if (!Array.isArray(po.payments)) po.payments = [];
  po.paid = round2(po.payments.reduce((sum, p) => sum + num(p.amount, 0), 0));
}

function recalcSaleCore(sale, productById, receiptPayments, locksBySale, purchasesBySale, packagesBySale) {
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
  // 商品毛利：只算货品，不含运费；方案 C 的最终毛利在采购单归一后按「销售总额 − 实际成本」重算
  sale.goodsProfit = round2(sale.goodsAmount - sale.returnedGoodsAmount - (sale.totalCost - sale.returnedCost - sale.freightCost));
  // 部分退货后：净额 = 原金额 − 已退金额，净成本按退回数量扣减，报表用净额
  sale.netAmount = round2(sale.totalAmount - num(sale.returnedAmount, 0));
  sale.netCost = round2(sale.totalCost - sale.returnedCost);
  sale.netProfit = round2(sale.netAmount - sale.netCost);
  sale.payments = receiptPayments.get(sale.id) || [];
  // 收款总额始终由收款单核销明细汇总，避免覆盖式修改导致账实不符
  sale.received = round2(sale.payments.reduce((sum, p) => sum + num(p.amount, 0), 0));
  // v4 锁价成本/预估毛利：优先取锁价记录，没有锁价时退回行成本快照
  const saleLocks = locksBySale.get(sale.id) || [];
  const lockByItem = new Map(saleLocks.map((l) => [l.orderItemId, l]));
  sale.lockedCost = round2((sale.lines || []).reduce((sum, line) => {
    const lock = lockByItem.get(line.id);
    return sum + num(line.qty, 0) * num(lock ? lock.lockCostPrice : line.unitCost, 0);
  }, 0));
  sale.estimatedProfit = round2(sale.netAmount - sale.lockedCost - num(sale.freightCost, 0));
  // 方案 C：销售单毛利 = 销售净额 − 实际成本。
  // 有关联采购单（未取消）时用采购总额（商品实际成本 + 实际采购运费）；没有关联采购单时用商品成本快照 + 实付运费兜底。
  const linked = purchasesBySale.get(sale.id) || [];
  const goodsCost = (sale.lines || []).reduce((sum, line) => sum + num(line.unitCost, 0) * num(line.qty, 0), 0);
  const linkedFreight = round2(linked.reduce((sum, p) => sum + Math.max(0, num(p.freight, 0) - num(p.returnedFreight, 0)), 0));
  const linkedTotal = round2(linked.reduce((sum, p) => sum + num(p.totalAmount, 0), 0));
  const saleFreight = round2(Math.max(0, num(sale.freightCost, 0)));
  const actualFreightCost = linked.length
    ? (linkedFreight > 0 ? linkedFreight : saleFreight)
    : saleFreight;
  sale.actualFreightCost = round2(actualFreightCost);
  sale.actualCost = linked.length
    ? round2(linkedTotal + Math.max(0, actualFreightCost - linkedFreight))
    : round2(goodsCost + saleFreight);
  sale.actualGoodsCost = round2(sale.actualCost - sale.actualFreightCost);
  sale.profit = round2(num(sale.netAmount, 0) - sale.actualCost);
  sale.netProfit = sale.profit;
  syncSaleFulfillment({ packages: [] }, sale, packagesBySale.get(sale.id) || []);
}

/** 把收款单里的核销明细同步成独立核销台账（收款单仍是金额事实来源）。 */
function syncReceiptAllocations(state) {
  const rows = [];
  for (const receipt of state.receipts || []) {
    for (const alloc of receipt.allocations || []) {
      const sale = (state.sales || []).find((s) => s.id === alloc.saleId);
      rows.push({
        id: alloc.id || `${receipt.id}:${alloc.saleId}:${alloc.amount}`,
        receiptId: receipt.id, receiptNo: receipt.no, receiptDate: receipt.date,
        receiptCancelledAt: receipt.cancelledAt || '',
        customerId: receipt.customerId || '', customerName: receipt.customerName || '',
        saleId: alloc.saleId || '', saleNo: alloc.saleNo || sale?.no || '', saleDate: sale?.date || '',
        amount: round2(num(alloc.amount, 0)), method: receipt.method || '',
        operator: alloc.by || receipt.createdByName || '', at: alloc.at || '',
      });
    }
  }
  state.receiptAllocations = rows;
}

export function recalcAll(state) {
  const productById = new Map((state.products || []).map((p) => [p.id, p]));
  // 收款总额由收款单的核销明细汇总，sale.payments 只是给界面看的镜像
  const receiptPayments = new Map();
  // v2.91 压测：按销售单建索引，避免每张单都 filter 全量锁价/采购/包裹（8 万单时是 O(n²)）
  const locksBySale = new Map();
  for (const lock of state.priceLocks || []) {
    if (!locksBySale.has(lock.salesOrderId)) locksBySale.set(lock.salesOrderId, []);
    locksBySale.get(lock.salesOrderId).push(lock);
  }
  const purchasesBySale = new Map();
  for (const po of state.purchases || []) {
    if (po.status === 'cancelled') continue;
    if (!purchasesBySale.has(po.salesId)) purchasesBySale.set(po.salesId, []);
    purchasesBySale.get(po.salesId).push(po);
  }
  const packagesBySale = new Map();
  for (const pkg of state.packages || []) {
    if (pkg.status === 'void') continue;
    if (!packagesBySale.has(pkg.salesOrderId)) packagesBySale.set(pkg.salesOrderId, []);
    packagesBySale.get(pkg.salesOrderId).push(pkg);
  }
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
  for (const po of state.purchases || []) recalcPurchaseCore(po, productById);
  for (const sale of state.sales || []) {
    recalcSaleCore(sale, productById, receiptPayments, locksBySale, purchasesBySale, packagesBySale);
  }
  for (const view of state.purchaseViews || []) {
    view.paid = round2((state.purchasePayments || []).filter((p) => p.viewId === view.id).reduce((sum, p) => sum + num(p.amount, 0), 0));
    view.paymentStatus = view.paid <= 0.005 ? 'unpaid' : view.paid >= num(view.totalCost, 0) + num(view.freight, 0) - 0.005 ? 'paid' : 'partial';
  }
  syncReceiptAllocations(state);
  return state;
}

/**
 * 只重算一张销售单（含它的关联采购单、核销、锁价、包裹）。
 * v2.93：给「新建销售单」这类只影响一张单的动作用，避免 recalcAll 全量扫。
 */
export function recalcSale(state, saleId, options = {}) {
  const sale = (state.sales || []).find((s) => s.id === saleId);
  if (!sale) return;
  const productById = new Map((state.products || []).map((p) => [p.id, p]));
  const purchasesBySale = new Map();
  const linked = (state.purchases || []).filter((po) => po.salesId === saleId && po.status !== 'cancelled');
  if (!options.skipPurchaseRecalc) {
    for (const po of linked) recalcPurchaseCore(po, productById);
  }
  purchasesBySale.set(saleId, linked);
  const payments = [];
  for (const receipt of state.receipts || []) {
    if (receipt.cancelledAt) continue;
    for (const alloc of receipt.allocations || []) {
      if (alloc.saleId !== saleId) continue;
      const amount = round2(num(alloc.amount, 0));
      if (!(amount > 0)) continue;
      payments.push({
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
  const receiptPayments = new Map([[saleId, payments]]);
  const locksBySale = new Map([[saleId, (state.priceLocks || []).filter((l) => l.salesOrderId === saleId)]]);
  const packagesBySale = new Map([[saleId, (state.packages || []).filter((p) => p.salesOrderId === saleId && p.status !== 'void')]]);
  recalcSaleCore(sale, productById, receiptPayments, locksBySale, purchasesBySale, packagesBySale);
}

/** 新建销售单用：只浅拷贝会被 push 的集合，已有单据对象共享（只读） */
function cloneForSaleCreate(state) {
  const next = { ...state };
  for (const key of ['sales', 'purchases', 'receipts', 'priceLocks', 'purchaseViews', 'suppliers', 'audit', 'changeEvents']) {
    next[key] = Array.isArray(state[key]) ? state[key].slice() : [];
  }
  return next;
}

/** 只改一张销售单用：浅拷贝集合 + 深拷贝目标单（其余销售单共享只读） */
function cloneForSalePatch(state, saleId) {
  const next = { ...state };
  for (const key of ['sales', 'receipts', 'audit', 'changeEvents']) {
    next[key] = Array.isArray(state[key]) ? state[key].slice() : [];
  }
  const index = next.sales.findIndex((s) => s.id === saleId);
  if (index >= 0) next.sales[index] = JSON.parse(JSON.stringify(next.sales[index]));
  return next;
}

/** 新增收款单用：浅拷贝集合 + 深拷贝被核销的销售单 */
function cloneForReceipt(state, saleIds) {
  const next = { ...state };
  for (const key of ['sales', 'receipts', 'audit', 'changeEvents']) {
    next[key] = Array.isArray(state[key]) ? state[key].slice() : [];
  }
  const wanted = new Set(saleIds || []);
  for (let i = 0; i < next.sales.length; i += 1) {
    if (wanted.has(next.sales[i].id)) next.sales[i] = JSON.parse(JSON.stringify(next.sales[i]));
  }
  return next;
}

/** 取消/退货/撤销退货：目标单 + 同一客户的收款单会改核销，其余单据共享 */
function cloneForSaleFlow(state, saleId) {
  const next = { ...state };
  for (const key of ['sales', 'receipts', 'returnOrders', 'audit', 'changeEvents']) {
    next[key] = Array.isArray(state[key]) ? state[key].slice() : [];
  }
  const target = next.sales.find((s) => s.id === saleId);
  if (target) {
    const customerId = target.customerId;
    const index = next.sales.indexOf(target);
    next.sales[index] = JSON.parse(JSON.stringify(target));
    for (let i = 0; i < next.receipts.length; i += 1) {
      if (next.receipts[i].customerId === customerId) next.receipts[i] = JSON.parse(JSON.stringify(next.receipts[i]));
    }
  }
  return next;
}

function fail(error, extra = {}) {
  return { ok: false, error, ...extra };
}

function finalize(state, actor, action, targetType, targetId, targetNo, summary, detail = null, options = {}) {
  // v2.93：增量动作自己已按单 recalc，finalize 不再全量重算（validate 仍全量校验）
  if (!options.skipRecalc) recalcAll(state);
  const errors = options.skipValidate ? [] : validateState(state);
  if (errors.length) return fail(errors[0], { errors });
  state.updatedAt = nowISO();
  appendAudit(state, actor, action, targetType, targetId, targetNo, summary, detail);
  return { ok: true, state };
}

export function appendAudit(state, actor, action, targetType, targetId, targetNo, summary, detail = null) {  if (!actor) return;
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

/** 不可删除的字段级变更事件；所有关键动作调用 */
export function recordChange(state, actor, { action, entityType, entityId, field, before = null, after = null, reason = '' }) {
  if (!actor) return;
  state.changeEvents.push({
    id: newId('ce'),
    entityType: text(entityType, 40),
    entityId: text(entityId, 80),
    field: text(field, 80),
    before,
    after,
    reason: text(reason, 300),
    action: text(action, 60),
    operatorId: actor.id || '',
    operatorName: actorName(actor),
    at: nowISO(),
  });
  if (state.changeEvents.length > MAX_CHANGE_EVENTS) state.changeEvents = state.changeEvents.slice(-MAX_CHANGE_EVENTS);
}

const DOC_SEQ_PREFIX = { sale: 'XS', purchase: 'CG', receipt: 'SK', return: 'TH', quote: 'BJ', orderGroup: 'DD', purchaseView: 'CG', package: 'BG', purchaseReturn: 'CT' };
const DOC_SEQ_TYPES = new Set(Object.keys(DOC_SEQ_PREFIX));

function parseDocumentSeq(type, value, date) {
  const compact = String(date || '').replaceAll('-', '');
  const prefix = DOC_SEQ_PREFIX[type];
  if (!prefix || !compact || !value) return 0;
  const match = new RegExp(`^${prefix}${compact}-(\\d+)$`).exec(String(value));
  return match ? Number(match[1]) : 0;
}

function parseDocumentSeqFromCode(type, value) {
  const prefix = DOC_SEQ_PREFIX[type];
  if (!prefix || !value) return null;
  const match = new RegExp(`^${prefix}(\\d{8})-(\\d+)$`).exec(String(value));
  if (!match) return null;
  return { date: `${match[1].slice(0, 4)}-${match[1].slice(4, 6)}-${match[1].slice(6, 8)}`, seq: Number(match[2]) };
}

/** 把当前单据和审计记录里的单号回填到 sequences，保证删除过的号也不会再用。 */
export function seedDocumentSequences(state) {
  if (!state.sequences || typeof state.sequences !== 'object') state.sequences = {};
  const docs = {
    sale: state.sales || [], purchase: state.purchases || [], receipt: state.receipts || [],
    return: state.returnOrders || [], quote: state.quotes || [], package: state.packages || [],
    purchaseView: state.purchaseViews || [],
  };
  for (const [type, list] of Object.entries(docs)) {
    for (const doc of list) {
      const value = type === 'orderGroup' ? doc.orderGroupNo : (type === 'purchaseView' ? doc.no : doc.no);
      const date = String(doc.date || doc.createdAt || '').slice(0, 10);
      const seq = parseDocumentSeq(type, value, date);
      if (seq > 0) {
        const key = `${type}:${date}`;
        state.sequences[key] = Math.max(Number(state.sequences[key] || 0), seq);
      }
    }
  }
  // 已删除单据只在审计 targetNo 里留痕，也要占号
  const typeMap = { sale: 'sale', purchase: 'purchase', receipt: 'receipt', return: 'return', package: 'package' };
  for (const audit of state.audit || []) {
    const type = typeMap[audit.targetType];
    if (!type || !audit.targetNo) continue;
    const parsed = parseDocumentSeqFromCode(type, audit.targetNo);
    if (parsed) {
      const key = `${type}:${parsed.date}`;
      state.sequences[key] = Math.max(Number(state.sequences[key] || 0), parsed.seq);
    }
  }
}

export function generateDocumentNo(state, type, date = dateISO()) {
  const d = isDate(date) ? date : dateISO();
  const seqType = DOC_SEQ_TYPES.has(type) ? type : 'sale';
  const prefix = DOC_SEQ_PREFIX[seqType];
  const compact = d.replaceAll('-', '');
  const key = `${seqType}:${d}`;
  if (!state.sequences || typeof state.sequences !== 'object') state.sequences = {};
  let max = Number(state.sequences[key] || 0);
  const current = {
    sale: state.sales || [], purchase: state.purchases || [], receipt: state.receipts || [],
    return: state.returnOrders || [], quote: state.quotes || [], package: state.packages || [],
    purchaseView: state.purchaseViews || [],
  }[seqType] || [];
  for (const doc of current) max = Math.max(max, parseDocumentSeq(seqType, seqType === 'orderGroup' ? doc.orderGroupNo : doc.no, d));
  state.sequences[key] = max + 1;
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

export function paymentStatus(total, received, returnedAmount = 0, status = '') {
  if (status === 'cancelled') return { key: 'clear', label: '已取消', tone: 'gray', unpaid: 0 };
  if (status === 'returned') return { key: 'clear', label: '已退货', tone: 'gray', unpaid: 0 };
  const gross = round2(Math.max(0, num(total, 0)));
  const t = round2(Math.max(0, gross - Math.max(0, num(returnedAmount, 0))));
  const r = round2(Math.min(t, Math.max(0, num(received, 0))));
  if (t <= 0 || r >= t) return { key: 'paid', label: '已收款', tone: 'green', unpaid: 0 };
  if (r > 0) return { key: 'partial', label: '部分收款', tone: 'amber', unpaid: round2(t - r) };
  return { key: 'unpaid', label: '未收款', tone: 'red', unpaid: t };
}

/** 只拦异常：售价低于成本、负毛利、缺供应商、缺地址、授信提醒 */
function saleAuditReasons(sale) {
  const reasons = [];
  const lines = sale.lines || [];
  if (!text(sale.address, 200)) reasons.push('缺收货地址');
  const supplierIds = [...new Set([sale.supplierId, ...lines.map((l) => l.supplierId)].filter(Boolean))];
  if (!supplierIds.length) reasons.push('缺供应商');
  if (lines.some((l) => num(l.price, 0) < num(l.unitCost, 0) - 0.005)) reasons.push('售价低于成本');
  if (num(sale.profit, 0) < -0.005) reasons.push(`负毛利 ${moneyText(sale.profit)}`);
  if (sale.creditWarning) reasons.push(sale.creditWarning);
  return reasons;
}

function resetSaleAudit(sale) {
  const reasons = saleAuditReasons(sale);
  sale.auditReasons = reasons;
  sale.auditStatus = reasons.length ? 'pending' : 'approved';
  sale.auditedAt = reasons.length ? '' : nowISO();
  sale.auditedByName = reasons.length ? '' : '系统自动审核';
  sale.auditNote = '';
}

function resetPurchaseAudit(purchase, state) {
  const sale = (state.sales || []).find((s) => s.id === purchase.salesId);
  const reasons = sale ? saleAuditReasons(sale) : ['缺少关联销售单'];
  purchase.auditReasons = reasons;
  purchase.auditStatus = reasons.length ? 'pending' : 'approved';
  purchase.auditedAt = reasons.length ? '' : nowISO();
  purchase.auditedByName = reasons.length ? '' : '系统自动审核';
  purchase.auditNote = '';
}

export function purchasePaymentStatus(total, paid) {  const t = round2(Math.max(0, num(total, 0)));
  const p = round2(Math.min(t, Math.max(0, num(paid, 0))));
  if (t <= 0 || p >= t) return { key: 'paid', label: '已付清', tone: 'green', unpaid: 0 };
  if (p > 0) return { key: 'partial', label: '部分付款', tone: 'amber', unpaid: round2(t - p) };
  return { key: 'unpaid', label: '未付款', tone: 'red', unpaid: t };
}

function actorName(actor) {
  return actor?.name || actor?.username || '未知成员';
}
function moneyText(value) {
  return round2(num(value, 0)).toFixed(2);
}

/* ---------------- v4 报价 / 锁价 / 采购汇总 ---------------- */
function normalizeQuoteItems(state, items) {
  const result = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const product = state.products.find((p) => p.id === raw.productId)
      || state.products.find((p) => p.code?.toLowerCase() === text(raw.code, 60).toLowerCase());
    if (!product) return { error: `报价明细必须选择商品：${raw.name || raw.code || '未选择'}（手工行将在后续版本支持）` };
    if (!product.active) return { error: `商品「${product.name}」已停用` };
    const supplierId = text(raw.supplierId ?? product?.supplierId, 80);
    const qty = round3(num(raw.qty, 0));
    if (!(qty > 0)) return { error: '报价明细数量必须大于 0' };
    const unitPrice = round2(num(raw.unitPrice, product?.salePrice ?? 0));
    const costPrice = round2(num(raw.costPrice, product?.costPrice ?? product?.supplyPrice ?? 0));
    if (unitPrice < 0 || costPrice < 0) return { error: '报价单价/成本不能为负数' };
    result.push({
      id: text(raw.id, 80) || newId('qi'),
      productId: text(raw.productId ?? product?.id, 80),
      name: text(raw.name ?? product?.name, 120) || '手工行',
      spec: text(raw.spec ?? product?.spec, 100),
      unit: text(raw.unit ?? product?.unit, 20) || '盒',
      qty,
      unitPrice,
      costPrice,
      supplierId,
      supplierName: text(raw.supplierName ?? state.suppliers.find((s) => s.id === supplierId)?.name, 120),
      note: text(raw.note, 300),
    });
  }
  return { items: result };
}

function quoteTotalGoods(quote) {
  return round2((quote.items || []).reduce((sum, i) => sum + num(i.qty, 0) * num(i.unitPrice, 0), 0));
}

export function createQuote(state, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有报价权限');
  const next = clone(state);
  const customer = next.customers.find((c) => c.id === input.customerId);
  if (!customer) return fail('请选择客户');
  if (!customer.active) return fail('该客户已停用');
  const normalized = normalizeQuoteItems(next, input.items);
  if (normalized.error) return fail(normalized.error);
  if (!normalized.items.length) return fail('请至少添加一条报价明细');
  const date = isDate(input.date) ? input.date : dateISO();
  const no = text(input.no, 40) || generateDocumentNo(next, 'quote', date);
  if (next.quotes.some((q) => q.no === no)) return fail(`报价单号「${no}」已存在`);
  const quote = {
    id: newId('q'),
    no,
    customerId: customer.id,
    customerName: customer.name,
    status: 'draft',
    validUntil: isDate(input.validUntil) ? input.validUntil : '',
    freight: round2(Math.max(0, num(input.freight, 0))),
    taxNote: text(input.taxNote, 200),
    businessUserId: text(input.businessUserId, 80) || actor.id || '',
    businessUserName: text(input.businessUserName, 60) || actorName(actor),
    items: normalized.items,
    orderGroupNo: '',
    convertedSaleIds: [],
    confirmedAt: '',
    convertedAt: '',
    note: text(input.note, 500),
    createdBy: actor.id || '',
    createdByName: actorName(actor),
    updatedBy: actor.id || '',
    updatedByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  next.quotes.push(quote);
  recordChange(next, actor, { action: 'quote.create', entityType: 'quote', entityId: quote.id, field: 'status', before: null, after: 'draft', reason: '新建报价单' });
  return finalize(next, actor, 'quote.create', 'quote', quote.id, quote.no, `新建报价单 ${quote.no} · ${quote.customerName}`);
}

export function updateQuote(state, id, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有报价权限');
  const next = clone(state);
  const quote = next.quotes.find((q) => q.id === id);
  if (!quote) return fail('报价单不存在');
  if (!['draft', 'sent'].includes(quote.status)) return fail('只有草稿/已发送的报价单可以修改');
  const normalized = normalizeQuoteItems(next, input.items);
  if (normalized.error) return fail(normalized.error);
  if (!normalized.items.length) return fail('请至少添加一条报价明细');
  const customer = next.customers.find((c) => c.id === (input.customerId || quote.customerId));
  if (!customer) return fail('请选择客户');
  quote.customerId = customer.id;
  quote.customerName = customer.name;
  quote.validUntil = isDate(input.validUntil) ? input.validUntil : quote.validUntil;
  quote.freight = round2(Math.max(0, num(input.freight, quote.freight)));
  quote.taxNote = text(input.taxNote, 200);
  quote.note = text(input.note, 500);
  quote.items = normalized.items;
  quote.updatedBy = actor.id || '';
  quote.updatedByName = actorName(actor);
  quote.updatedAt = nowISO();
  recordChange(next, actor, { action: 'quote.update', entityType: 'quote', entityId: quote.id, field: 'items', before: null, after: normalized.items.length, reason: '修改报价明细' });
  return finalize(next, actor, 'quote.update', 'quote', quote.id, quote.no, `修改报价单 ${quote.no}`);
}

export function confirmQuote(state, id, actor) {
  if (!canManageBusiness(actor)) return fail('没有报价权限');
  const next = clone(state);
  const quote = next.quotes.find((q) => q.id === id);
  if (!quote) return fail('报价单不存在');
  if (quote.status === 'converted') return fail('报价单已转订单');
  if (quote.validUntil && quote.validUntil < dateISO()) return fail('报价单已过有效期，请先修改有效期');
  if (!(quoteTotalGoods(quote) > 0)) return fail('报价金额必须大于 0');
  quote.status = 'confirmed';
  quote.confirmedAt = nowISO();
  quote.updatedAt = nowISO();
  recordChange(next, actor, { action: 'quote.confirm', entityType: 'quote', entityId: quote.id, field: 'status', before: 'draft', after: 'confirmed', reason: '客户确认报价' });
  return finalize(next, actor, 'quote.confirm', 'quote', quote.id, quote.no, `确认报价单 ${quote.no}`);
}

export function cancelQuote(state, id, reason, actor) {
  if (!canManageBusiness(actor)) return fail('没有报价权限');
  const next = clone(state);
  const quote = next.quotes.find((q) => q.id === id);
  if (!quote) return fail('报价单不存在');
  if (quote.status === 'converted') return fail('已转订单的报价单不能作废');
  quote.status = 'cancelled';
  quote.updatedAt = nowISO();
  recordChange(next, actor, { action: 'quote.cancel', entityType: 'quote', entityId: quote.id, field: 'status', before: quote.status, after: 'cancelled', reason: text(reason, 200) });
  return finalize(next, actor, 'quote.cancel', 'quote', quote.id, quote.no, `作废报价单 ${quote.no}`);
}

/** 转订单：按供应商拆分；每一行强制生成锁价记录；生成订单组和采购汇总视图 */
export function convertQuote(state, id, options, actor) {
  if (!canManageBusiness(actor)) return fail('没有转订单权限');
  const next = clone(state);
  const quote = next.quotes.find((q) => q.id === id);
  if (!quote) return fail('报价单不存在');
  if (quote.status === 'converted') return fail('报价单已转订单');
  if (quote.status !== 'confirmed') return fail('请先确认报价单，再转订单');
  if (!(quote.items || []).length) return fail('报价单没有明细');
  const split = options?.splitBySupplier !== false;
  const overrideReason = text(options?.overrideReason, 300);
  const today = dateISO();
  const stale = (quote.validUntil && quote.validUntil < today)
    || (quote.createdAt && (Date.now() - new Date(quote.createdAt).getTime()) > 7 * 24 * 3600 * 1000);
  let needsOverride = stale;
  for (const item of quote.items) {
    if (!(num(item.qty, 0) > 0)) return fail(`「${item.name}」数量必须大于 0`);
    if (!(num(item.costPrice, 0) > 0)) return fail(`「${item.name}」没有锁价成本，不能转订单`);
    if (split && !item.supplierId) return fail(`「${item.name}」没有供应商，不能按供应商拆分`);
    const product = next.products.find((p) => p.id === item.productId);
    if (product && Math.abs(num(product.costPrice, 0) - num(item.costPrice, 0)) > 0.005) needsOverride = true;
  }
  if (needsOverride && !overrideReason) return fail('当前供货价与报价成本不一致或锁价已超期，请填写二次确认原因');
  // 先按供应商分组；不拆分时归到同一张销售单
  const groups = new Map();
  for (const item of quote.items) {
    const key = split ? item.supplierId : (text(options?.supplierId, 80) || item.supplierId || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const date = isDate(options?.date) ? options.date : today;
  const groupNo = split ? generateDocumentNo(next, 'orderGroup', date) : '';
  const baseNo = generateDocumentNo(next, 'sale', date);
  const totalGoods = quote.items.reduce((sum, i) => sum + num(i.qty, 0) * num(i.unitPrice, 0), 0);
  let allocatedFreight = 0;
  let index = 0;
  const saleIds = [];
  for (const [supplierId, items] of groups) {
    const supplier = next.suppliers.find((s) => s.id === supplierId);
    const goods = items.reduce((sum, i) => sum + num(i.qty, 0) * num(i.unitPrice, 0), 0);
    index += 1;
    const last = index === groups.size;
    const freight = last ? round2(quote.freight - allocatedFreight) : round2(totalGoods > 0 ? quote.freight * goods / totalGoods : 0);
    allocatedFreight = round2(allocatedFreight + freight);
    const suffix = groups.size > 1 || split ? `-${String.fromCharCode(64 + index)}` : '';
    const saleInput = {
      customerId: quote.customerId,
      date,
      no: `${baseNo}${suffix}`,
      orderGroupNo: groupNo,
      quoteId: quote.id,
      supplierId,
      businessUserId: quote.businessUserId,
      freight,
      freightCost: 0,
      lines: items.map((i) => ({
        productId: i.productId,
        name: i.name,
        spec: i.spec,
        unit: i.unit,
        price: i.unitPrice,
        qty: i.qty,
        unitCost: i.costPrice,
        supplierId: i.supplierId,
        estFreight: 0,
        cardContent: i.note,
      })),
      note: `报价单 ${quote.no} 转入${supplier ? ` · ${supplier.name}` : ''}`,
      status: 'pending',
      skipAutoPurchase: true,
      createPurchaseView: true,
      priceSource: 'quote',
      lockAttachment: quote.no,
      lockReason: overrideReason,
      createPriceLocks: true,
      creditOverride: options?.creditOverride === true,
      creditReason: text(options?.creditReason, 300),
    };
    const result = createSale(next, saleInput, actor);
    if (!result.ok) return fail(result.error);
    next.sales = result.state.sales;
    next.priceLocks = result.state.priceLocks;
    next.purchaseViews = result.state.purchaseViews;
    next.audit = result.state.audit;
    next.changeEvents = result.state.changeEvents;
    next.revision = result.state.revision;
    next.updatedAt = result.state.updatedAt;
    const created = result.state.sales[result.state.sales.length - 1];
    saleIds.push(created.id);
  }
  const updatedQuote = next.quotes.find((q) => q.id === quote.id);
  updatedQuote.status = 'converted';
  updatedQuote.orderGroupNo = groupNo;
  updatedQuote.convertedSaleIds = saleIds;
  updatedQuote.convertedAt = nowISO();
  updatedQuote.updatedAt = nowISO();
  recordChange(next, actor, { action: 'quote.convert', entityType: 'quote', entityId: quote.id, field: 'status', before: 'confirmed', after: 'converted', reason: overrideReason || '转订单' });
  appendAudit(next, actor, 'quote.convert', 'quote', quote.id, quote.no, `报价单 ${quote.no} 转 ${saleIds.length} 张销售单${groupNo ? `，订单组 ${groupNo}` : ''}`);
  recalcAll(next);
  return { ok: true, state: next, saleIds, orderGroupNo: groupNo };
}

function ensureSaleLocks(state, sale, actor, input = {}) {
  const locks = [];
  for (const line of sale.lines || []) {
    const existing = line.priceLockId ? state.priceLocks.find((l) => l.id === line.priceLockId) : null;
    if (existing) { locks.push(existing); continue; }
    const lock = {
      id: newId('pl'),
      quoteId: text(input.quoteId, 80),
      salesOrderId: sale.id,
      orderItemId: line.id,
      supplierId: text(line.supplierId || sale.supplierId, 80),
      lockCostPrice: round2(Math.max(0, num(line.unitCost, 0))),
      lockTime: isDate(input.lockTime) ? input.lockTime : (sale.date || dateISO()),
      priceSource: text(input.priceSource, 40) || 'sale-inline',
      attachment: text(input.lockAttachment, 300),
      lockedBy: actor?.id || '',
      lockedByName: actorName(actor),
      actualCostPrice: null,
      actualRecordedAt: '',
      diffAmount: 0,
      diffNote: '',
      createdAt: nowISO(),
    };
    state.priceLocks.push(lock);
    line.priceLockId = lock.id;
    locks.push(lock);
  }
  return locks;
}

/** 删除采购汇总时连同它的付款流水一起删（付款是按 viewId 挂在汇总上的） */
function removePurchaseViews(state, predicate) {
  const viewIds = new Set((state.purchaseViews || []).filter(predicate).map((v) => v.id));
  if (!viewIds.size) return 0;
  state.purchaseViews = (state.purchaseViews || []).filter((v) => !viewIds.has(v.id));
  state.purchasePayments = (state.purchasePayments || []).filter((p) => !viewIds.has(p.viewId));
  return viewIds.size;
}

function ensurePurchaseViews(state, sale, locks, input = {}) {
  if (input.createPurchaseView === false || !locks.length) return [];
  const groups = new Map();
  for (const lock of locks) {
    const key = lock.supplierId || sale.supplierId || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(lock);
  }
  const created = [];
  let first = true;
  for (const [supplierId, groupLocks] of groups) {
    let view = state.purchaseViews.find((v) => v.salesOrderId === sale.id && v.supplierId === supplierId);
    const lines = sale.lines.filter((l) => groupLocks.some((lk) => lk.orderItemId === l.id));
    const totalQty = lines.reduce((sum, l) => sum + num(l.qty, 0), 0);
    const totalCost = lines.reduce((sum, l) => sum + num(l.qty, 0) * num(l.unitCost, 0), 0);
    if (!view) {
      view = {
        id: newId('pv'),
        no: generateDocumentNo(state, 'purchaseView', sale.date),
        salesOrderId: sale.id,
        salesOrderNo: sale.no,
        supplierId,
        supplierName: state.suppliers.find((s) => s.id === supplierId)?.name || '',
        lockIds: groupLocks.map((l) => l.id),
        totalQty: round3(totalQty),
        totalCost: round2(totalCost),
        freight: first ? round2(sale.freight) : 0,
        orderChannel: 'system',
        pushedAt: '',
        paid: 0,
        paymentStatus: 'unpaid',
        note: '',
        createdAt: nowISO(),
      };
      state.purchaseViews.push(view);
      created.push(view);
    } else {
      view.lockIds = groupLocks.map((l) => l.id);
      view.totalQty = round3(totalQty);
      view.totalCost = round2(totalCost);
      view.supplierName = state.suppliers.find((s) => s.id === supplierId)?.name || view.supplierName;
    }
    first = false;
  }
  return created;
}

/* ---------------- Phase 2：地址导入 / 包裹 / 关闭剩余 ---------------- */
export function cleanPhone(value) {
  return String(value ?? '').replace(/[\s\-()（）]/g, '').replace(/^\+?86(?=\d{11}$)/, '');
}

function validAddressRow(row) {
  return text(row.receiver, 60) && cleanPhone(row.phone) && text(row.address, 200);
}

export function createPackagesFromAddresses(state, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有地址导入权限');
  const next = clone(state);
  const rows = (Array.isArray(input.rows) ? input.rows : []).filter((r) => r && typeof r === 'object');
  if (!rows.length) return fail('没有可导入的地址行');
  if (rows.length > 500) return fail('单次最多导入 500 行地址');
  const targetSaleId = text(input.salesOrderId, 80);
  const prepared = [];
  const allocation = new Map();
  for (const [index, row] of rows.entries()) {
    const saleId = text(row.salesOrderId, 80) || targetSaleId;
    const sale = next.sales.find((s) => s.id === saleId);
    if (!sale) return fail(`第 ${index + 1} 行：销售单不存在`);
    if (['cancelled', 'returned'].includes(sale.status)) return fail(`第 ${index + 1} 行：销售单 ${sale.no} 已取消/退货，不能导入地址`);
    const line = (sale.lines || []).find((l) => l.id === row.lineId);
    if (!line) return fail(`第 ${index + 1} 行：没有选择商品明细`);
    const qty = round3(num(row.qty, 0));
    if (!(qty > 0)) return fail(`第 ${index + 1} 行：包裹数量必须大于 0`);
    if (!validAddressRow(row)) return fail(`第 ${index + 1} 行：收件人、电话、详细地址必填`);
    const remaining = round3(Math.max(0, num(line.remainingQty, 0)));
    const used = round3((allocation.get(line.id) || 0) + qty);
    if (used > remaining + 0.005) {
      return fail(`第 ${index + 1} 行：${sale.no}「${line.name}」本次 ${used} 件，超过剩余可拆 ${remaining} 件`);
    }
    allocation.set(line.id, used);
    prepared.push({ index, row, sale, line, qty, phone: cleanPhone(row.phone) });
  }
  for (const item of prepared) {
    const { row, sale, line, qty, phone } = item;
    const packageNo = generateDocumentNo(next, 'package', sale.date);
    const child = (sale.fulfillments || []).find((f) => (f.lineIds || []).includes(line.id));
    const pkg = {
      id: newId('pk'),
      no: packageNo,
      orderItemId: line.id,
      salesOrderId: sale.id,
      fulfillmentId: child?.id || '',
      fulfillmentNo: child?.no || '',
      supplierId: line.supplierId || sale.supplierId || '',
      qty,
      receiver: text(row.receiver, 60),
      phone,
      region: text(row.region, 100),
      address: text(row.address, 200),
      status: 'pending',
      expressCompany: '',
      expressNo: '',
      freight: round2(Math.max(0, num(row.freight, 0))),
      shippedAt: '',
      signedAt: '',
      proof: '',
      exceptionReason: '',
      source: text(input.source, 30) || 'address-import',
      createdBy: actor.id || '',
      createdAt: nowISO(),
      updatedAt: nowISO(),
    };
    next.packages.push(pkg);
    line.remainingQty = round3(Math.max(0, num(line.remainingQty, 0) - qty));
    const customer = next.customers.find((c) => c.id === sale.customerId);
    if (customer) {
      if (!Array.isArray(customer.addresses)) customer.addresses = [];
      const hit = customer.addresses.find((a) => a.receiver === pkg.receiver && a.phone === pkg.phone && a.address === pkg.address);
      if (hit) {
        hit.useCount = Math.max(0, num(hit.useCount, 0)) + 1;
        hit.lastUsedAt = nowISO();
        hit.region = pkg.region;
      } else {
        customer.addresses.push({
          id: newId('ca'), receiver: pkg.receiver, phone: pkg.phone, region: pkg.region,
          address: pkg.address, tag: '', useCount: 1, lastUsedAt: nowISO(),
        });
      }
    }
    recordChange(next, actor, {
      action: 'package.import', entityType: 'package', entityId: pkg.id, field: 'qty',
      before: null, after: qty, reason: `地址导入 ${sale.no}`,
    });
  }
  appendAudit(next, actor, 'package.import', 'package', '', '', `导入地址生成 ${prepared.length} 个包裹，覆盖 ${new Set(prepared.map((p) => p.sale.id)).size} 张销售单`);
  return finalize(next, actor, 'package.import', 'package', '', '', `地址导入生成 ${prepared.length} 个包裹`);
}

/** 管理员删除包裹：硬删除，但回补销售剩余数量、清对应物流并重算状态；操作写审计。 */
export function deletePackage(state, id, actor, reason = '') {
  if (!isAdmin(actor)) return fail('只有管理员可以删除包裹');
  const next = clone(state);
  const index = (next.packages || []).findIndex((p) => p.id === id);
  if (index < 0) return fail('包裹不存在');
  const pkg = next.packages[index];
  const sale = (next.sales || []).find((s) => s.id === pkg.salesOrderId);
  const line = (sale?.lines || []).find((l) => l.id === pkg.orderItemId);
  if (line) {
    const maxRemaining = Math.max(0, num(line.qty, 0) - num(line.returnedQty, 0));
    line.remainingQty = round3(Math.min(maxRemaining, num(line.remainingQty, 0) + num(pkg.qty, 0)));
  }
  next.packages.splice(index, 1);
  if (sale) {
    if (sale.status === 'completed') { sale.status = 'processing'; sale.completedAt = ''; sale.shippedAt = ''; }
    const others = (next.packages || []).filter((p) => p.salesOrderId === sale.id && ['shipped', 'signed'].includes(p.status) && p.expressNo);
    if (sale.trackingNo === pkg.expressNo || sale.shippingCompany === pkg.expressCompany) {
      const other = others[0];
      sale.shippingCompany = other?.expressCompany || '';
      sale.trackingNo = other?.expressNo || '';
    }
    sale.supplierShipments = (sale.supplierShipments || []).filter((x) => {
      const still = (next.packages || []).some((p) => p.salesOrderId === sale.id && p.supplierId === x.supplierId && p.expressNo);
      return still || x.trackingNo !== pkg.expressNo;
    });
    sale.updatedAt = nowISO();
  }
  recalcAll(next);
  return finalize(next, actor, 'package.delete', 'package', pkg.id, pkg.no,
    `管理员删除包裹 ${pkg.no}（${pkg.status}）${reason ? `：${reason}` : ''}`,
    { packageNo: pkg.no, status: pkg.status, reason });
}

/** 管理员批量删除包裹：逐个走删除逻辑，数量回补、物流清理、审计。 */
export function batchDeletePackages(state, ids, actor, reason = '') {
  if (!isAdmin(actor)) return fail('只有管理员可以批量删除包裹');
  const list = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean))];
  if (!list.length) return fail('请选择要删除的包裹');
  let current = state;
  const deleted = [];
  for (const id of list) {
    const result = deletePackage(current, id, actor, reason || '管理员批量删除');
    if (result.ok) { current = result.state; deleted.push(id); }
  }
  if (!deleted.length) return fail('选中的包裹都不存在或没有权限');
  return { ok: true, state: current, deleted };
}

export function changePackageStatus(state, id, status, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有包裹操作权限');
  const next = clone(state);
  const pkg = (next.packages || []).find((p) => p.id === id);
  if (!pkg) return fail('包裹不存在');
  if (!['pending', 'shipped', 'signed', 'exception', 'void'].includes(status)) return fail('包裹状态不正确');
  if (status === 'void') {
    if (!isAdmin(actor)) return fail('只有管理员可以作废包裹');
    if (pkg.status === 'void') return fail('包裹已作废');
    if (['shipped', 'signed'].includes(pkg.status)) return fail('已发货/已签收的包裹不能直接作废，请走异常登记');
    const sale = next.sales.find((s) => s.id === pkg.salesOrderId);
    const line = (sale?.lines || []).find((l) => l.id === pkg.orderItemId);
    if (line) line.remainingQty = round3(num(line.remainingQty, 0) + num(pkg.qty, 0));
    pkg.status = 'void';
  } else if (status === 'shipped') {
    const company = text(input.expressCompany ?? pkg.expressCompany, 60);
    const no = text(input.expressNo ?? pkg.expressNo, 80);
    if (!company || !no) return fail('回填物流需要填写快递公司和物流单号');
    pkg.expressCompany = company;
    pkg.expressNo = no;
    pkg.shippedAt = pkg.shippedAt || nowISO();
    pkg.status = 'shipped';
    const shippingSale = next.sales.find((s) => s.id === pkg.salesOrderId);
    if (shippingSale) {
      shippingSale.shippingCompany = company;
      shippingSale.trackingNo = no;
      shippingSale.shippedAt = shippingSale.shippedAt || pkg.shippedAt;
      shippingSale.updatedAt = nowISO();
    }
  } else if (status === 'signed') {
    pkg.signedAt = nowISO();
    pkg.status = 'signed';
  } else if (status === 'exception') {
    pkg.exceptionReason = text(input.reason ?? pkg.exceptionReason, 300);
    pkg.status = 'exception';
  } else {
    pkg.status = 'pending';
  }
  pkg.updatedAt = nowISO();
  recordChange(next, actor, {
    action: `package.${status}`, entityType: 'package', entityId: pkg.id, field: 'status',
    before: null, after: pkg.status, reason: text(input.reason, 300),
  });
  return finalize(next, actor, `package.${status}`, 'package', pkg.id, pkg.no, `包裹 ${pkg.no} 状态改为 ${pkg.status}`);
}

function saleShippingAddress(state, sale) {
  const customer = (state.customers || []).find((c) => c.id === sale.customerId);
  return {
    receiver: text(sale.contact || customer?.contact, 60),
    phone: cleanPhone(sale.phone || customer?.phone || ''),
    address: text(sale.address || customer?.address, 200),
  };
}

/**
 * 一键发货的统一实现：
 * - 已有待发货包裹：直接回填物流并置为已发货；
 * - 没有包裹/包裹不够：按客户默认地址补生成包裹，直接发出；
 * - productIds/qtyByProduct 用于采购单只发自己供应商的货。
 */
function shipSalePackages(next, sale, options, actor) {
  const productIds = options.productIds ? new Set(options.productIds) : null;
  const qtyByProduct = options.qtyByProduct || null;
  const address = saleShippingAddress(next, sale);
  let shipped = 0;
  const created = [];
  for (const line of sale.lines || []) {
    if (productIds && !productIds.has(line.productId)) continue;
    const child = (sale.fulfillments || []).find((f) => (f.lineIds || []).includes(line.id));
    const pending = (next.packages || []).filter((p) => p.salesOrderId === sale.id && p.orderItemId === line.id && p.status === 'pending');
    for (const pkg of pending) {
      if (child) { pkg.fulfillmentId = child.id; pkg.fulfillmentNo = child.no; }
      pkg.expressCompany = options.expressCompany;
      pkg.expressNo = options.expressNo;
      pkg.shippedAt = pkg.shippedAt || nowISO();
      pkg.status = 'shipped';
      pkg.updatedAt = nowISO();
      shipped += 1;
    }
    const pendingQty = pending.reduce((sum, p) => sum + num(p.qty, 0), 0);
    const remaining = round3(Math.max(0, num(line.remainingQty, 0)));
    const target = qtyByProduct ? round3(Math.max(0, num(qtyByProduct.get(line.productId), 0))) : remaining;
    const createQty = round3(Math.min(remaining, qtyByProduct ? Math.max(0, target - pendingQty) : remaining));
    if (createQty <= 0) continue;
    if (!address.address) {
      return { ok: false, error: `客户没有默认收货地址，无法为「${line.name}」生成包裹；请先补客户地址或导入地址` };
    }
    const pkg = {
      id: newId('pk'),
      no: generateDocumentNo(next, 'package', dateISO()),
      orderItemId: line.id,
      salesOrderId: sale.id,
      fulfillmentId: child?.id || '',
      fulfillmentNo: child?.no || '',
      supplierId: line.supplierId || sale.supplierId || '',
      qty: createQty,
      receiver: address.receiver,
      phone: address.phone,
      region: '',
      address: address.address,
      status: 'shipped',
      expressCompany: options.expressCompany,
      expressNo: options.expressNo,
      freight: 0,
      shippedAt: nowISO(),
      signedAt: '',
      proof: '',
      exceptionReason: '',
      source: options.source || 'one-click-ship',
      createdBy: actor.id || '',
      createdByName: actorName(actor),
      createdAt: nowISO(),
      updatedAt: nowISO(),
    };
    line.remainingQty = round3(remaining - createQty);
    next.packages.push(pkg);
    created.push(pkg.no);
    recordChange(next, actor, {
      action: 'package.create', entityType: 'package', entityId: pkg.id, field: 'qty',
      before: null, after: createQty, reason: '一键发货自动生成包裹',
    });
  }
  if (!shipped && !created.length) return { ok: false, error: '没有待发货的包裹或剩余数量' };
  return { ok: true, shipped, created };
}

export function shipSaleOrder(state, id, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有发货权限');
  const next = clone(state);
  const sale = (next.sales || []).find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (['cancelled', 'returned', 'completed'].includes(sale.status)) return fail('当前销售单不能发货');
  const company = text(input.expressCompany, 60);
  const no = text(input.expressNo, 80);
  if (!company || !no) return fail('请填写快递公司和物流单号');
  // v2.73（T04）：客户没有默认地址时，允许在发货弹窗里就地补地址，并写回客户档案
  const overrideAddress = text(input.address, 200);
  const overrideReceiver = text(input.receiver, 60);
  const overridePhone = cleanPhone(input.phone);
  if (overrideAddress) {
    sale.address = overrideAddress;
    if (overrideReceiver) sale.contact = overrideReceiver;
    if (overridePhone) sale.phone = overridePhone;
    const customer = (next.customers || []).find((c) => c.id === sale.customerId);
    if (customer) {
      if (!text(customer.address, 200)) customer.address = overrideAddress;
      if (!text(customer.contact, 60) && overrideReceiver) customer.contact = overrideReceiver;
      if (!text(customer.phone, 40) && overridePhone) customer.phone = overridePhone;
      customer.updatedAt = nowISO();
      customer.updatedByName = actorName(actor);
    }
  }
  const result = shipSalePackages(next, sale, {
    expressCompany: company, expressNo: no, source: 'sale-one-click',
  }, actor);
  if (!result.ok) return fail(result.error);
  recalcAll(next);
  return finalize(next, actor, 'sale.ship', 'sale', sale.id, sale.no,
    `销售单 ${sale.no} 一键发货：新包裹 ${result.created.length} 个，更新包裹 ${result.shipped} 个`,
    { created: result.created, updated: result.shipped });
}

export function registerSupplierShipment(state, id, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有采购发货权限');
  const next = clone(state);
  const po = (next.purchases || []).find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能登记供应商发货');
  if (po.status === 'received') return fail('已到货的采购单不需要再登记供应商发货');
  const company = text(input.expressCompany, 60);
  const no = text(input.expressNo, 80);
  if (!company || !no) return fail('请填写供应商快递公司和物流单号');
  po.shippingCompany = company;
  po.trackingNo = no;
  po.shippedAt = nowISO();
  const linkedSale = po.salesId ? (next.sales || []).find((s) => s.id === po.salesId) : null;
  if (linkedSale) {
    if (['cancelled', 'returned', 'completed'].includes(linkedSale.status)) return fail('关联销售单当前不能直发');
    const qtyByProduct = new Map();
    for (const line of po.lines || []) {
      qtyByProduct.set(line.productId, round3(num(qtyByProduct.get(line.productId), 0) + num(line.qty, 0)));
    }
    const shipped = shipSalePackages(next, linkedSale, {
      productIds: [...qtyByProduct.keys()],
      qtyByProduct,
      expressCompany: company,
      expressNo: no,
      source: 'supplier-direct',
    }, actor);
    if (!shipped.ok) return fail(shipped.error);
    linkedSale.shippingCompany = company;
    linkedSale.trackingNo = no;
    linkedSale.shippedAt = linkedSale.shippedAt || po.shippedAt;
    if (!Array.isArray(linkedSale.supplierShipments)) linkedSale.supplierShipments = [];
    const entry = linkedSale.supplierShipments.find((x) => x.supplierId === po.supplierId);
    const shipment = { supplierId: po.supplierId, supplierName: po.supplierName, company, trackingNo: no, shippedAt: po.shippedAt };
    if (entry) Object.assign(entry, shipment);
    else linkedSale.supplierShipments.push(shipment);
    linkedSale.updatedAt = nowISO();
  }
  if (po.status === 'pending') po.status = 'ordered';
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'purchase.supplierShip', 'purchase', po.id, po.no,
    `登记供应商发货 ${po.no}：${company} ${no}`,
    { shippingCompany: company, trackingNo: no });
}

export function shipPurchaseOrder(state, id, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有发货权限');
  const next = clone(state);
  const po = (next.purchases || []).find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能发货');
  if (!po.salesId) return fail('采购单没有关联销售单，不能一键发货；请先关联销售单或到包裹页处理');
  const sale = (next.sales || []).find((s) => s.id === po.salesId);
  if (!sale) return fail('关联销售单不存在');
  if (['cancelled', 'returned', 'completed'].includes(sale.status)) return fail('关联销售单当前不能发货');
  const company = text(input.expressCompany, 60);
  const no = text(input.expressNo, 80);
  if (!company || !no) return fail('请填写快递公司和物流单号');
  const qtyByProduct = new Map();
  for (const line of po.lines || []) {
    qtyByProduct.set(line.productId, round3(num(qtyByProduct.get(line.productId), 0) + num(line.qty, 0)));
  }
  const result = shipSalePackages(next, sale, {
    productIds: [...qtyByProduct.keys()],
    qtyByProduct,
    expressCompany: company,
    expressNo: no,
    source: 'purchase-one-click',
  }, actor);
  if (!result.ok) return fail(result.error);
  po.shippingCompany = company;
  po.trackingNo = no;
  po.shippedAt = po.shippedAt || nowISO();
  if (po.status === 'pending') po.status = 'ordered';
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'purchase.ship', 'purchase', po.id, po.no,
    `采购单 ${po.no} 一键发货：新包裹 ${result.created.length} 个，更新包裹 ${result.shipped} 个`,
    { created: result.created, updated: result.shipped });
}

/** 从单号前缀猜快递公司（Excel 回填时缺快递公司列就用它兜底；猜不出返回空，让用户手选） */
export function guessCourier(no) {
  const t = String(no || '').trim().toUpperCase();
  if (/^SF/.test(t)) return '顺丰';
  if (/^(JD|JDV|JDX|JDZ)/.test(t)) return '京东';
  if (/^(DB|DPK)/.test(t)) return '德邦';
  if (/^YT/.test(t)) return '圆通';
  if (/^(ZTO|75|76|78|68)/.test(t)) return '中通';
  if (/^(YD|43|46)/.test(t)) return '韵达';
  if (/^(JT|J\s*T)/.test(t)) return '极兔';
  if (/^(STO|77|88)/.test(t)) return '申通';
  if (/^EMS|^E[A-Z]/.test(t)) return '邮政';
  if (/^9/.test(t)) return '顺丰';
  return '';
}

/** 找一个待发货包裹：电话+收件人优先，其次电话+地址包含 */
function findPendingPackage(state, phone, receiver, address) {
  const hit = (state.packages || []).find((p) => ['pending', 'shipped'].includes(p.status) && p.phone === phone && p.receiver === receiver);
  if (hit) return hit;
  const addr = text(address, 200);
  if (!addr) return null;
  return (state.packages || []).find((p) => ['pending', 'shipped'].includes(p.status) && p.phone === phone && String(p.address || '').includes(addr)) || null;
}

/** 物流 Excel 预览（v2.68）：只做匹配和校验，不写库；快递公司缺省时按单号前缀猜 */
function findPackageForLogistics(state, row) {
  const packages = (state.packages || []).filter((p) => ['pending', 'shipped'].includes(p.status));
  const saleOf = (p) => (state.sales || []).find((s) => s.id === p.salesOrderId);
  const lineOf = (p) => (saleOf(p)?.lines || []).find((l) => l.id === p.orderItemId);
  const packageNo = text(row.packageNo, 40);
  const salesNo = text(row.salesNo, 40);
  const purchaseNo = text(row.purchaseNo, 40);
  const fulfillmentNo = text(row.fulfillmentNo, 40);
  const supplier = text(row.supplier, 120);
  const productCode = text(row.productCode, 60);
  const qty = num(row.qty, 0);
  const phone = cleanPhone(row.phone);
  const receiver = text(row.receiver, 60);
  const address = text(row.address, 200);
  const byPackage = packageNo ? packages.find((p) => p.no === packageNo) : null;
  if (packageNo) {
    if (!byPackage) return { error: `包裹号 ${packageNo} 不存在或已签收` };
    if (salesNo && saleOf(byPackage)?.no !== salesNo) return { error: '包裹号与销售单号不一致' };
    return { pkg: byPackage, matchedBy: '包裹号' };
  }
  let candidates = packages;
  if (purchaseNo) {
    const po = (state.purchases || []).find((p) => p.no === purchaseNo);
    if (!po) return { error: `采购单号 ${purchaseNo} 不存在` };
    candidates = candidates.filter((p) => p.salesOrderId === po.salesId && (!p.supplierId || p.supplierId === po.supplierId));
  }
  if (salesNo) {
    const sale = (state.sales || []).find((s) => s.no === salesNo);
    if (!sale) return { error: `销售单号 ${salesNo} 不存在` };
    candidates = candidates.filter((p) => p.salesOrderId === sale.id);
  }
  if (fulfillmentNo) candidates = candidates.filter((p) => p.fulfillmentNo === fulfillmentNo);
  if (supplier) candidates = candidates.filter((p) => {
    const s = (state.suppliers || []).find((x) => x.id === p.supplierId);
    return s?.name === supplier || p.supplierName === supplier;
  });
  if (productCode) candidates = candidates.filter((p) => lineOf(p)?.code === productCode);
  if (qty > 0) candidates = candidates.filter((p) => Math.abs(num(p.qty, 0) - qty) < 0.005);
  if (phone) candidates = candidates.filter((p) => cleanPhone(p.phone) === phone);
  if (receiver) candidates = candidates.filter((p) => p.receiver === receiver);
  if (!candidates.length) return { error: '没有匹配到可修改的包裹（电话/收件人/单号组合）' };
  if (candidates.length > 1) return { error: `匹配到 ${candidates.length} 个包裹，请填包裹号` };
  const matchedBy = packageNo ? '包裹号' : fulfillmentNo ? '履约子单号' : purchaseNo ? '采购单号' : salesNo ? '销售单号' : '电话/收件人';
  return { pkg: candidates[0], matchedBy };
}

export function previewPackageLogistics(state, rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  return list.map((row, index) => {
    const rowNumber = Number(row.rowNumber) || index + 1;
    const phone = cleanPhone(row.phone);
    const receiver = text(row.receiver, 60);
    const expressNo = text(row.expressNo, 80);
    const rawCompany = text(row.expressCompany, 60);
    const expressCompany = rawCompany || guessCourier(expressNo);
    const freight = round2(num(row.freight, 0));
    const base = { rowNumber, phone, receiver, expressCompany, expressNo, freight, companyGuessed: !rawCompany && Boolean(expressCompany) };
    const hasPackageKey = Boolean(text(row.packageNo, 80) || text(row.packageId, 80));
    if (!hasPackageKey && (!phone || !receiver)) return { ...base, error: '电话/收件人必填' };
    if (!expressNo) return { ...base, error: '缺少物流单号' };
    if (!/^[A-Za-z0-9-]{4,40}$/.test(expressNo)) return { ...base, error: '物流单号格式不正确（4-40 位字母数字，可含 -）' };
    if (!expressCompany) return { ...base, error: '未识别快递公司，请在预览里手选' };
    const match = findPackageForLogistics(state, { ...row, phone, receiver });
    if (!match.pkg) return { ...base, error: match.error };
    return { ...base, packageId: match.pkg.id, packageNo: match.pkg.no, matchedBy: match.matchedBy, error: '' };
  });
}

export function batchUpdatePackageLogistics(state, rows, actor) {
  if (!canManageBusiness(actor)) return fail('没有物流回填权限');
  const next = clone(state);
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object');
  if (!list.length) return fail('没有可回填的物流行');
  const matched = [];
  const failed = [];
  for (const [index, row] of list.entries()) {
    const rowNumber = Number(row.rowNumber) || index + 1;
    const phone = cleanPhone(row.phone);
    const receiver = text(row.receiver, 60);
    const expressNo = text(row.expressNo, 80);
    const expressCompany = text(row.expressCompany, 60) || guessCourier(expressNo);
    const hasPackageKey = Boolean(text(row.packageNo, 80) || text(row.packageId, 80));
    if (!expressNo || (!hasPackageKey && (!phone || !receiver))) {
      failed.push({ rowNumber, error: '电话/收件人/物流单号必填' });
      continue;
    }
    if (!/^[A-Za-z0-9-]{4,40}$/.test(expressNo)) {
      failed.push({ rowNumber, error: '物流单号格式不正确（4-40 位字母数字，可含 -）' });
      continue;
    }
    if (!expressCompany) {
      failed.push({ rowNumber, error: '未识别快递公司，请手选' });
      continue;
    }
    const match = findPackageForLogistics(next, { ...row, phone, receiver });
    if (!match.pkg) { failed.push({ rowNumber, error: match.error }); continue; }
    const pkg = match.pkg;
    pkg.expressCompany = expressCompany;
    pkg.expressNo = expressNo;
    if (num(row.freight, 0) > 0) pkg.freight = round2(num(row.freight, 0));
    pkg.status = 'shipped';
    pkg.shippedAt = pkg.shippedAt || nowISO();
    pkg.updatedAt = nowISO();
    const shippingSale = next.sales.find((s) => s.id === pkg.salesOrderId);
    if (shippingSale) {
      shippingSale.shippingCompany = expressCompany;
      shippingSale.trackingNo = expressNo;
      shippingSale.shippedAt = shippingSale.shippedAt || pkg.shippedAt;
      shippingSale.updatedAt = nowISO();
    }
    matched.push({ packageNo: pkg.no, receiver: pkg.receiver, rowNumber });
    recordChange(next, actor, {
      action: 'package.logistics', entityType: 'package', entityId: pkg.id, field: 'expressNo',
      before: null, after: expressNo, reason: '物流批量回填',
    });
  }
  appendAudit(next, actor, 'package.logistics', 'package', '', '', `物流回填：成功 ${matched.length}，失败 ${failed.length}`);
  const result = finalize(next, actor, 'package.logistics', 'package', '', '', `物流回填成功 ${matched.length} 条`);
  if (!result.ok) return result;
  return { ...result, matched, failed };
}

export function closeSaleRemaining(state, saleId, lineId, qty, reason, refundOrReturn, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以关闭剩余数量');
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === saleId);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的销售单不能关闭剩余');
  const line = (sale.lines || []).find((l) => l.id === lineId);
  if (!line) return fail('销售单明细不存在');
  const n = round3(num(qty, 0));
  if (!(n > 0)) return fail('关闭数量必须大于 0');
  const remaining = round3(Math.max(0, num(line.remainingQty, 0)));
  if (n > remaining + 0.005) return fail(`「${line.name}」剩余可关闭 ${remaining} 件，不能关闭 ${n} 件`);
  line.remainingQty = round3(remaining - n);
  line.closedRemainingQty = round3(num(line.closedRemainingQty, 0) + n);
  const record = {
    id: newId('cr'), salesOrderId: sale.id, orderItemId: line.id, qty: n,
    reason: text(reason, 300), refundOrReturn: ['refund', 'return', 'none'].includes(refundOrReturn) ? refundOrReturn : 'none',
    adjustmentId: '', operator: actorName(actor), at: nowISO(),
  };
  next.closeRemaining.push(record);
  recordChange(next, actor, {
    action: 'sale.closeRemaining', entityType: 'sale', entityId: sale.id, field: 'remainingQty',
    before: remaining, after: line.remainingQty, reason: text(reason, 300),
  });
  return finalize(next, actor, 'sale.closeRemaining', 'sale', sale.id, sale.no, `关闭剩余 ${sale.no}「${line.name}」${n} 件`);
}

export function packageAddressGroups(state) {
  const map = new Map();
  for (const pkg of (state.packages || []).filter((p) => p.status !== 'void')) {
    const key = `${pkg.receiver}|${pkg.phone}|${pkg.region}|${pkg.address}`;
    if (!map.has(key)) {
      map.set(key, {
        key, receiver: pkg.receiver, phone: pkg.phone, region: pkg.region, address: pkg.address,
        packages: [], qty: 0, salesOrderIds: new Set(), statuses: new Set(),
      });
    }
    const g = map.get(key);
    g.packages.push(pkg);
    g.qty = round3(g.qty + num(pkg.qty, 0));
    g.salesOrderIds.add(pkg.salesOrderId);
    g.statuses.add(pkg.status);
  }
  return [...map.values()].map((g) => {
    const statuses = [...g.statuses];
    const derivedStatus = statuses.includes('exception') ? 'exception'
      : statuses.every((s) => s === 'signed') ? 'signed'
        : statuses.includes('shipped') || statuses.includes('signed') ? 'shipped' : 'pending';
    return {
      ...g,
      packageIds: g.packages.map((p) => p.id),
      salesOrderIds: [...g.salesOrderIds],
      status: derivedStatus,
    };
  }).sort((a, b) => `${b.packages[0]?.createdAt || ''}`.localeCompare(`${a.packages[0]?.createdAt || ''}`));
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
  const oldCost = Number(product.costPrice || 0);
  const oldSale = Number(product.salePrice || 0);
  const newCost = round2(Math.max(0, num(input.costPrice, 0)));
  const newSale = round2(Math.max(0, num(input.salePrice, 0)));
  if (Math.abs(oldCost - newCost) > 0.005 || Math.abs(oldSale - newSale) > 0.005) {
    product.priceHistory = Array.isArray(product.priceHistory) ? product.priceHistory : [];
    product.priceHistory.push({
      at: nowISO(), by: actorName(actor),
      before: { costPrice: oldCost, salePrice: oldSale },
      after: { costPrice: newCost, salePrice: newSale },
    });
    product.priceHistory = product.priceHistory.slice(-50);
  }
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
    settleType: text(input.settleType, 40) || '现结',
    accountDays: Math.max(0, Math.floor(num(input.accountDays, 0))),
    leadTime: text(input.leadTime, 60),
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
  row.settleType = text(input.settleType, 40) || row.settleType || '现结';
  row.accountDays = Math.max(0, Math.floor(num(input.accountDays, row.accountDays)));
  row.leadTime = text(input.leadTime, 60) || row.leadTime;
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
    type: text(input.type, 40) || '终端客户',
    settleType: text(input.settleType, 40) || '现结',
    creditLimit: round2(Math.max(0, num(input.creditLimit, 0))),
    creditDays: Math.max(0, Math.floor(num(input.creditDays, 0))),
    discount: Math.min(100, Math.max(0, num(input.discount, 0))),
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
  row.type = text(input.type, 40) || row.type || '终端客户';
  row.settleType = text(input.settleType, 40) || row.settleType || '现结';
  row.creditLimit = round2(Math.max(0, num(input.creditLimit, row.creditLimit)));
  row.creditDays = Math.max(0, Math.floor(num(input.creditDays, row.creditDays)));
  row.discount = Math.min(100, Math.max(0, num(input.discount, row.discount || 0)));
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
      remainingQty: qty,
      closedRemainingQty: 0,
      amount: round2(qty * price),
      unitCost: round2(Math.max(0, num(line.unitCost, product.costPrice))),
      cost: round2(qty * Math.max(0, num(line.unitCost, product.costPrice))),
      supplierId: text(line.supplierId ?? product.supplierId, 80),
      estFreight: round2(Math.max(0, num(line.estFreight, 0))),
      priceLockId: '',
      cardContent: text(line.cardContent, 500),
      attachment: text(line.attachment, 300),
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

function lineSupplierIdOf(state, line) {
  const product = (state.products || []).find((p) => p.id === line.productId);
  return text(line.supplierId, 80) || text(product?.supplierId, 80) || 'AUTO';
}

function lineSupplierNameOf(state, supplierId) {
  return (state.suppliers || []).find((s) => s.id === supplierId)?.name || '未指定供应商';
}

/** 按供应商生成/更新母单下的履约子单；子单只引用母单商品行，不做财务销售单。 */
export function ensureSaleFulfillments(state, sale) {
  const old = Array.isArray(sale.fulfillments) ? sale.fulfillments : [];
  const groups = new Map();
  for (const line of sale.lines || []) {
    const supplierId = lineSupplierIdOf(state, line);
    if (!groups.has(supplierId)) groups.set(supplierId, []);
    groups.get(supplierId).push(line);
  }
  const nextChildren = [];
  let index = 0;
  for (const [supplierId, lines] of groups) {
    const existing = old.find((f) => f.supplierId === supplierId);
    const suffix = index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
    nextChildren.push({
      id: existing?.id || newId('ff'),
      no: existing?.no || `${sale.no}-${suffix}`,
      parentSaleId: sale.id,
      parentSaleNo: sale.no,
      supplierId,
      supplierName: lineSupplierNameOf(state, supplierId),
      lineIds: lines.map((line) => line.id),
      actualFreight: round2(Math.max(0, num(existing?.actualFreight, 0))),
      status: existing?.status || 'pending',
      note: existing?.note || '',
      createdAt: existing?.createdAt || nowISO(),
      updatedAt: existing?.updatedAt || nowISO(),
    });
    index += 1;
  }
  const before = JSON.stringify(old);
  sale.fulfillments = nextChildren;
  if (JSON.stringify(nextChildren) !== before) sale.updatedAt = nowISO();
  return nextChildren;
}

function syncFulfillmentFreight(next, sale) {
  for (const child of sale.fulfillments || []) {
    const nextFreight = round2((next.purchases || [])
      .filter((p) => p.salesId === sale.id && p.status !== 'cancelled'
        && (p.fulfillmentId === child.id || (!p.fulfillmentId && p.supplierId === child.supplierId)))
      .reduce((sum, p) => sum + num(p.freight, 0), 0));
    if (child.actualFreight !== nextFreight) {
      child.actualFreight = nextFreight;
      child.updatedAt = nowISO();
      sale.updatedAt = nowISO();
    }
  }
}

export function createSale(state, input, actor) {
  // v2.93：只拷贝会被 push 的集合，已有单据共享（只读）；按单 recalc，避免整库 clone
  const next = cloneForSaleCreate(state);
  const snapshot = customerSnapshot(next, input.customerId);
  if (!snapshot) return fail('请选择客户');
  if (!snapshot.customerName) return fail('客户名称不能为空');
  if (!next.customers.find((c) => c.id === input.customerId)?.active) return fail('该客户已停用');
  const normalized = normalizeSaleLines(next, input.lines);
  if (normalized.error) return fail(normalized.error);
  if (!normalized.lines.length) return fail('请至少添加一个商品');
  const newGoods = round2(normalized.lines.reduce((sum, l) => sum + num(l.qty, 0) * num(l.price, 0), 0));
  const newFreight = round2(Math.max(0, num(input.freight, 0)));
  const newAdvance = round2(normalized.lines.reduce((sum, l) => sum + num(l.qty, 0) * num(l.unitCost, 0), 0) + Math.max(0, num(input.freightCost, 0)));
  const credit = customerCreditStatus(next, input.customerId, newGoods + newFreight, newAdvance);
  const creditBlocked = credit.overLimit || credit.overdue > 0 || credit.advanceOver;
  const creditOverride = input.creditOverride === true && isAdmin(actor);
  const blockReason = credit.overLimit
    ? `账期超额：本单后应收 ${moneyText(credit.exposure)}，授信 ${moneyText(credit.limit)}`
    : credit.overdue > 0
      ? `客户有逾期未收 ${moneyText(credit.overdue)}`
      : `垫资超限：当前垫资 ${moneyText(credit.advance)}，阈值 ${moneyText(credit.advanceLimit)}`;
  if (creditBlocked && !creditOverride) {
    return fail(`${blockReason}；需要管理员授权才能继续`, { code: 'CREDIT_BLOCK', credit });
  }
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
    orderGroupNo: text(input.orderGroupNo, 40),
    customerOrderNo: text(input.customerOrderNo || input.externalNo, 60),
    quoteId: text(input.quoteId, 80),
    supplierId: text(input.supplierId, 80) || [...new Set(normalized.lines.map((l) => l.supplierId).filter(Boolean))][0] || '',
    businessUserId: text(input.businessUserId, 80) || actor.id || '',
    creditWarning: credit.overLimit
      ? `账期超额：本单后应收 ${moneyText(credit.exposure)}，授信 ${moneyText(credit.limit)}`
      : (credit.overdue > 0 ? `客户有逾期未收 ${moneyText(credit.overdue)}` : ''),
    advanceWarning: credit.advanceOver
      ? `垫资超限：当前垫资 ${moneyText(credit.advance)}，阈值 ${moneyText(credit.advanceLimit)}`
      : '',
    // v2.73（T11）：管理员授权记录，供「授信授权记录」页追溯
    creditOverride: creditBlocked && creditOverride
      ? { at: nowISO(), by: actor.id, byName: actorName(actor), reason: text(input.creditReason, 300), blocked: blockReason }
      : null,
    status: requestedStatus,
    lines: normalized.lines,
    goodsAmount: 0,
    freight: round2(Math.max(0, num(input.freight, 0))),
    freightCost: round2(Math.max(0, num(input.freightCost, 0))),
    depositAmount: round2(Math.max(0, num(input.depositAmount, 0))),
    balanceDueDate: isDate(input.balanceDueDate) ? input.balanceDueDate : '',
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
  recalcSale(next, sale.id);
  ensureSaleFulfillments(next, sale);
  const autoPo = input.skipAutoPurchase ? null : autoPurchaseForSale(next, sale, actor, { incremental: true });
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
    }, actor, { incremental: true });
    if (!paid.ok) return paid;
  }
  const locks = ensureSaleLocks(next, sale, actor, input);
  ensurePurchaseViews(next, sale, locks, input);
  resetSaleAudit(sale);
  for (const po of (next.purchases || []).filter((p) => p.salesId === sale.id)) resetPurchaseAudit(po, next);
  recordChange(next, actor, {
    action: 'sale.create',
    entityType: 'sale',
    entityId: sale.id,
    field: 'status',
    before: null,
    after: sale.status,
    reason: input.lockReason || '',
  });
  for (const lock of locks) {
    recordChange(next, actor, {
      action: 'price_lock.create',
      entityType: 'price_lock',
      entityId: lock.id,
      field: 'lockCostPrice',
      before: null,
      after: lock.lockCostPrice,
      reason: `${lock.priceSource}${input.lockReason ? ` · ${input.lockReason}` : ''}`,
    });
  }
  return finalize(next, actor, 'sale.create', 'sale', sale.id, sale.no,
    `新建销售单 ${sale.no} · ${sale.customerName} · ${sale.totalAmount} 元${autoPo?.length ? `（已自动生成采购单 ${autoPo.map((p) => p.no).join('、')}）` : ''}`, null, { skipRecalc: true });
}

/**
 * 销售单改了「实际采购运费」时，同步到由它自动生成、且未被手工改过的采购单。
 * 销售报价（freight）不在这里同步，避免加价/让利被采购成本覆盖。
 */
function syncAutoPurchaseFreight(next, sale, freight, actor) {
  const value = round2(Math.max(0, num(freight, 0)));
  const pos = (next.purchases || []).filter((po) => po.salesId === sale.id && po.autoGenerated && po.freightAuto && po.status !== 'cancelled');
  if (!pos.length) return;
  const totalGoods = round2(pos.reduce((sum, po) => sum + (num(po.goodsAmount, 0) || (po.lines || []).reduce((s, l) => s + num(l.amount, 0), 0)), 0)) || 1;
  let allocated = 0;
  pos.forEach((po, index) => {
    const goods = num(po.goodsAmount, 0) || (po.lines || []).reduce((s, l) => s + num(l.amount, 0), 0);
    const share = index === pos.length - 1 ? round2(value - allocated) : round2(value * (goods / totalGoods));
    allocated = round2(allocated + share);
    po.freight = share;
    if (actor) {
      po.updatedBy = actor.id;
      po.updatedByName = actorName(actor);
    }
    po.updatedAt = nowISO();
  });
}

/**
 * 销售单改实际运费会同步自动采购单运费；同步前先检查会不会把采购金额降到已付款以下。
 * 返回错误文案（不通过）或 null（可以改）。实际运费为 0 时同样校验。
 */
function checkAutoPurchaseFreightChange(next, sale, freight) {
  const value = round2(Math.max(0, num(freight, 0)));
  const pos = (next.purchases || []).filter((po) => po.salesId === sale.id && po.autoGenerated && po.freightAuto && po.status !== 'cancelled');
  const totalGoods = round2(pos.reduce((sum, po) => sum + (num(po.goodsAmount, 0) || (po.lines || []).reduce((s, l) => s + num(l.amount, 0), 0)), 0)) || 1;
  let allocated = 0;
  for (let index = 0; index < pos.length; index += 1) {
    const po = pos[index];
    const goods = num(po.goodsAmount, 0) || (po.lines || []).reduce((s, l) => s + num(l.amount, 0), 0);
    const share = index === pos.length - 1 ? round2(value - allocated) : round2(value * (goods / totalGoods));
    allocated = round2(allocated + share);
    const paid = round2(num(po.paid, 0));
    if (paid > round2(goods + share) + 0.005) {
      return `采购单 ${po.no} 已付款 ${paid} 元，改后采购金额 ${round2(goods + share)} 元，低于已付款；请先处理付款再改实际运费`;
    }
  }
  return null;
}

/**
 * 自动采购单改了实际运费/单价后，回写销售单：
 * - 运费写回 sale.freightCost（多张自动采购单合计）
 * - 商品单价按 productId 写回 sale.lines[].unitCost（商品排行、退货成本用实际价）
 * 手工采购单不回写；已取消/已退货的销售单不回写，保留历史成本。
 */
function writeBackAutoPurchaseToSale(next, po, forceFreight = false) {
  if (!po?.autoGenerated || !po.salesId) return;
  const sale = (next.sales || []).find((s) => s.id === po.salesId);
  if (!sale || ['cancelled', 'returned'].includes(sale.status)) return;
  const pos = (next.purchases || []).filter((p) => p.salesId === sale.id && p.autoGenerated && p.status !== 'cancelled');
  if (!pos.length) return;
  if (forceFreight || pos.some((p) => num(p.freight, 0) > 0 || p.freightAuto === true)) {
    sale.freightCost = round2(pos.reduce((sum, p) => sum + num(p.freight, 0), 0));
  }
  for (const purchase of pos) {
    for (const poLine of purchase.lines || []) {
      const saleLine = (sale.lines || []).find((l) => l.productId === poLine.productId);
      if (saleLine) saleLine.unitCost = round2(Math.max(0, num(poLine.cost, 0)));
    }
  }
  for (const child of sale.fulfillments || []) {
    child.actualFreight = round2(pos
      .filter((p) => p.fulfillmentId === child.id || (!p.fulfillmentId && p.supplierId === child.supplierId))
      .reduce((sum, p) => sum + num(p.freight, 0), 0));
    child.updatedAt = nowISO();
  }
}

/**
 * 取消/删除自动采购单时，按剩余自动采购单重算销售成本；全部取消时回退到商品库成本。
 */
function revertSaleCostFromPurchase(next, po) {
  if (!po?.autoGenerated || !po.salesId) return;
  const sale = (next.sales || []).find((s) => s.id === po.salesId);
  if (!sale || ['cancelled', 'returned'].includes(sale.status)) return;
  const others = (next.purchases || []).filter((p) => p.id !== po.id && p.salesId === sale.id && p.autoGenerated && p.status !== 'cancelled');
  if (others.length) {
    sale.freightCost = round2(others.reduce((sum, p) => sum + num(p.freight, 0), 0));
    for (const purchase of others) {
      for (const poLine of purchase.lines || []) {
        const saleLine = (sale.lines || []).find((l) => l.productId === poLine.productId);
        if (saleLine) saleLine.unitCost = round2(Math.max(0, num(poLine.cost, 0)));
      }
    }
    // 被删采购单独有的商品行，回退到商品库成本
    for (const poLine of po.lines || []) {
      const stillCovered = others.some((purchase) => (purchase.lines || []).some((line) => line.productId === poLine.productId));
      if (stillCovered) continue;
      const saleLine = (sale.lines || []).find((line) => line.productId === poLine.productId);
      if (!saleLine) continue;
      if (Math.abs(num(saleLine.unitCost, 0) - num(poLine.cost, 0)) < 0.005) {
        const product = (next.products || []).find((p) => p.id === saleLine.productId);
        saleLine.unitCost = round2(product ? product.costPrice : 0);
      }
    }
    return;
  }
  if (Math.abs(num(sale.freightCost, 0) - num(po.freight, 0)) < 0.005) sale.freightCost = 0;
  for (const poLine of po.lines || []) {
    const saleLine = (sale.lines || []).find((l) => l.productId === poLine.productId);
    if (!saleLine) continue;
    if (Math.abs(num(saleLine.unitCost, 0) - num(poLine.cost, 0)) < 0.005) {
      const product = (next.products || []).find((p) => p.id === saleLine.productId);
      saleLine.unitCost = round2(product ? product.costPrice : 0);
    }
  }
}

export function updateSale(state, id, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  { const warn = seasonLockError(next, sale.date); if (warn) appendAudit(next, actor, 'season.locked-edit', 'sale', sale.id, sale.no, `改动已封账季度单据：`); }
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
    // 编辑销售单时保留原行的 id/已退数量/实际成本价，避免把退货记录和采购回写成本冲掉
    const oldByProduct = new Map((sale.lines || []).map((line) => [line.productId, line]));
    for (const line of normalized.lines) {
      const old = oldByProduct.get(line.productId);
      if (old) {
        line.id = old.id;
        line.returnedQty = num(old.returnedQty, 0);
        line.unitCost = num(old.unitCost, line.unitCost);
      }
      if (line.qty + 0.005 < line.returnedQty) {
        return fail(`商品「${line.name}」已退 ${line.returnedQty} 件，数量不能小于已退数量`);
      }
    }
    for (const old of sale.lines || []) {
      if (num(old.returnedQty, 0) > 0.005 && !normalized.lines.some((line) => line.productId === old.productId)) {
        return fail(`商品「${old.name}」有退货记录，不能从销售单删除`);
      }
    }
    sale.lines = normalized.lines;
  }
  ensureSaleFulfillments(next, sale);
  if (input.date && isDate(input.date)) sale.date = input.date;
  if (input.contact !== undefined) sale.contact = text(input.contact, 60);
  if (input.phone !== undefined) sale.phone = text(input.phone, 40);
  if (input.address !== undefined) sale.address = text(input.address, 200);
  if (input.note !== undefined) sale.note = text(input.note, 500);
  if (input.customerOrderNo !== undefined) sale.customerOrderNo = text(input.customerOrderNo || input.externalNo, 60);
  if (input.freight !== undefined) sale.freight = round2(Math.max(0, num(input.freight, 0)));
  if (input.depositAmount !== undefined) sale.depositAmount = round2(Math.max(0, num(input.depositAmount, 0)));
  if (input.balanceDueDate !== undefined) sale.balanceDueDate = isDate(input.balanceDueDate) ? input.balanceDueDate : '';
  if (input.freightCost !== undefined) {
    const nextFreightCost = round2(Math.max(0, num(input.freightCost, 0)));
    // 先校验：同步采购运费不能把采购金额降到已付款以下
    const syncError = checkAutoPurchaseFreightChange(next, sale, nextFreightCost);
    if (syncError) return fail(syncError);
    sale.freightCost = nextFreightCost;
    // 实际采购运费 → 自动采购单（手工改过采购运费的不会被覆盖）
    syncAutoPurchaseFreight(next, sale, sale.freightCost, actor);
  }
  if (input.shippingCompany !== undefined) sale.shippingCompany = text(input.shippingCompany, 60);
  if (input.trackingNo !== undefined) sale.trackingNo = text(input.trackingNo, 80);
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  resetSaleAudit(sale);
  for (const po of (next.purchases || []).filter((p) => p.salesId === sale.id)) resetPurchaseAudit(po, next);
  if (sale.received > sale.totalAmount + 0.005) {
    return fail(`订单金额改为 ${sale.totalAmount} 元，但已收款 ${sale.received} 元，请先调整收款流水`);
  }
  const editNote = actor.id !== sale.createdBy && sale.createdBy
    ? `（${actorName(actor)} 修改了 ${sale.createdByName || '他人'} 创建的单据）` : '';
  const before = state.sales.find((s) => s.id === id);
  recordChange(next, actor, {
    action: 'sale.update',
    entityType: 'sale',
    entityId: sale.id,
    field: 'totalAmount',
    before: before ? before.totalAmount : null,
    after: sale.totalAmount,
    reason: input.changeReason || editNote || '修改销售单',
  });
  return finalize(next, actor, 'sale.update', 'sale', sale.id, sale.no, `修改销售单 ${sale.no}${editNote}`, { received: sale.received, totalAmount: sale.totalAmount });
}

/**
 * 单独修改运费：不受「已完成/已发货」限制，方便后期和物流核对后改。
 * 销售运费由客户承担，改大改小都会影响订单金额和待收；若已收款超过新金额则拒绝。
 */
/** 管理员/制单人确认异常单，保留原因；异常单仍可继续操作 */
export function approveSaleAudit(state, id, note, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (sale.auditStatus !== 'pending') return fail('这张单没有待审核的异常');
  sale.auditStatus = 'approved';
  sale.auditedAt = nowISO();
  sale.auditedByName = actorName(actor);
  sale.auditNote = text(note, 300);
  return finalize(next, actor, 'sale.audit', 'sale', sale.id, sale.no,
    `销售单 ${sale.no} 异常审核通过${sale.auditNote ? `：${sale.auditNote}` : ''}`, null, { skipRecalc: true });
}

export function approvePurchaseAudit(state, id, note, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.auditStatus !== 'pending') return fail('这张采购单没有待审核的异常');
  po.auditStatus = 'approved';
  po.auditedAt = nowISO();
  po.auditedByName = actorName(actor);
  po.auditNote = text(note, 300);
  return finalize(next, actor, 'purchase.audit', 'purchase', po.id, po.no,
    `采购单 ${po.no} 异常审核通过${po.auditNote ? `：${po.auditNote}` : ''}`, null, { skipRecalc: true });
}

/**
 * 已发货/已完成订单更正单价：不要求反审核，直接改价并留痕。
 * 已封账季度只有管理员能强制改；改完重新判断异常，异常单回到待审核。
 */
export function changeSalePrice(state, id, items, reason, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的销售单不能改价');
  const why = text(reason, 300);
  if (!why) return fail('请填写改价原因');
  if (!Array.isArray(items) || !items.length) return fail('请填写要更正的单价');
  const lockWarn = seasonLockError(next, sale.date);
  if (lockWarn && !isAdmin(actor)) return fail(`${lockWarn}（需要管理员强制修改）`);
  const oldTotal = sale.totalAmount;
  for (const item of items) {
    const line = (sale.lines || []).find((l) => l.id === item.lineId);
    if (!line) return fail('商品行不存在，请刷新后重试');
    const price = round2(num(item.price, NaN));
    if (!Number.isFinite(price) || price < 0) return fail(`商品 ${line.name} 的单价不正确`);
    line.price = price;
    line.amount = round2(price * num(line.qty, 0));
  }
  recalcAll(next);
  const approvalLimit = Number(next.settings?.approvalAmount || 0);
  if (approvalLimit > 0 && Math.abs(Number(sale.totalAmount) - Number(oldTotal)) > approvalLimit && !isAdmin(actor)) {
    return fail(`本次改价金额变化超过 ${approvalLimit} 元，需要管理员操作`);
  }
  resetSaleAudit(sale);
  for (const po of (next.purchases || []).filter((p) => p.salesId === sale.id)) resetPurchaseAudit(po, next);
  if (num(sale.received, 0) > num(sale.totalAmount, 0) + 0.005) {
    sale.auditReasons = [...(sale.auditReasons || []), `改价后已收款超过订单金额 ${moneyText(num(sale.received, 0) - num(sale.totalAmount, 0))}`];
  }
  if (lockWarn) appendAudit(next, actor, 'season.locked-edit', 'sale', sale.id, sale.no, `管理员强制改价：${why}`);
  recordChange(next, actor, {
    action: 'sale.price', entityType: 'sale', entityId: sale.id, field: 'price',
    before: oldTotal, after: sale.totalAmount, reason: why,
  });
  return finalize(next, actor, 'sale.price', 'sale', sale.id, sale.no,
    `更正销售价 ${sale.no}：${oldTotal} → ${sale.totalAmount} 元（${why}）`, null, { skipRecalc: true });
}

/**
 * 采购单更正采购价：已付款也可改；差额由供应商应付/预付承接。
 */
export function changePurchasePrice(state, id, items, reason, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能改价');
  const why = text(reason, 300);
  if (!why) return fail('请填写改价原因');
  if (!Array.isArray(items) || !items.length) return fail('请填写要更正的采购价');
  const lockWarn = seasonLockError(next, po.date);
  if (lockWarn && !isAdmin(actor)) return fail(`${lockWarn}（需要管理员强制修改）`);
  const oldTotal = po.totalAmount;
  for (const item of items) {
    const line = (po.lines || []).find((l) => l.id === item.lineId);
    if (!line) return fail('商品行不存在，请刷新后重试');
    const cost = round2(num(item.cost, NaN));
    if (!Number.isFinite(cost) || cost < 0) return fail(`商品 ${line.name} 的采购价不正确`);
    line.cost = cost;
    line.amount = round2(cost * num(line.qty, 0));
  }
  recalcAll(next);
  resetPurchaseAudit(po, next);
  const sale = next.sales.find((s) => s.id === po.salesId);
  if (sale) resetSaleAudit(sale);
  if (num(po.paid, 0) > num(po.totalAmount, 0) + 0.005) {
    po.auditReasons = [...(po.auditReasons || []), `已付款超过采购金额 ${moneyText(num(po.paid, 0) - num(po.totalAmount, 0))}`];
  }
  if (lockWarn) appendAudit(next, actor, 'season.locked-edit', 'purchase', po.id, po.no, `管理员强制改价：${why}`);
  recordChange(next, actor, {
    action: 'purchase.price', entityType: 'purchase', entityId: po.id, field: 'price',
    before: oldTotal, after: po.totalAmount, reason: why,
  });
  return finalize(next, actor, 'purchase.price', 'purchase', po.id, po.no,
    `更正采购价 ${po.no}：${oldTotal} → ${po.totalAmount} 元（${why}）`, null, { skipRecalc: true });
}

export function updateSaleFreight(state, id, input, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的销售单不能修改运费');
  const freight = round2(Math.max(0, num(input.freight, sale.freight)));
  const freightCost = round2(Math.max(0, num(input.freightCost, sale.freightCost)));
  const oldFreight = sale.freight;
  const oldFreightCost = sale.freightCost;
  if (input.freightCost !== undefined) {
    // 先校验：同步采购运费不能把采购金额降到已付款以下
    const syncError = checkAutoPurchaseFreightChange(next, sale, freightCost);
    if (syncError) return fail(syncError);
  }
  sale.freight = freight;
  sale.freightCost = freightCost;
  if (input.freightCost !== undefined) syncAutoPurchaseFreight(next, sale, freightCost, actor);
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  if (sale.received > sale.totalAmount + 0.005) {
    return fail(`改后订单金额为 ${sale.totalAmount} 元，但已收款 ${sale.received} 元，请先处理收款再改运费`);
  }
  recordChange(next, actor, {
    action: 'sale.freight',
    entityType: 'sale',
    entityId: sale.id,
    field: 'freight',
    before: oldFreight,
    after: freight,
    reason: `实付运费 ${oldFreightCost} → ${freightCost}`,
  });
  return finalize(
    next, actor, 'sale.freight', 'sale', sale.id, sale.no,
    `修改销售单 ${sale.no} 运费：${oldFreight} → ${freight} 元（实付 ${oldFreightCost} → ${freightCost}）`,
    { oldFreight, freight, oldFreightCost, freightCost, totalAmount: sale.totalAmount },
  );
}

/**
 * 销售单取消时，应该联动取消哪些采购单？
 * 只取消「待下单」的：还没真向供应商下单，取消不会造成损失；
 * 「供应商已发 / 已到货」的留着，让用户走采购退货，避免把已发生的成本抹掉。
 * 纯函数，方便单测。
 */
export function linkedPurchaseCancelPlan(state, saleId) {
  const sale = (state.sales || []).find((x) => x.id === saleId);
  if (!sale) return [];
  return (state.purchases || [])
    .filter((p) => p.salesId === saleId && p.status === 'pending')
    .map((p) => ({ id: p.id, no: p.no, supplierName: p.supplierName || '' }));
}

/** 按上面算出的计划，把采购单标记为取消（供 changeSaleStatus 调用） */
function cancelPurchasesOfSale(state, saleId, reason) {
  const plan = linkedPurchaseCancelPlan(state, saleId);
  for (const item of plan) {
    const po = (state.purchases || []).find((p) => p.id === item.id);
    if (!po) continue;
    po.status = 'cancelled';
    po.cancelledAt = nowISO();
    po.cancelReason = text(reason || '销售单取消，采购单联动取消', 200);
    po.updatedAt = nowISO();
  }
  return plan;
}
export function changeSaleStatus(state, id, status, actor, extra = {}, options = {}) {
  // v2.93：普通流转只深拷贝目标单；取消/退货会动本客户收款核销，深拷贝目标单+本客户收款单
  const currentSale = state.sales?.find((s) => s.id === id);
  const simple = !['cancelled', 'returned'].includes(status) && currentSale?.status !== 'returned';
  const next = simple ? cloneForSalePatch(state, id) : cloneForSaleFlow(state, id);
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
  if (status === 'completed') {
    const packages = (next.packages || []).filter((p) => p.salesOrderId === sale.id && p.status !== 'void');
    if (packages.length && !packages.every((p) => p.status === 'signed')) {
      return fail('还有未签收的包裹，请先在包裹页签收；全部签收后会自动完成');
    }
    sale.completedAt = nowISO();
  }
  let movedToAdvance = 0;
  let returnedValue = 0;
  let reverseInfo = { reversed: 0, reallocated: 0 };
  if (status === 'cancelled') {
    sale.cancelledAt = nowISO();
    sale.cancelReason = text(extra.reason, 200);
    // 已收款不悬空：解除核销，款项留在收款单里成为客户预收余额
    movedToAdvance = detachSaleAllocations(next, sale.id);
    // 联动：还没向供应商下单的采购单一起取消，避免留下僵尸单
    cancelPurchasesOfSale(next, sale.id, sale.cancelReason);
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
  recordChange(next, actor, {
    action: 'sale.status',
    entityType: 'sale',
    entityId: sale.id,
    field: 'status',
    before: current.label,
    after: SALE_STATUS[status].label,
    reason: text(extra.reason, 300),
  });
  recalcSale(next, sale.id, { skipPurchaseRecalc: true });
  return finalize(next, actor, 'sale.status', 'sale', sale.id, sale.no, summary, {
    from: current.label,
    to: SALE_STATUS[status].label,
    movedToAdvance,
    returned: returnedValue,
    reversed: reverseInfo.reversed,
    balanceAfter: balanceNow,
  }, { skipRecalc: true, skipValidate: options.skipValidate === true });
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

/** 供应商往来总账：有效采购单（未取消）的采购额、已付、未付 */
export function supplierLedger(state, supplierId) {
  const all = (state.purchases || []).filter((p) => p.supplierId === supplierId);
  const active = all.filter((p) => p.status !== 'cancelled');
  const sum = (rows, fn) => round2(rows.reduce((acc, row) => acc + fn(row), 0));
  return {
    supplierId,
    purchaseCount: active.length,
    purchaseAmount: sum(active, (p) => num(p.totalAmount, 0)),
    paid: sum(active, (p) => num(p.paid, 0)),
    unpaid: sum(active, (p) => Math.max(0, num(p.totalAmount, 0) - num(p.paid, 0))),
    credit: sum(active, (p) => Math.max(0, num(p.paid, 0) - num(p.totalAmount, 0))),
    cancelledCount: all.length - active.length,
    purchases: active,
  };
}

/** 所有供应商的采购/已付/未付汇总，用于供应商页和总账单 */
export function supplierBalances(state) {
  return (state.suppliers || []).map((supplier) => ({
    ...supplier,
    ...supplierLedger(state, supplier.id),
  }));
}

/** 订单组汇总：同一 order_group_no 的多张销售单，用于客户对账/收款分摊 */
export function orderGroupSummaries(state) {
  const map = new Map();
  for (const sale of state.sales || []) {
    if (!sale.orderGroupNo) continue;
    if (!map.has(sale.orderGroupNo)) {
      map.set(sale.orderGroupNo, {
        orderGroupNo: sale.orderGroupNo,
        customerId: sale.customerId,
        customerName: sale.customerName,
        sales: [],
        totalAmount: 0,
        received: 0,
        unpaid: 0,
        estimatedProfit: 0,
        suppliers: new Set(),
        statuses: new Set(),
        createdAt: sale.createdAt,
      });
    }
    const group = map.get(sale.orderGroupNo);
    group.sales.push(sale);
    group.totalAmount = round2(group.totalAmount + num(sale.totalAmount, 0));
    group.received = round2(group.received + num(sale.received, 0));
    group.unpaid = round2(group.unpaid + Math.max(0, num(sale.totalAmount, 0) - num(sale.received, 0)));
    group.estimatedProfit = round2(group.estimatedProfit + num(sale.estimatedProfit ?? sale.profit, 0));
    if (sale.supplierId) group.suppliers.add(sale.supplierId);
    group.statuses.add(sale.status);
  }
  return [...map.values()].map((g) => ({
    ...g,
    suppliers: [...g.suppliers].map((id) => state.suppliers.find((s) => s.id === id)).filter(Boolean),
    statuses: [...g.statuses],
    salesCount: g.sales.length,
  })).sort((a, b) => `${b.createdAt}`.localeCompare(`${a.createdAt}`));
}

/** 采购汇总视图 + 锁价明细 */
/**
 * 采购单推送文本（企微/微信群 markdown，纯文本也够用）。
 * v2.67 从 server.js 提到这里，便于单测与以后复用；server 端只负责发 webhook。
 */
export function purchasePushText(po) {
  const lines = (po.lines || []).map((l) => `- ${l.name}${l.spec ? `（${l.spec}）` : ''} × ${l.qty}，采购价 ${round2(l.cost)}/件`);
  const head = [`【采购下单】${po.supplierName || ''}`, `采购单：${po.no}（${po.date}）`];
  if (po.salesNo) {
    head.push(`销售单：${po.salesNo}${po.customerName ? ` · 客户 ${po.customerName}` : ''}${po.orderGroupNo ? ` · 订单组 ${po.orderGroupNo}` : ''}`);
  }
  if (po.expectedDate) head.push(`预计到货：${po.expectedDate}`);
  return [
    ...head,
    ...lines,
    `运费：${round2(po.freight)}`,
    `采购金额：${round2(po.totalAmount)}`,
    '请确认交期和加卡说明。',
  ].join('\n');
}

export function purchaseViewDetail(state, view) {
  const locks = (view.lockIds || []).map((id) => state.priceLocks.find((l) => l.id === id)).filter(Boolean);
  const sale = state.sales.find((s) => s.id === view.salesOrderId);
  const lines = (sale?.lines || []).map((line) => {
    const lock = locks.find((l) => l.orderItemId === line.id);
    return { ...line, lock };
  });
  return { view, sale, locks, lines };
}

export function purchaseViewList(state) {
  return (state.purchaseViews || []).slice().sort((a, b) => `${b.createdAt}`.localeCompare(`${a.createdAt}`));
}

/** 采购汇总视图付款：一笔付款挂一张视图，累计后派生付款状态 */
export function addPurchaseViewPayment(state, viewId, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有付款权限');
  const next = clone(state);
  const view = (next.purchaseViews || []).find((v) => v.id === viewId);
  if (!view) return fail('采购汇总不存在');
  const amount = round2(Math.max(0, num(input.amount, 0)));
  if (!(amount > 0)) return fail('付款金额必须大于 0');
  const due = round2(num(view.totalCost, 0) + num(view.freight, 0));
  const paid = round2((next.purchasePayments || []).filter((p) => p.viewId === view.id).reduce((sum, p) => sum + num(p.amount, 0), 0));
  if (paid + amount > due + 0.005) return fail(`付款后超过应付 ${due} 元，请核对金额`);
  if (!Array.isArray(next.purchasePayments)) next.purchasePayments = [];
  next.purchasePayments.push({
    id: newId('pp'), viewId: view.id, supplierId: view.supplierId, amount,
    date: isDate(input.date) ? input.date : dateISO(),
    method: PAYMENT_METHODS.includes(input.method) ? input.method : (text(input.method, 20) || '其他'),
    note: text(input.note, 200), by: actorName(actor), at: nowISO(),
  });
  recordChange(next, actor, {
    action: 'purchase_view.payment', entityType: 'purchase_view', entityId: view.id, field: 'paid',
    before: paid, after: round2(paid + amount), reason: text(input.note, 200),
  });
  return finalize(next, actor, 'purchase_view.payment', 'purchase_view', view.id, view.no, `采购汇总 ${view.no} 付款 ${amount} 元`);
}

/** 实价补录：更新锁价记录实际成本，并回写母单行成本 */
export function updatePriceLockActual(state, lockId, input, actor) {
  if (!canManageBusiness(actor)) return fail('没有实价补录权限');
  const next = clone(state);
  const lock = (next.priceLocks || []).find((l) => l.id === lockId);
  if (!lock) return fail('锁价记录不存在');
  const actual = round2(Math.max(0, num(input.actualCostPrice, 0)));
  if (!(actual > 0)) return fail('实际成本必须大于 0');
  lock.actualCostPrice = actual;
  lock.actualRecordedAt = nowISO();
  lock.diffAmount = round2(actual - num(lock.lockCostPrice, 0));
  lock.diffNote = text(input.note, 300);
  const sale = next.sales.find((s) => s.id === lock.salesOrderId);
  const line = (sale?.lines || []).find((l) => l.id === lock.orderItemId);
  if (line) line.unitCost = actual;
  recordChange(next, actor, {
    action: 'price_lock.actual', entityType: 'price_lock', entityId: lock.id, field: 'actualCostPrice',
    before: lock.lockCostPrice, after: actual, reason: text(input.note, 300),
  });
  return finalize(next, actor, 'price_lock.actual', 'price_lock', lock.id, '', `锁价实价补录：${lock.lockCostPrice} → ${actual} 元`);
}

/** 供应商×月对账：锁价 ↔ 付款 ↔ 包裹发货数量 */
export function supplierReconciliation(state, supplierId, from, to) {
  const start = isDate(from) ? from : dateISO();
  const end = isDate(to) ? to : start;
  const views = (state.purchaseViews || []).filter((v) => v.supplierId === supplierId).filter((v) => {
    const sale = state.sales.find((s) => s.id === v.salesOrderId);
    const d = sale?.date || String(v.createdAt || '').slice(0, 10);
    return d >= start && d <= end;
  }).map((v) => {
    const payments = (state.purchasePayments || []).filter((p) => p.viewId === v.id);
    const pkgs = (state.packages || []).filter((p) => p.supplierId === supplierId && p.salesOrderId === v.salesOrderId && p.status !== 'void');
    return {
      ...v,
      payments,
      paid: round2(payments.reduce((sum, p) => sum + num(p.amount, 0), 0)),
      shippedQty: round3(pkgs.reduce((sum, p) => sum + num(p.qty, 0), 0)),
      packageCount: pkgs.length,
    };
  });
  const locks = (state.priceLocks || []).filter((l) => l.supplierId === supplierId);
  return {
    supplierId, from: start, to: end, views,
    totalCost: round2(views.reduce((sum, v) => sum + num(v.totalCost, 0), 0)),
    totalFreight: round2(views.reduce((sum, v) => sum + num(v.freight, 0), 0)),
    totalPaid: round2(views.reduce((sum, v) => sum + num(v.paid, 0), 0)),
    totalQty: round3(views.reduce((sum, v) => sum + num(v.totalQty, 0), 0)),
    totalShipped: round3(views.reduce((sum, v) => sum + num(v.shippedQty, 0), 0)),
    lockCount: locks.length,
    packageCount: views.reduce((sum, v) => sum + num(v.packageCount, 0), 0),
  };
}

/** 客户×月/订单组对账：应收 ↔ 已收 ↔ 调整项 */
export function customerReconciliation(state, customerId, from, to, orderGroupNo = '') {
  const start = isDate(from) ? from : dateISO();
  const end = isDate(to) ? to : start;
  const sales = (state.sales || []).filter((s) => s.customerId === customerId && s.status !== 'cancelled')
    .filter((s) => s.date >= start && s.date <= end)
    .filter((s) => !orderGroupNo || s.orderGroupNo === orderGroupNo);
  const receipts = (state.receipts || []).filter((r) => r.customerId === customerId && !r.cancelledAt)
    .filter((r) => r.date >= start && r.date <= end);
  const returns = (state.returnOrders || []).filter((r) => r.customerId === customerId && r.date >= start && r.date <= end);
  const payouts = (state.refundPayouts || []).filter((p) => p.customerId === customerId && p.date >= start && p.date <= end);
  const adjustments = (state.adjustments || []).filter((a) => a.entityType === 'customer' && a.entityId === customerId);
  const totalAmount = round2(sales.reduce((sum, s) => sum + num(s.totalAmount, 0), 0));
  const totalReceived = round2(sales.reduce((sum, s) => sum + num(s.received, 0), 0));
  const totalUnpaid = round2(sales.reduce((sum, s) => sum + Math.max(0, num(s.totalAmount, 0) - num(s.received, 0)), 0));
  return {
    customerId, from: start, to: end, orderGroupNo, sales,
    totalAmount, totalReceived, totalUnpaid,
    returnsAmount: round2(returns.reduce((sum, r) => sum + Math.abs(num(r.amount, 0)), 0)),
    receiptAmount: round2(receipts.reduce((sum, r) => sum + num(r.amount, 0), 0)),
    payoutAmount: round2(payouts.reduce((sum, p) => sum + num(p.amount, 0), 0)),
    adjustmentsAmount: round2(adjustments.reduce((sum, a) => sum + num(a.amount, 0), 0)),
    salesCount: sales.length,
    receiptCount: receipts.length,
    returnCount: returns.length,
  };
}

/** 客户授信/逾期/垫资触碰：返回警告，不强制阻塞（管理员可在业务上决定继续） */
export function customerCreditStatus(state, customerId, addAmount = 0, addAdvance = 0) {
  const customer = (state.customers || []).find((c) => c.id === customerId);
  if (!customer) return { customerId, limit: 0, exposure: 0, overdue: 0, overLimit: false, advance: 0, advanceLimit: 0, advanceOver: false };
  const active = (state.sales || []).filter((s) => s.customerId === customerId && !['cancelled', 'returned'].includes(s.status));
  const outstanding = round2(active.reduce((sum, s) => sum + Math.max(0, num(s.totalAmount, 0) - num(s.returnedAmount, 0) - num(s.received, 0)), 0));
  const limit = round2(Math.max(0, num(customer.creditLimit, 0)));
  const today = dateISO();
  let overdue = 0;
  for (const s of active) {
    const unpaid = Math.max(0, num(s.totalAmount, 0) - num(s.returnedAmount, 0) - num(s.received, 0));
    if (unpaid <= 0.005) continue;
    if (!customer.creditDays) continue;
    const due = new Date(`${s.date}T00:00:00`);
    due.setDate(due.getDate() + Number(customer.creditDays || 0));
    const dueText = dateISO(due);
    if (dueText < today) overdue = round2(overdue + unpaid);
  }
  const exposure = round2(outstanding + Math.max(0, num(addAmount, 0)));
  const advanceLimit = round2(Math.max(0, num(state.settings?.advanceLimit, 0)));
  const advance = round2(active.reduce((sum, s) => sum + Math.max(0, num(s.lockedCost ?? s.actualCost ?? 0, 0) + num(s.freightCost, 0) - num(s.received, 0)), 0) + Math.max(0, num(addAdvance, 0)));
  return {
    customerId, limit, exposure, overdue, overLimit: limit > 0 && exposure > limit + 0.005,
    advance, advanceLimit, advanceOver: advanceLimit > 0 && advance > advanceLimit + 0.005,
    outstanding,
  };
}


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

/** 销售单自动生成采购单：按供应商拆成 1~N 张，关联原销售单/客户/订单组，已有有效采购单的供应商跳过 */
function autoPurchaseForSale(next, sale, actor, options = {}) {
  if (next.settings?.autoPurchase === false) return [];
  if (!sale.lines?.length) return [];
  // 直发模式：客户运费是收入，不能自动当成供应商实际运费
  const totalFreight = round2(num(sale.freightCost, 0));
  if (totalFreight > 0) sale.freightCost = totalFreight;
  const customer = next.customers.find((c) => c.id === sale.customerId);
  const groups = new Map();
  for (const line of sale.lines) {
    const product = next.products.find((p) => p.id === line.productId);
    const supplierId = text(line.supplierId, 80) || text(product?.supplierId, 80) || 'AUTO';
    if (!groups.has(supplierId)) groups.set(supplierId, []);
    groups.get(supplierId).push(line);
  }
  if (!groups.size) return [];
  const groupList = [...groups.entries()];
  const totalGoods = round2(groupList.reduce((sum, [, lines]) => sum + lines.reduce((s, l) => s + num(l.unitCost, 0) * num(l.qty, 0), 0), 0)) || 1;
  let allocatedFreight = 0;
  const created = [];
  for (let index = 0; index < groupList.length; index += 1) {
    const [supplierId, groupLines] = groupList[index];
    let supplier = next.suppliers.find((s) => s.id === supplierId);
    if (!supplier) {
      supplier = next.suppliers.find((s) => s.code === 'AUTO');
      if (!supplier) {
        supplier = {
          id: newId('s'), code: 'AUTO', name: '自动采购', contact: '', phone: '', address: '',
          note: '销售单自动生成采购单时使用', active: true, createdAt: nowISO(), updatedAt: nowISO(),
        };
        next.suppliers.push(supplier);
      }
    }
    const exists = (next.purchases || []).some((p) => p.salesId === sale.id && p.supplierId === supplier.id && p.status !== 'cancelled');
    if (exists) continue;
    const normalized = normalizePurchaseLines(next, groupLines.map((l) => ({
      productId: l.productId, cost: l.unitCost, qty: l.qty,
    })));
    if (normalized.error || !normalized.lines.length) continue;
    const groupGoods = groupLines.reduce((sum, l) => sum + num(l.unitCost, 0) * num(l.qty, 0), 0);
    const freight = index === groupList.length - 1
      ? round2(totalFreight - allocatedFreight)
      : round2(totalFreight * (groupGoods / totalGoods));
    allocatedFreight = round2(allocatedFreight + freight);
    const fulfillment = (sale.fulfillments || []).find((f) => f.supplierId === supplier.id);
    const purchase = {
      id: newId('po'),
      no: generateDocumentNo(next, 'purchase', sale.date),
      date: sale.date,
      supplierId: supplier.id,
      supplierName: supplier.name,
      fulfillmentId: fulfillment?.id || '',
      fulfillmentNo: fulfillment?.no || '',
      salesId: sale.id,
      salesNo: sale.no,
      customerId: sale.customerId || '',
      customerName: sale.customerName || customer?.name || '',
      orderGroupNo: sale.orderGroupNo || '',
      saleTotalAmount: round2(num(sale.totalAmount, 0)),
      status: 'pending',
      lines: normalized.lines,
      goodsAmount: 0,
      freight,
      freightAuto: freight > 0,
      autoGenerated: true,
      // 生成时把关联销售单的毛利风险快照下来：详情页不用再异步查，销售单后面改了也不会串
      riskBelowCost: (sale.lines || []).some((l) => num(l.price, 0) < num(l.unitCost, 0) - 0.005),
      riskProfit: round2(num(sale.profit, 0)),
      totalQty: 0,
      totalAmount: 0,
      payments: [],
      paid: 0,
      expectedDate: (() => {
        const days = Math.max(0, parseInt(String(supplier?.leadTime || '').match(/\d+/)?.[0] || '0', 10));
        if (!days || !sale.date) return '';
        return new Date(new Date(`${sale.date}T00:00:00Z`).getTime() + days * 86400000).toISOString().slice(0, 10);
      })(),
      shippingCompany: '',
      trackingNo: '',
      note: `由销售单 ${sale.no} 自动生成（客户：${sale.customerName || customer?.name || '—'}）${freight > 0 ? `，运费 ${freight} 元按客户运费分摊，可修改` : ''}`,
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
    created.push(purchase);
  }
  if (created.length) {
    for (const child of sale.fulfillments || []) {
      child.actualFreight = round2((next.purchases || [])
        .filter((p) => p.salesId === sale.id && p.fulfillmentId === child.id && p.status !== 'cancelled')
        .reduce((sum, p) => sum + num(p.freight, 0), 0));
    }
    if (options.incremental) recalcSale(next, sale.id);
    else recalcAll(next);
  }
  return created;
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
      fulfillmentId: i.fulfillmentId || '',
      fulfillmentNo: i.fulfillmentNo || '',
      supplierId: i.supplierId || '',
      supplierName: i.supplierName || '',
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
    const child = (sale.fulfillments || []).find((f) => (f.lineIds || []).includes(line.id));
    detail.push({
      lineId: line.id, name: line.name, qty, unitPrice: line.price, amount,
      fulfillmentId: child?.id || '', fulfillmentNo: child?.no || '',
      supplierId: child?.supplierId || '', supplierName: child?.supplierName || '',
    });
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
  const receivedBefore = num(sale.received, 0);
  allocateToSaleFromPool(next, sale, restoreAmount, actor);
  // v2.72（T16）：那笔退款如果已被别的单据用掉，预收会不够，这里把差额报出来让界面提示
  const restoredToSale = round2(num(sale.received, 0) - receivedBefore);
  const shortfall = round2(Math.max(0, restoreAmount - restoredToSale));
  restoreSaleStatusAfterReturn(sale, record);
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  recalcAll(next);
  const balanceAfter = customerBalance(next, sale.customerId);
  const result = finalize(next, actor, 'sale.partialReturn.void', 'sale', sale.id, sale.no,
    `撤销销售单 ${sale.no} 的部分退货（${record.items.map((i) => `${i.name}×${i.qty}`).join('、') || '仅退运费'}），退货入账 ${record.amount} 元已冲回，客户余额 ${balanceBefore} → ${balanceAfter} 元`,
    { returnId, amount: record.amount, balanceBefore, balanceAfter, shortfall });
  if (!result.ok) return result;
  return { ...result, shortfall, restoreAmount, restoredToSale };
}

/** 批量改状态：只改状态与物流，不改单据内容；任一失败则整批不生效 */
export function batchChangeSaleStatus(state, ids, status, actor, extra = {}) {
  if (!['processing', 'shipped', 'completed'].includes(status)) return fail('批量改状态只支持处理中 / 已发货 / 已完成');
  let next = state;
  const changed = [];
  for (const id of ids) {
    const result = changeSaleStatus(next, id, status, actor, extra, { skipFlow: true, skipValidate: true });
    if (!result.ok) return fail(`销售单 ${next.sales.find((s) => s.id === id)?.no || id}：${result.error}`);
    next = result.state;
    changed.push(id);
  }
  // 每张单的 finalize 已跳过全量校验，批量结束统一校验一次
  const errors = validateState(next);
  if (errors.length) return fail(errors[0], { errors });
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
function pushReceipt(next, input, actor, options = {}) {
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
  if (options.incremental) {
    const affected = new Set(allocations.map((a) => a.saleId));
    for (const id of affected) recalcSale(next, id, { skipPurchaseRecalc: options.skipPurchaseRecalc === true });
  } else {
    recalcAll(next);
  }
  return { ok: true, receipt };
}

/** 新增一笔收款（可核销到一张或多张销售单；不传 allocations 就是预收款）。 */
export function createReceipt(state, input, actor) {
  // v2.93：只深拷贝被核销的销售单，收款单增量 recalc（不再整库 clone + 两次 recalcAll）
  const affected = (input.allocations || []).map((a) => a.saleId).filter(Boolean);
  const next = cloneForReceipt(state, affected);
  const result = pushReceipt(next, input, actor, { incremental: true, skipPurchaseRecalc: true });
  if (!result.ok) return result;
  const { receipt } = result;
  const allocText = receipt.allocations.length ? `核销 ${receipt.allocations.length} 张单` : '预收款未核销';
  return finalize(
    next, actor, 'receipt.create', 'receipt', receipt.id, receipt.no,
    `收款单 ${receipt.no} · ${receipt.customerName} · ${receipt.amount} 元（${receipt.method}，${allocText}）`,
    { amount: receipt.amount, allocations: receipt.allocations.length, method: receipt.method },
    { skipRecalc: true },
  );
}

/**
 * 简化版收款：输入客户 + 金额，自动按最早欠款订单抵扣，多余留作预收。
 * 不需要用户手工选订单、填每张抵扣多少。
 */
export function createReceiptAuto(state, input, actor) {
  const customer = (state.customers || []).find((c) => c.id === input.customerId);
  if (!customer) return fail('客户不存在');
  const amount = round2(num(input.amount, 0));
  if (!(amount > 0)) return fail('收款金额必须大于 0');
  if (!isDate(input.date)) return fail('请选择收款日期');
  const sales = (state.sales || [])
    .filter((s) => s.customerId === customer.id && !['cancelled', 'returned'].includes(s.status))
    .sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  let left = amount;
  const allocations = [];
  for (const sale of sales) {
    if (left <= 0.005) break;
    const net = Math.max(0, num(sale.totalAmount, 0) - num(sale.returnedAmount, 0));
    const unpaid = round2(Math.max(0, net - num(sale.received, 0)));
    if (unpaid <= 0.005) continue;
    const take = round2(Math.min(left, unpaid));
    allocations.push({ saleId: sale.id, amount: take });
    left = round2(left - take);
  }
  return createReceipt(state, {
    customerId: customer.id,
    amount,
    date: input.date,
    method: input.method,
    note: text(input.note, 200) || `自动抵扣 ${allocations.length} 张订单${left > 0.005 ? `，剩余 ${left} 元记预收` : ''}`,
    allocations,
  }, actor);
}

/**
 * 新增一笔销售收款（2.54.0）：直接记一张客户收款单，余额由总账派生。
 * 不再强制把整笔钱核销到这张单：有钱先抵扣本单待收，超出部分自动留作客户余额；
 * 也不会因为超过待收金额而拒绝，避免客户多打款时无法入账。
 */
export function addSalePayment(state, id, input, actor) {
  // v2.93：只拷贝目标销售单 + 收款单集合，按单 recalc（不再整库 clone / 三次 recalcAll）
  const next = cloneForSalePatch(state, id);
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
  }, actor, { incremental: true, skipPurchaseRecalc: true });
  if (!result.ok) return result;
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  const balanceAfter = customerBalance(next, sale.customerId);
  return finalize(
    next, actor, 'sale.payment', 'sale', sale.id, sale.no,
    `销售单 ${sale.no} 收款 ${amount} 元（${input.method || '其他'}），抵扣本单 ${allocated} 元，客户余额 ${balanceAfter} 元`,
    {
      amount, allocated, balanceAfter, saleId: sale.id, saleNo: sale.no,
      receivedAfter: sale.received, totalAmount: sale.totalAmount, receiptNo: result.receipt.no,
    }, { skipRecalc: true },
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
export function allocateReceipt(state, receiptId, allocations, actor, options = {}) {
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('已作废的收款单不能核销');
  const remaining = receiptNetRemaining(receipt);
  const businessDate = isDate(options.date) ? options.date : dateISO();
  let total = 0;
  for (const item of allocations || []) {
    const sale = next.sales.find((s) => s.id === item.saleId);
    if (!sale) return fail('销售单不存在，请刷新后重试');
    if (sale.status === 'cancelled') return fail(`销售单 ${sale.no} 已取消，不能核销`);
    const amount = round2(num(item.amount, 0));
    if (!(amount > 0)) return fail(`销售单 ${sale.no} 的核销金额必须大于 0`);
    const unpaid = round2(Math.max(0, sale.totalAmount - sale.received));
    if (amount > unpaid + 0.005) return fail(`销售单 ${sale.no} 核销 ${amount} 元超过待收 ${unpaid} 元`);
    receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount, date: businessDate, at: nowISO(), by: actorName(actor) });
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
/** 冲正收款单：保留原单并整体作废，冲销全部核销；有退款记录时先处理退款。 */
export function reverseReceipt(state, receiptId, reason, actor) {
  if (!isAdmin(actor)) return fail('只有管理员可以冲正收款单');
  const next = clone(state);
  const receipt = (next.receipts || []).find((r) => r.id === receiptId);
  if (!receipt) return fail('收款单不存在');
  if (receipt.cancelledAt) return fail('该收款单已经冲正/作废');
  if ((receipt.refunds || []).length) return fail('该收款单已有退款记录，请先处理退款再冲正');
  const why = text(reason, 200);
  if (!why) return fail('请填写冲正原因');
  receipt.cancelledAt = nowISO();
  receipt.cancelReason = why;
  receipt.reversedAt = nowISO();
  receipt.reversedBy = actorName(actor);
  receipt.reversalReason = why;
  receipt.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'receipt.reverse', 'receipt', receipt.id, receipt.no,
    `冲正收款单 ${receipt.no}（${receipt.amount} 元）：${why}`,
    { amount: receipt.amount, reason: why });
}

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
      if (!/^[A-Za-z0-9-]{4,40}$/.test(trackingNo)) {
        return fail(`物流单号「${trackingNo}」格式不正确（应为 4-40 位字母数字，可含 -）`);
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
export function allocateCustomerAdvance(state, customerId, allocations, actor, options = {}) {
  const next = clone(state);
  const businessDate = isDate(options.date) ? options.date : dateISO();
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
      p.receipt.allocations.push({ id: newId('ra'), saleId: sale.id, saleNo: sale.no, amount: take, date: businessDate, at: nowISO(), by: actorName(actor) });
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
  const linkedPackages = (next.packages || []).filter((p) => p.purchaseId === po.id || (po.salesId && p.salesOrderId === po.salesId && p.supplierId === po.supplierId));
  if (linkedPackages.length) return fail(`采购单 ${po.no} 已生成 ${linkedPackages.length} 个包裹，请先在物流/包裹中删除包裹，再删除采购单`);
  { const warn = seasonLockError(next, po.date); if (warn) appendAudit(next, actor, 'season.locked-edit', 'purchase', po.id, po.no, `改动已封账季度单据：`); }
  if (!canDeleteDoc(actor, po)) return fail('只能删除自己创建的采购单，或联系管理员');
  const paid = round2(num(po.paid, 0));
  next.purchases = next.purchases.filter((p) => p.id !== id);
  // 该销售单+供应商的最后一张采购单删掉后，采购汇总和它的付款也一起删，避免对账残留
  if (po.salesId) {
    const stillHasPurchase = (next.purchases || []).some((p) => p.salesId === po.salesId && p.supplierId === po.supplierId);
    if (!stillHasPurchase) {
      removePurchaseViews(next, (v) => v.salesOrderId === po.salesId && (!po.supplierId || v.supplierId === po.supplierId));
    }
  }
  revertSaleCostFromPurchase(next, po);
  recalcAll(next);
  return finalize(next, actor, 'purchase.delete', 'purchase', po.id, po.no,
    `删除采购单 ${po.no}（${po.supplierName} · ${po.totalAmount} 元）${paid > 0 ? `，已付款 ${paid} 元与付款记录一并删除` : ''}${po.salesNo ? `，解除与销售单 ${po.salesNo} 的关联` : ''}${po.autoGenerated && po.salesId ? '，已回退销售单成本' : ''}`,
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

/** v2.69（T13）：撤销整单退货 —— 把这单关联的退货单逐张冲回，状态回到发货前，余额同步恢复 */
export function undoSaleReturn(state, saleId, actor) {
  if (actor.role !== 'admin') return fail('只有管理员可以撤销整单退货');
  const sale = (state.sales || []).find((s) => s.id === saleId);
  if (!sale) return fail('销售单不存在');
  if (sale.status !== 'returned') return fail('只有「已退货」的销售单可以撤销');
  const ids = (state.returnOrders || []).filter((r) => r.originalSaleId === saleId).map((r) => r.id);
  if (!ids.length) return fail('找不到这张单的退货单，可能已被删除');
  const result = batchDeleteReturnOrders(state, ids, actor);
  if (!result.ok) return fail(result.error || '撤销失败');
  const next = result.state;
  const target = next.sales.find((s) => s.id === saleId);
  recalcAll(next);
  const balanceAfter = customerBalance(next, target?.customerId || sale.customerId);
  return finalize(next, actor, 'sale.undoReturn', 'sale', target?.id || sale.id, target?.no || sale.no,
    `撤销整单退货 ${sale.no}：冲回退货单 ${ids.length} 张，客户余额 ${balanceAfter} 元`,
    { undone: ids.length, balanceAfter });
}

/** v2.71（T05）：给一张销售单生成 H5 只读分享链接（带有效期，可撤销） */
export function issueH5Token(state, saleId, days, actor) {
  if (!canManageBusiness(actor)) return fail('没有权限生成分享链接');
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === saleId);
  if (!sale) return fail('销售单不存在');
  if (sale.status === 'cancelled') return fail('已取消的订单不能分享');
  const d = Math.min(90, Math.max(1, Math.floor(num(days, 7))));
  next.h5Tokens = (next.h5Tokens || []).filter((t) => t.saleId !== saleId || t.revokedAt);
  const token = `h5${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  const rec = {
    id: newId('h5t'),
    token,
    saleId: sale.id,
    saleNo: sale.no,
    days: d,
    createdAt: nowISO(),
    createdBy: actor.id,
    createdByName: actorName(actor),
    expiresAt: new Date(Date.now() + d * 86400000).toISOString(),
    revokedAt: '',
  };
  next.h5Tokens.push(rec);
  const result = finalize(next, actor, 'sale.h5Token', 'sale', sale.id, sale.no,
    `生成 H5 查单链接 ${sale.no}（${d} 天有效）`, { token, expiresAt: rec.expiresAt });
  if (!result.ok) return result;
  return { ...result, share: { token, expiresAt: rec.expiresAt, days: d, saleNo: sale.no } };
}

/** v2.71（T05）：撤销某张销售单的 H5 分享链接 */
export function revokeH5Token(state, saleId, actor) {
  if (!canManageBusiness(actor)) return fail('没有权限撤销分享链接');
  const next = clone(state);
  const alive = (next.h5Tokens || []).filter((t) => t.saleId === saleId && !t.revokedAt);
  if (!alive.length) return fail('这张单没有有效的分享链接');
  for (const t of alive) t.revokedAt = nowISO();
  const sale = next.sales.find((s) => s.id === saleId);
  const result = finalize(next, actor, 'sale.h5Token.revoke', 'sale', saleId, sale?.no || '',
    `撤销 H5 查单链接 ${sale?.no || ''}（${alive.length} 条）`);
  if (!result.ok) return result;
  return { ...result, revoked: alive.length };
}

/**
 * v2.75（T09）：把一张未发货销售单里的若干商品行拆成新单（同订单组）。
 * 约束：未发货、无包裹、无关联采购单；不能把整张单都拆走。
 */
export function splitSale(state, saleId, options, actor) {
  if (!canManageBusiness(actor)) return fail('没有拆单权限');
  const next = clone(state);
  const sale = (next.sales || []).find((s) => s.id === saleId);
  if (!sale) return fail('销售单不存在');
  if (!['pending', 'processing'].includes(sale.status)) return fail('只有待确认/进行中的销售单可以拆单；已发货的请走退货或发货管理');
  if ((next.packages || []).some((p) => p.salesOrderId === sale.id && p.status !== 'void')) {
    return fail('这张单已经有包裹，不能拆单；请先作废包裹或到发货管理处理');
  }
  const linked = (next.purchases || []).filter((p) => p.salesId === sale.id && p.status !== 'cancelled');
  if (linked.length) return fail(`这张单已关联 ${linked.length} 张采购单（${linked.map((p) => p.no).slice(0, 3).join('、')}），请先删除采购单再拆单`);
  const lineIds = new Set((options?.lineIds || []).map(String));
  if (!lineIds.size) return fail('请选择要拆出去的商品行');
  const moving = (sale.lines || []).filter((l) => lineIds.has(l.id));
  if (!moving.length) return fail('所选商品行不存在');
  if (moving.length === (sale.lines || []).length) return fail('不能把整张单都拆出去；整单请直接改单');

  const date = sale.date || dateISO();
  const groupNo = text(options?.orderGroupNo, 40) || sale.orderGroupNo || generateDocumentNo(next, 'orderGroup', date);
  const newNo = generateDocumentNo(next, 'sale', date);
  const newSale = {
    id: newId('so'),
    no: newNo,
    date,
    orderGroupNo: groupNo,
    customerId: sale.customerId,
    customerName: sale.customerName,
    contact: sale.contact,
    phone: sale.phone,
    address: sale.address,
    supplierId: sale.supplierId,
    businessUserId: sale.businessUserId,
    status: 'pending',
    lines: moving.map((l) => ({ ...l, id: newId('sl') })),
    goodsAmount: 0, freight: 0, freightCost: 0, totalAmount: 0, totalCost: 0, received: 0,
    note: sale.note || '',
    quoteId: '',
    splitFrom: sale.id,
    splitFromNo: sale.no,
    returns: [],
    returnedAmount: 0,
    creditWarning: sale.creditWarning || '',
    advanceWarning: sale.advanceWarning || '',
    creditOverride: null,
    shippingCompany: '',
    trackingNo: '',
    shippedAt: '',
    completedAt: '',
    cancelledAt: '',
    createdBy: actor.id,
    createdByName: actorName(actor),
    updatedBy: actor.id,
    updatedByName: actorName(actor),
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
  sale.lines = (sale.lines || []).filter((l) => !lineIds.has(l.id));
  sale.orderGroupNo = groupNo;
  sale.updatedBy = actor.id;
  sale.updatedByName = actorName(actor);
  sale.updatedAt = nowISO();
  next.sales.push(newSale);
  recalcAll(next);
  recordChange(next, actor, {
    action: 'sale.split', entityType: 'sale', entityId: newSale.id, field: 'orderGroupNo',
    before: null, after: groupNo, reason: `从 ${sale.no} 拆出`,
  });
  const result = finalize(next, actor, 'sale.split', 'sale', sale.id, sale.no,
    `销售单 ${sale.no} 拆出 ${newSale.no}（订单组 ${groupNo}，${moving.length} 行商品），原单剩余 ${sale.lines.length} 行`,
    { newSaleId: newSale.id, newSaleNo: newSale.no, orderGroupNo: groupNo });
  if (!result.ok) return result;
  return { ...result, split: { newSaleId: newSale.id, newSaleNo: newSale.no, orderGroupNo: groupNo } };
}

export function deleteSale(state, id, actor) {
  const next = clone(state);
  const sale = next.sales.find((s) => s.id === id);
  if (!sale) return fail('销售单不存在');
  { const warn = seasonLockError(next, sale.date); if (warn) appendAudit(next, actor, 'season.locked-edit', 'sale', sale.id, sale.no, `改动已封账季度单据：`); }
  if (!canDeleteDoc(actor, sale)) return fail('只能删除自己创建的销售单，或联系管理员');
  const impact = saleDeleteImpact(next, id);
  // 关联采购单（含手动）随销售单一起删除；已付款记录一并删除，供应商应付同步重算
  const linkedPurchases = (next.purchases || []).filter((p) => p.salesId === id);
  const linkedPackages = (next.packages || []).filter((p) => p.salesOrderId === id);
  if (linkedPackages.length) next.packages = (next.packages || []).filter((p) => p.salesOrderId !== id);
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
  // 销售单删了，对应的采购汇总/付款也没有意义，一并删掉（否则供应商对账会残留）
  removePurchaseViews(next, (v) => v.salesOrderId === id);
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
  if (linkedPackages.length) parts.push(`同时删除包裹 ${linkedPackages.map((p) => p.no).join('、')}`);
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
  const linkedCustomer = linkedSale ? next.customers.find((c) => c.id === linkedSale.customerId) : null;
  const requestedStatus = PURCHASE_STATUS[input.status] ? input.status : 'pending';
  const initialPaid = round2(Math.max(0, num(input.paid, 0)));
  // 关联销售单时，未显式传运费则默认带入销售单的实际采购运费（没有则客户运费）
  const defaultFreight = linkedSale
    ? round2(num(linkedSale.freightCost, 0) > 0 ? num(linkedSale.freightCost, 0) : num(linkedSale.freight, 0))
    : 0;
  const purchaseFreight = input.freight === undefined
    ? defaultFreight
    : round2(Math.max(0, num(input.freight, 0)));
  const linkedChild = linkedSale ? (linkedSale.fulfillments || []).find((f) => f.supplierId === supplier.id) : null;
  const purchase = {
    id: newId('po'),
    no,
    date,
    supplierId: supplier.id,
    supplierName: supplier.name,
    fulfillmentId: linkedChild?.id || '',
    fulfillmentNo: linkedChild?.no || '',
    salesId: linkedSale?.id || '',
    salesNo: linkedSale?.no || '',
    customerId: linkedSale?.customerId || '',
    customerName: linkedSale?.customerName || linkedCustomer?.name || '',
    orderGroupNo: linkedSale?.orderGroupNo || '',
    saleTotalAmount: round2(num(linkedSale?.totalAmount, 0)),
    status: requestedStatus,
    lines: normalized.lines,
    goodsAmount: 0,
    freight: purchaseFreight,
    freightAuto: input.freight === undefined && defaultFreight > 0,
    autoGenerated: false,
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
  resetPurchaseAudit(purchase, next);
  if (purchase.paid > purchase.totalAmount) {
    return fail(`预付款 ${purchase.paid} 元超过采购金额 ${purchase.totalAmount} 元`);
  }
  return finalize(next, actor, 'purchase.create', 'purchase', purchase.id, purchase.no, `新建采购单 ${purchase.no} · ${purchase.supplierName} · ${purchase.totalAmount} 元`);
}

export function updatePurchase(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  { const warn = seasonLockError(next, po.date); if (warn) appendAudit(next, actor, 'season.locked-edit', 'purchase', po.id, po.no, `改动已封账季度单据：`); }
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
    // v2.73（T12）：改价留痕——记下每个商品改前/改后的采购价，对账时能回看
    if (!Array.isArray(po.priceHistory)) po.priceHistory = [];
    for (const line of normalized.lines) {
      const before = (po.lines || []).find((l) => l.productId === line.productId);
      if (before && num(before.cost, 0) !== num(line.cost, 0)) {
        po.priceHistory.push({
          at: nowISO(), by: actor.id, byName: actorName(actor),
          productId: line.productId, code: line.code, name: line.name,
          from: round2(num(before.cost, 0)), to: round2(num(line.cost, 0)),
        });
      }
    }
    if (po.priceHistory.length > 100) po.priceHistory = po.priceHistory.slice(-100);
    po.lines = normalized.lines;
  }
  if (input.date && isDate(input.date)) po.date = input.date;
  if (input.expectedDate !== undefined) po.expectedDate = isDate(input.expectedDate) ? input.expectedDate : '';
  if (input.note !== undefined) po.note = text(input.note, 500);
  if (input.freight !== undefined) {
    po.freight = round2(Math.max(0, num(input.freight, 0)));
    // 手工改过采购运费后，不再被销售单的默认值覆盖（阶段 2 的自动回写会遵守这个标记）
    po.freightAuto = false;
  }
  if (input.salesId !== undefined) {
    const linked = input.salesId ? next.sales.find((s) => s.id === input.salesId) : null;
    po.salesId = linked?.id || '';
    po.salesNo = linked?.no || '';
    po.customerId = linked?.customerId || '';
    po.customerName = linked?.customerName || '';
    po.orderGroupNo = linked?.orderGroupNo || '';
    po.saleTotalAmount = round2(num(linked?.totalAmount, 0));
  }
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  // 自动采购单改动实际单价/运费后，回写关联销售单的成本
  writeBackAutoPurchaseToSale(next, po, input.freight !== undefined);
  recalcAll(next);
  resetPurchaseAudit(po, next);
  const linkedSale = next.sales.find((s) => s.id === po.salesId);
  if (linkedSale) resetSaleAudit(linkedSale);
  if (po.paid > po.totalAmount + 0.005) {
    return fail(`采购金额改为 ${po.totalAmount} 元，但已付款 ${po.paid} 元，请先调整付款流水`);
  }
  const writeBackNote = po.autoGenerated && po.salesId ? '（已回写销售单成本）' : '';
  return finalize(next, actor, 'purchase.update', 'purchase', po.id, po.no, `修改采购单 ${po.no}${writeBackNote}`);
}

/**
 * 单独修改采购运费：采购运费由我方承担，计入采购总成本；不受到货状态限制。
 * 若已付款超过新金额则拒绝。
 */
export function updatePurchaseFreight(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  { const warn = seasonLockError(next, po.date); if (warn) appendAudit(next, actor, 'season.locked-edit', 'purchase', po.id, po.no, `改动已封账季度单据：`); }
  if (po.status === 'cancelled') return fail('已取消的采购单不能修改运费');
  const freight = round2(Math.max(0, num(input.freight, po.freight)));
  const oldFreight = po.freight;
  if (!Array.isArray(po.priceHistory)) po.priceHistory = [];
  if (oldFreight !== freight) {
    po.priceHistory.push({
      at: nowISO(), by: actor.id, byName: actorName(actor),
      productId: '', code: '', name: '运费', kind: 'freight', from: oldFreight, to: freight,
    });
  }
  po.freight = freight;
  po.freightAuto = false;
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  writeBackAutoPurchaseToSale(next, po, true);
  recalcAll(next);
  if (po.paid > po.totalAmount + 0.005) {
    return fail(`改后采购金额为 ${po.totalAmount} 元，但已付款 ${po.paid} 元，请先处理付款再改运费`);
  }
  const writeBackNote = po.autoGenerated && po.salesId ? '（已回写销售单成本）' : '';
  return finalize(
    next, actor, 'purchase.freight', 'purchase', po.id, po.no,
    `修改采购单 ${po.no} 运费：${oldFreight} → ${freight} 元${writeBackNote}`,
    { oldFreight, freight, totalAmount: po.totalAmount },
  );
}

/** 采购退货：把货退回供应商，冲减采购金额/成本；已付款超过净额的部分形成供应商预付款。 */
function pendingPurchaseReturnQty(po, productId) {
  return (po.returns || []).filter((r) => r.status === 'pending')
    .flatMap((r) => r.items || [])
    .filter((i) => i.productId === productId || i.lineId === productId)
    .reduce((sum, i) => sum + num(i.qty, 0), 0);
}

function pendingPurchaseReturnFreight(po) {
  return round2((po.returns || []).filter((r) => r.status === 'pending')
    .reduce((sum, r) => sum + num(r.freight, 0), 0));
}

/** 提交采购退货申请：先待审批，不立即冲减采购金额/成本。 */
export function returnPurchase(state, id, input, actor) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (po.status === 'cancelled') return fail('已取消的采购单不能退货');
  if (po.status !== 'received') return fail('只有已到货的采购单可以退货，请先确认到货');
  const items = (input.items || []).filter((item) => num(item.qty, 0) > 0);
  if (!items.length) return fail('请选择要退的商品数量');
  if (!Array.isArray(po.returns)) po.returns = [];
  const detail = [];
  const requested = new Map();
  let goodsAmount = 0;
  for (const item of items) {
    const line = po.lines.find((l) => l.productId === item.productId || l.code === item.code);
    if (!line) return fail('采购商品明细不存在');
    const already = num(line.returnedQty, 0) + pendingPurchaseReturnQty(po, line.productId) + (requested.get(line.productId) || 0);
    const qty = Math.floor(num(item.qty, 0));
    if (qty > line.qty - already) return fail(`${line.name} 最多还能退 ${line.qty - already} 件（含待审批）`);
    requested.set(line.productId, (requested.get(line.productId) || 0) + qty);
    const amount = round2(qty * line.cost);
    goodsAmount = round2(goodsAmount + amount);
    detail.push({ lineId: line.id || line.productId, productId: line.productId, code: line.code, name: line.name, qty, cost: line.cost, amount });
  }
  const freight = round2(Math.max(0, num(input.freight, 0)));
  const availableFreight = Math.max(0, num(po.freight, 0) - num(po.returnedFreight, 0) - pendingPurchaseReturnFreight(po));
  if (freight > availableFreight + 0.005) return fail('退运费不能超过采购单剩余可退运费');
  const date = isDate(input.date) ? input.date : dateISO();
  const record = {
    id: newId('prt'),
    no: generateDocumentNo(next, 'purchaseReturn', date),
    date,
    items: detail,
    goodsAmount,
    freight,
    amount: round2(goodsAmount + freight),
    reason: text(input.reason, 200),
    status: 'pending',
    by: actorName(actor),
    byId: actor.id,
    at: nowISO(),
    updatedAt: nowISO(),
  };
  po.returns.push(record);
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  return finalize(next, actor, 'purchase.return.submit', 'purchase', po.id, po.no,
    `提交采购退货 ${record.no}：${po.no} 退 ${record.items.reduce((s, i) => s + i.qty, 0)} 件，待审批`,
    { returnNo: record.no, amount: record.amount, status: 'pending' });
}

export function markPurchaseReturnResultRead(state, purchaseId, returnId, user) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === purchaseId);
  const record = (po?.returns || []).find((r) => r.id === returnId);
  if (!po || !record) return fail('采购退货单不存在');
  if (!Array.isArray(record.resultReadBy)) record.resultReadBy = [];
  if (!record.resultReadBy.includes(user.id)) {
    record.resultReadBy.push(user.id);
    record.updatedAt = nowISO();
    po.updatedAt = nowISO();
    next.revision = Number(next.revision || 0) + 1;
    next.updatedAt = nowISO();
  }
  return { ok: true, state: next };
}

export function approvePurchaseReturn(state, purchaseId, returnId, actor, note = '') {
  if (!isAdmin(actor)) return fail('只有管理员可以审批采购退货');
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === purchaseId);
  if (!po) return fail('采购单不存在');
  const record = (po.returns || []).find((r) => r.id === returnId);
  if (!record) return fail('采购退货单不存在');
  if (record.status !== 'pending') return fail('这张采购退货单不是待审批状态');
  for (const item of record.items || []) {
    const line = po.lines.find((l) => l.productId === item.productId);
    if (!line) return fail('采购商品已不存在');
    if (num(line.returnedQty, 0) + num(item.qty, 0) > num(line.qty, 0) + 0.005) {
      return fail(`${line.name} 可退数量不足，不能审批`);
    }
  }
  for (const item of record.items || []) {
    const line = po.lines.find((l) => l.productId === item.productId);
    line.returnedQty = round2(num(line.returnedQty, 0) + item.qty);
  }
  po.returnedFreight = round2(num(po.returnedFreight, 0) + num(record.freight, 0));
  record.status = 'approved';
  record.approvedAt = nowISO();
  record.approvedBy = actorName(actor);
  record.approvedById = actor.id;
  record.approvalNote = text(note, 200);
  record.updatedAt = nowISO();
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  const productById = new Map((next.products || []).map((p) => [p.id, p]));
  recalcPurchaseCore(po, productById);
  recalcAll(next);
  return finalize(next, actor, 'purchase.return.approve', 'purchase', po.id, po.no,
    `审批通过采购退货 ${record.no}：${po.no} 退 ${po.returnedQty} 件，金额 ${record.amount} 元`,
    { returnNo: record.no, amount: record.amount, returnedQty: po.returnedQty });
}

export function rejectPurchaseReturn(state, purchaseId, returnId, actor, reason = '') {
  if (!isAdmin(actor)) return fail('只有管理员可以驳回采购退货');
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === purchaseId);
  if (!po) return fail('采购单不存在');
  const record = (po.returns || []).find((r) => r.id === returnId);
  if (!record) return fail('采购退货单不存在');
  if (record.status !== 'pending') return fail('这张采购退货单不是待审批状态');
  record.status = 'rejected';
  record.rejectedAt = nowISO();
  record.rejectedBy = actorName(actor);
  record.rejectedById = actor.id;
  record.rejectReason = text(reason, 200);
  record.updatedAt = nowISO();
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  return finalize(next, actor, 'purchase.return.reject', 'purchase', po.id, po.no,
    `驳回采购退货 ${record.no}：${po.no}${reason ? `，原因：${text(reason, 200)}` : ''}`,
    { returnNo: record.no, status: 'rejected' });
}

export function changePurchaseStatus(state, id, status, actor, extra = {}, options = {}) {
  const next = clone(state);
  const po = next.purchases.find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  if (!PURCHASE_STATUS[status]) return fail('采购状态不正确');
  const current = PURCHASE_STATUS[po.status];
  if (!current) return fail('采购单状态异常');
  if (po.status === 'cancelled' && status !== 'cancelled') return fail('已取消的采购单不能改状态');
  if (!current.next.includes(status) && !options.skipFlow) return fail(`不能从「${current.label}」变为「${PURCHASE_STATUS[status]?.label || status}」`);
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
  if (status === 'cancelled') revertSaleCostFromPurchase(next, po);
  po.updatedBy = actor.id;
  po.updatedByName = actorName(actor);
  po.updatedAt = nowISO();
  recalcAll(next);
  return finalize(next, actor, 'purchase.status', 'purchase', po.id, po.no, `采购单 ${po.no}：${oldLabel} → ${PURCHASE_STATUS[status].label}`, { from: oldLabel, to: PURCHASE_STATUS[status].label });
}

/** 批量转换采购状态：允许跨状态（skipFlow），任一失败整批不生效 */
export function batchChangePurchaseStatus(state, ids, status, actor, extra = {}) {
  if (!Array.isArray(ids) || !ids.length) return fail('请选择采购单');
  if (!PURCHASE_STATUS[status]) return fail('采购状态不正确');
  let next = state;
  const changed = [];
  for (const id of ids) {
    const po = next.purchases.find((p) => p.id === id);
    if (!po) return fail('采购单不存在，请刷新后重试');
    if (po.status === status) continue;
    if (po.status === 'cancelled') return fail(`采购单 ${po.no} 已取消，不能改状态`);
    const result = changePurchaseStatus(next, id, status, actor, extra, { skipFlow: true });
    if (!result.ok) return fail(`采购单 ${po.no}：${result.error}`);
    next = result.state;
    changed.push(id);
  }
  return { ok: true, state: next, changed };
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
  // 方案 C：销售净额 − 实际成本。有关联采购单用采购总额（商品实际成本 + 实际运费）；无采购时用销售单快照成本 + 实付运费。
  const actualCostTotal = round2(sales.reduce((acc, s) => acc + num(s.actualCost, 0), 0) - returnCost);
  const salesCost = actualCostTotal;
  // 商品毛利按实际商品成本计算；与“实际成本 − 实际运费”勾稽，手工采购实际价不同也能对上
  const grossProfit = round2(sales.reduce((acc, s) => acc + (num(s.goodsAmount, 0) - num(s.actualGoodsCost, num(s.totalCost, 0) - num(s.freightCost, 0))), 0)
    - (returnGoodsAll - returnCost));
  const purchaseAmount = sum(purchases, 'totalAmount');
  const purchaseFreight = sum(purchases, 'freight');
  const freightRevenue = round2(sum(sales, 'freight') - returnFreight);
  // 实际运费按销售单口径（有采购用采购运费，没有采购用销售单实付），与毛利勾稽
  const freightCost = round2(sales.reduce((acc, s) => acc + num(s.actualFreightCost, 0), 0));
  const unlinkedPurchases = purchases.filter((p) => !p.salesId);
  const unlinkedPurchaseAmount = round2(unlinkedPurchases.reduce((acc, p) => acc + num(p.totalAmount, 0), 0));
  const unlinkedPurchaseFreight = round2(unlinkedPurchases.reduce((acc, p) => acc + num(p.freight, 0), 0));
  const freightNet = round2(freightRevenue - freightCost);
  const profit = round2(salesAmount - actualCostTotal);
  const receivable = round2(sales.reduce((acc, s) => acc + Math.max(0, num(s.netAmount, s.totalAmount) - s.received), 0));
  const payable = round2(purchases.reduce((acc, p) => acc + Math.max(0, p.totalAmount - p.paid), 0));
  const statusCounts = {};
  for (const key of Object.keys(SALE_STATUS)) statusCounts[key] = 0;
  for (const sale of state.sales || []) statusCounts[sale.status] = (statusCounts[sale.status] || 0) + 1;

  const dailyMap = new Map();
  for (const sale of sales) {
    const row = dailyMap.get(sale.date) || { date: sale.date, sales: 0, purchase: 0, profit: 0, orders: 0 };
    row.sales = round2(row.sales + num(sale.totalAmount));
    row.profit = round2(row.profit + num(sale.totalAmount) - num(sale.actualCost));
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
    // 退货按退货总金额（含退货运费）冲减，并加回退回商品的成本
    row.profit = round2(row.profit + num(r.amount, 0) + cost);
    dailyMap.set(r.date, row);
  }
  for (const po of purchases) {
    const row = dailyMap.get(po.date) || { date: po.date, sales: 0, purchase: 0, profit: 0, orders: 0 };
    row.purchase = round2(row.purchase + po.totalAmount);
    // 采购成本已随关联销售单计入销售行毛利，这里不再重复扣；无关联采购单不参与单张毛利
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
    actualCost: actualCostTotal,
    grossProfit,
    freightRevenue,
    freightCost,
    freightNet,
    purchaseFreight,
    unlinkedPurchaseCount: unlinkedPurchases.length,
    unlinkedPurchaseAmount,
    unlinkedPurchaseFreight,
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
  const readyToShip = (state.sales || []).filter((s) => ['processing', 'partial'].includes(s.status));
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
export function publicState(state, viewer = null) {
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
  // 只读 + 收款：成本、利润、锁价成本、完整手机号不下发
  if (viewer && roleOf(viewer) === 'readonly') {
    const maskPhone = (v) => {
      const s = String(v || '');
      return /^\d{7,}$/.test(s) ? `${s.slice(0, 3)}****${s.slice(-4)}` : s;
    };
    for (const p of copy.products || []) { delete p.costPrice; delete p.supplyPrice; }
    for (const c of copy.customers || []) {
      c.phone = maskPhone(c.phone);
      for (const a of c.addresses || []) a.phone = maskPhone(a.phone);
    }
    for (const s of copy.suppliers || []) s.phone = maskPhone(s.phone);
    for (const p of copy.packages || []) p.phone = maskPhone(p.phone);
    for (const sale of copy.sales || []) {
      delete sale.lockedCost;
      delete sale.estimatedProfit;
      delete sale.profit;
      delete sale.actualCost;
      delete sale.actualGoodsCost;
      delete sale.actualFreightCost;
      delete sale.totalCost;
      delete sale.netCost;
      delete sale.netProfit;
      delete sale.goodsProfit;
      for (const line of sale.lines || []) { delete line.unitCost; delete line.cost; }
    }
    for (const po of copy.purchases || []) {
      delete po.paid;
      delete po.totalAmount;
      delete po.goodsAmount;
      for (const line of po.lines || []) delete line.cost;
    }
    for (const q of copy.quotes || []) for (const i of q.items || []) delete i.costPrice;
    copy.priceLocks = [];
    for (const v of copy.purchaseViews || []) delete v.totalCost;
    copy.purchasePayments = [];
    copy.changeEvents = [];
    copy.h5Queries = [];
  }
  return copy;
}

























/**
 * 采购状态回退（纠错用，不是业务动作）：
 *   已到货 → 供应商已发（点错了到货）
 *   供应商已发 → 待下单（还没真通知供应商）
 *   已取消 → 待下单（取消错了）
 * 只允许往回归一步，且必须留下 reopenLog；已到货想退回货物请走采购退货，不要用回退。
 */
const PURCHASE_REOPEN_TO = { received: 'ordered', ordered: 'pending', cancelled: 'pending' };

export function reopenPurchase(state, id, actor, reason = '') {
  const next = clone(state);
  const po = (next.purchases || []).find((p) => p.id === id);
  if (!po) return fail('采购单不存在');
  const target = PURCHASE_REOPEN_TO[po.status];
  if (!target) return fail(`「${PURCHASE_STATUS[po.status]?.label || po.status}」不能回退`);
  const from = po.status;
  po.status = target;
  po.updatedAt = nowISO();
  if (from === 'received') po.receivedAt = '';
  if (target === 'pending') po.receivedAt = '';
  if (from === 'cancelled') { po.cancelledAt = ''; po.cancelReason = ''; }
  po.reopenLog = [...(po.reopenLog || []), {
    at: nowISO(),
    by: actor?.name || actor?.id || '',
    from,
    to: target,
    reason: text(reason, 200),
  }];
  return { ok: true, state: next, po: { id: po.id, no: po.no, from, to: target } };
}
