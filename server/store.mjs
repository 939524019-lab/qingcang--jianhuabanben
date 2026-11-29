/**
 * SQLite 存储层（v2.78 / 存储改造第 1 步）
 *
 * 目标：把「每次保存整库重写成 JSON 文件」换成「只写本次变化的记录」。
 * - 状态对象结构完全不变（domain 层不用改）
 * - docs 表：所有带 id 的集合（sales/customers/audit/…）逐条存，按 kind + id 定位
 * - blobs 表：非集合的标量（version/revision/settings/…）整块存
 * - 写入用 diff：只有序列化结果变化的记录才 upsert，被删掉的记录 DELETE
 *
 * 依赖 Node 内置 node:sqlite（Node 22.5+，Docker 镜像已升到 node:24-alpine）。
 */
import { DatabaseSync } from 'node:sqlite';

/** 所有「数组 + 每条有 id」的集合 */
export const ID_COLLECTIONS = [
  'users', 'suppliers', 'customers', 'products',
  'sales', 'purchases', 'receipts', 'receiptAllocations', 'packages', 'returnOrders',
  'quotes', 'priceLocks', 'purchaseViews', 'purchasePayments',
  'closeRemaining', 'adjustments', 'h5Tokens', 'refundPayouts',
  'audit', 'changeEvents', 'h5Queries',
];

/** 剩下的标量字段整块存进 blobs.root */
const ROOT_KEYS = [
  'version', 'revision', 'createdAt', 'updatedAt', 'settings',
  'ledgerMigrated', 'ledgerMigratedAt', 'sequences',
];

export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS docs (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      data TEXT NOT NULL,
      fp TEXT,
      PRIMARY KEY (kind, id)
    ) WITHOUT ROWID
  `);
  // v2.91：补 fp 列（旧库升级后第一次写入会把已有行重写一遍，之后只写变化的行）
  try {
    const cols = db.prepare('PRAGMA table_info(docs)').all().map((c) => c.name);
    if (!cols.includes('fp')) db.exec('ALTER TABLE docs ADD COLUMN fp TEXT');
  } catch { /* 忽略 */ }
  db.exec('CREATE INDEX IF NOT EXISTS idx_docs_kind_seq ON docs(kind, seq)');
  db.exec('CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.exec(`CREATE TABLE IF NOT EXISTS sales_idx (
    id TEXT PRIMARY KEY, no TEXT, date TEXT, customer_id TEXT, customer_name TEXT,
    contact TEXT, phone TEXT, address TEXT, status TEXT, pay_state TEXT, overdue INTEGER,
    total_amount REAL, net_amount REAL, received REAL, freight REAL, order_group_no TEXT,
    audit_status TEXT,
    created_by_name TEXT, shipping_company TEXT, tracking_no TEXT, lines_text TEXT
  )`);
  // v2.98.1：退货后的待收要按净额算，旧库补 net_amount 列（空值会在启动时触发索引重建）
  try {
    const cols = db.prepare('PRAGMA table_info(sales_idx)').all().map((c) => c.name);
    if (!cols.includes('net_amount')) db.exec('ALTER TABLE sales_idx ADD COLUMN net_amount REAL');
    if (!cols.includes('audit_status')) db.exec('ALTER TABLE sales_idx ADD COLUMN audit_status TEXT');
  } catch { /* 忽略 */ }
  db.exec('CREATE INDEX IF NOT EXISTS idx_sales_idx_date ON sales_idx(date DESC, no DESC)');
  db.exec(`CREATE TABLE IF NOT EXISTS purchases_idx (
    id TEXT PRIMARY KEY, no TEXT, date TEXT, supplier_id TEXT, supplier_name TEXT, sales_no TEXT,
    customer_id TEXT, customer_name TEXT, status TEXT, pay_state TEXT, total_amount REAL, paid REAL,
    freight REAL, created_by_name TEXT, tracking_no TEXT, lines_text TEXT, audit_status TEXT
  )`);
  try {
    const cols = db.prepare('PRAGMA table_info(purchases_idx)').all().map((c) => c.name);
    if (!cols.includes('audit_status')) db.exec('ALTER TABLE purchases_idx ADD COLUMN audit_status TEXT');
  } catch { /* 忽略 */ }
  db.exec('CREATE INDEX IF NOT EXISTS idx_purchases_idx_date ON purchases_idx(date DESC, no DESC)');
  db.exec(`CREATE TABLE IF NOT EXISTS doc_changes (
    rev INTEGER NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_doc_changes_rev ON doc_changes(rev)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sales_idx_status ON sales_idx(status)');
  return db;
}

export function storeIsEmpty(db) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM docs').get();
  return !row || row.n === 0;
}

export function storeCounts(db) {
  const rows = db.prepare('SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind').all();
  const counts = {};
  for (const r of rows) counts[r.kind] = r.n;
  return counts;
}

/** 从 SQLite 还原成完整的 state 对象（结构同 db.json） */
export function loadFromStore(db, emptyState, meta = null) {
  const state = { ...emptyState };
  for (const kind of ID_COLLECTIONS) state[kind] = [];
  const rootRow = db.prepare('SELECT value FROM blobs WHERE key = ?').get('root');
  if (rootRow) {
    const root = JSON.parse(rootRow.value);
    for (const key of ROOT_KEYS) {
      if (root[key] !== undefined) state[key] = root[key];
    }
  }
  if (meta) { meta.marks = new Map(); meta.maxSeq = 0; }
  const rows = db.prepare('SELECT kind, id, seq, data, fp FROM docs ORDER BY kind, seq').all();
  for (const row of rows) {
    if (Array.isArray(state[row.kind])) state[row.kind].push(JSON.parse(row.data));
    if (meta) {
      if (!meta.marks.has(row.kind)) meta.marks.set(row.kind, new Map());
      meta.marks.get(row.kind).set(row.id, row.fp || '');
      if (row.seq > meta.maxSeq) meta.maxSeq = row.seq;
    }
  }
  return state;
}

/**
 * 创建一个写入器：内部缓存「上次写入的序列化结果」，用于 diff。
 * write(state) 是同步的，包在一个事务里；返回 { changed, deleted }。
 */
/**
 * v2.86：快速指纹——只读几个可能被 recalc 改动的标量字段，代替整条 JSON 序列化。
 * 每 25 次写入做一次全量精确比对（自愈），兼顾速度和正确性。
 */
const FINGERPRINTS = {
  sales: (s) => `${s.updatedAt || ''}|${s.status || ''}|${s.totalAmount || 0}|${s.received || 0}|${s.netAmount || 0}|${s.returnedAmount || 0}|${s.totalQty || 0}|${s.totalCost || 0}|${s.goodsProfit || 0}|${(s.fulfillments || []).length}|${(s.fulfillments || []).reduce((sum, f) => sum + Number(f.actualFreight || 0), 0)}`,
  purchases: (p) => `${p.updatedAt || ''}|${p.status || ''}|${p.totalAmount || 0}|${p.paid || 0}|${p.freight || 0}`,
  receipts: (r) => `${r.updatedAt || ''}|${r.cancelledAt || ''}|${(r.refunds || []).length}|${(r.allocations || []).map((a) => a.amount).join(',')}`,
  customers: (c) => `${c.updatedAt || ''}|${c.balance || 0}|${c.totalSpent || 0}|${c.debt || 0}`,
  products: (p) => `${p.updatedAt || ''}|${p.costPrice || 0}|${p.salePrice || 0}|${p.stock || 0}`,
  packages: (p) => `${p.updatedAt || ''}|${p.status || ''}|${p.expressNo || ''}`,
  returnOrders: (r) => `${r.updatedAt || ''}|${r.amount || 0}`,
  suppliers: (s) => `${s.updatedAt || ''}|${s.name || ''}`,
  users: (u) => `${u.updatedAt || ''}|${u.role || ''}|${u.active || ''}`,
};
/** 供 seed/迁移脚本复用：算一条记录的写入指纹 */
export function fingerprintOf(kind, record) {
  const fn = FINGERPRINTS[kind];
  return fn ? fn(record) : JSON.stringify(record);
}
const FULL_DIFF_EVERY = 25;

export function createWriter(db, meta = null) {
  const upsert = db.prepare(`
    INSERT INTO docs (kind, id, seq, data, fp) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(kind, id) DO UPDATE SET seq = excluded.seq, data = excluded.data, fp = excluded.fp
  `);
  const remove = db.prepare('DELETE FROM docs WHERE kind = ? AND id = ?');
  const saveRoot = db.prepare(`
    INSERT INTO blobs (key, value) VALUES ('root', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  /** kind -> Map(id -> 指纹) */
  const cache = new Map();
  let seqBase = 0;
  let writeCount = 0;

  function hydrate() {
    // v2.91：只读指纹，不把 300MB 的 data 全读进内存；旧库 fp 为 NULL 时首写会重写一次
    const rows = db.prepare('SELECT kind, id, seq, fp FROM docs').all();
    for (const row of rows) {
      if (!cache.has(row.kind)) cache.set(row.kind, new Map());
      cache.get(row.kind).set(row.id, row.fp || '');
      if (row.seq > seqBase) seqBase = row.seq;
    }
    seqBase += 1;
  }
  if (meta && meta.marks) {
    // v2.92：启动时 loadFromStore 已经读过 docs（含 fp），直接复用，省掉第二次全表扫描
    for (const [kind, map] of meta.marks) cache.set(kind, map);
    seqBase = (Number(meta.maxSeq) || 0) + 1;
  } else {
    hydrate();
  }

  return {
    /** 把整个 state 的差异写进库 */
    write(state) {
      let changed = 0;
      let deleted = 0;
      const changedIds = new Map();
      const deletedIds = new Map();
      writeCount += 1;
      const exact = writeCount % FULL_DIFF_EVERY === 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const kind of ID_COLLECTIONS) {
          const list = Array.isArray(state[kind]) ? state[kind] : [];
          let kindCache = cache.get(kind);
          if (!kindCache) {
            kindCache = new Map();
            cache.set(kind, kindCache);
          }
          const fingerprint = FINGERPRINTS[kind];
          const seen = new Set();
          for (let i = 0; i < list.length; i += 1) {
            const record = list[i];
            if (!record || !record.id) continue;
            seen.add(record.id);
            // 快速路径：只算指纹（读几个标量），没变就完全跳过序列化
            const mark = fingerprint ? fingerprint(record) : JSON.stringify(record);
            if (!exact && kindCache.get(record.id) === mark) continue;
            upsert.run(kind, record.id, seqBase + i, fingerprint ? JSON.stringify(record) : mark, mark);
            kindCache.set(record.id, mark);
            changed += 1;
            if (!changedIds.has(kind)) changedIds.set(kind, []);
            changedIds.get(kind).push(record.id);
          }
          // 删除库里多余的行（被删的记录，或日志数组被裁掉的老记录）
          if (kindCache.size !== seen.size) {
            for (const id of [...kindCache.keys()]) {
              if (seen.has(id)) continue;
              remove.run(kind, id);
              kindCache.delete(id);
              deleted += 1;
              if (!deletedIds.has(kind)) deletedIds.set(kind, []);
              deletedIds.get(kind).push(id);
            }
          }
        }
        seqBase += 1000;
        const root = {};
        for (const key of ROOT_KEYS) if (state[key] !== undefined) root[key] = state[key];
        saveRoot.run(JSON.stringify(root));
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
        throw error;
      }
      return { changed, deleted, changedIds, deletedIds };
    },
  };
}

/** 整库快照（备份用）：VACUUM INTO 一个独立文件 */
export function snapshotTo(db, targetFile) {
  const escaped = targetFile.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  return targetFile;
}
/* ---------------- 销售单索引（服务端分页/筛选用，v2.80） ---------------- */

function addDays(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}

function payStateOf(sale) {
  const total = Number(sale.totalAmount) || 0;
  const returned = Number(sale.returnedAmount) || 0;
  const net = Math.max(0, total - returned);
  const received = Number(sale.received) || 0;
  if (received >= net - 0.005) return 'paid';
  if (received > 0.005) return 'partial';
  return 'unpaid';
}

function writeSalesIndexRow(stmt, sale, customers, today) {
  const customer = customers.get(sale.customerId);
  const creditDays = Number(customer?.creditDays) || 0;
  const total = Number(sale.totalAmount) || 0;
  const returned = Number(sale.returnedAmount) || 0;
  const net = Math.max(0, total - returned);
  const unpaid = Math.max(0, net - (Number(sale.received) || 0));
  const overdue = unpaid > 0.005 && creditDays > 0 && sale.date && addDays(sale.date, creditDays) < today ? 1 : 0;
  const linesText = (sale.lines || []).map((l) => `${l.code || ''} ${l.name || ''} ${l.spec || ''}`).join(' ');
  stmt.run(
    sale.id, sale.no || '', sale.date || '', sale.customerId || '', sale.customerName || '',
    sale.contact || '', sale.phone || '', sale.address || '', sale.status || '',
    sale.auditStatus || 'approved',
    payStateOf(sale), overdue,
    total, net, Number(sale.received) || 0, Number(sale.freight) || 0,
    sale.orderGroupNo || '', sale.createdByName || '', sale.shippingCompany || '',
    sale.trackingNo || '', linesText,
  );
}

/** 只重建传入 id 的索引行（写入时调用，避免每次全表重建） */
export function indexSales(db, state, ids) {
  if (!ids || !ids.length) return;
  const sales = new Map((state.sales || []).map((s) => [s.id, s]));
  const customers = new Map((state.customers || []).map((c) => [c.id, c]));
  const today = new Date().toISOString().slice(0, 10);
  const stmt = db.prepare(`
    INSERT INTO sales_idx (id, no, date, customer_id, customer_name, contact, phone, address,
      status, audit_status, pay_state, overdue, total_amount, net_amount, received, freight, order_group_no,
      created_by_name, shipping_company, tracking_no, lines_text)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      no=excluded.no, date=excluded.date, customer_id=excluded.customer_id, customer_name=excluded.customer_name,
      contact=excluded.contact, phone=excluded.phone, address=excluded.address, status=excluded.status, audit_status=excluded.audit_status,
      pay_state=excluded.pay_state, overdue=excluded.overdue, total_amount=excluded.total_amount,
      received=excluded.received, freight=excluded.freight, order_group_no=excluded.order_group_no,
      created_by_name=excluded.created_by_name, shipping_company=excluded.shipping_company,
      tracking_no=excluded.tracking_no, lines_text=excluded.lines_text
  `);
  const del = db.prepare('DELETE FROM sales_idx WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of ids) {
      const sale = sales.get(id);
      if (!sale) { del.run(id); continue; }
      writeSalesIndexRow(stmt, sale, customers, today);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
    throw error;
  }
}

/** 全量重建索引（迁移或修复时用）：单事务 + 只建一次客户 Map */
export function rebuildSalesIndex(db, state) {
  const sales = state.sales || [];
  const customers = new Map((state.customers || []).map((c) => [c.id, c]));
  const today = new Date().toISOString().slice(0, 10);
  const stmt = db.prepare(`
    INSERT INTO sales_idx (id, no, date, customer_id, customer_name, contact, phone, address,
      status, audit_status, pay_state, overdue, total_amount, net_amount, received, freight, order_group_no,
      created_by_name, shipping_company, tracking_no, lines_text)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      no=excluded.no, date=excluded.date, customer_id=excluded.customer_id, customer_name=excluded.customer_name,
      contact=excluded.contact, phone=excluded.phone, address=excluded.address, status=excluded.status, audit_status=excluded.audit_status,
      pay_state=excluded.pay_state, overdue=excluded.overdue, total_amount=excluded.total_amount,
      received=excluded.received, freight=excluded.freight, order_group_no=excluded.order_group_no,
      created_by_name=excluded.created_by_name, shipping_company=excluded.shipping_company,
      tracking_no=excluded.tracking_no, lines_text=excluded.lines_text
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM sales_idx');
    for (const sale of sales) writeSalesIndexRow(stmt, sale, customers, today);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
    throw error;
  }
}

/** 服务端分页查询：返回 total / sums / 当页 id 列表 */
export function querySalesPage(db, params = {}) {
  const size = Math.min(200, Math.max(1, Number(params.size) || 50));
  const where = [];
  const args = [];
  const q = String(params.q || '').trim();
  if (q) {
    // 关键词之间是「或」：一次粘多个单号/客户名，命中任意一个就出来
    // （与前端 filters.js 的 matchKeyword、导出用的 filterSalesForExport 保持一致）
    const tokens = q.split(/[\s,，;；、|]+/).filter(Boolean).slice(0, 30);
    if (tokens.length) {
      const groups = [];
      for (const token of tokens) {
        groups.push('(lower(no) LIKE ? OR lower(customer_name) LIKE ? OR lower(contact) LIKE ? OR lower(phone) LIKE ? OR lower(address) LIKE ? OR lower(tracking_no) LIKE ? OR lower(lines_text) LIKE ?)');
        const like = `%${token.toLowerCase()}%`;
        args.push(like, like, like, like, like, like, like);
      }
      where.push(`(${groups.join(' OR ')})`);
    }
  }
  if (params.status && params.status !== 'all') {
    if (params.status === 'shipped') { where.push("status IN ('shipped', 'partial')"); }
    else { where.push('status = ?'); args.push(params.status); }
  }
  if (params.from) { where.push('date >= ?'); args.push(params.from); }
  if (params.to) { where.push('date <= ?'); args.push(params.to); }
  if (params.min !== undefined && params.min !== null && params.min !== '') { where.push('total_amount >= ?'); args.push(Number(params.min)); }
  if (params.max !== undefined && params.max !== null && params.max !== '') { where.push('total_amount <= ?'); args.push(Number(params.max)); }
  if (params.by && params.by !== 'all') { where.push('created_by_name = ?'); args.push(params.by); }
  if (params.customer && params.customer !== 'all') { where.push('customer_id = ?'); args.push(params.customer); }
  if (params.salesNo) { where.push('no LIKE ?'); args.push(`%${params.salesNo}%`); }
  if (params.pay && params.pay !== 'all') {
    if (params.pay === 'overdue') where.push('overdue = 1');
    else { where.push('pay_state = ?'); args.push(params.pay); }
  }
  if (params.audit && params.audit !== 'all') { where.push('audit_status = ?'); args.push(params.audit); }
  if (params.ids) {
    const list = String(params.ids).split(',').map((x) => x.trim()).filter(Boolean);
    if (list.length) {
      where.push(`id IN (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
  }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const agg = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(total_amount), 0) AS amount,
      COALESCE(SUM(CASE WHEN net_amount > received THEN net_amount - received ELSE 0 END), 0) AS unpaid
    FROM sales_idx${whereSql}`).get(...args);
  const total = Number(agg?.total || 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Number(params.page) || 1), pages);
  const idRows = db.prepare(`SELECT id FROM sales_idx${whereSql} ORDER BY date DESC, no DESC LIMIT ? OFFSET ?`)
    .all(...args, size, (page - 1) * size);
  return {
    total, pages, page, size,
    sums: { amount: Math.round(Number(agg?.amount || 0) * 100) / 100, unpaid: Math.round(Number(agg?.unpaid || 0) * 100) / 100 },
    ids: idRows.map((r) => r.id),
  };
}

/** 按 id 批量取完整销售单（保持传入顺序） */
export function getSalesByIds(db, ids) {
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT id, data FROM docs WHERE kind = 'sales' AND id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const map = new Map(rows.map((r) => [r.id, JSON.parse(r.data)]));
  return ids.map((id) => map.get(id)).filter(Boolean);
}
/* ---------------- 采购单索引（v2.81） ---------------- */

function payStateOfPurchase(po) {
  const total = Number(po.totalAmount) || 0;
  const paid = Number(po.paid) || 0;
  if (paid >= total - 0.005) return 'paid';
  if (paid > 0.005) return 'partial';
  return 'unpaid';
}

export function indexPurchases(db, state, ids) {
  if (!ids || !ids.length) return;
  const byId = new Map((state.purchases || []).map((p) => [p.id, p]));
  const stmt = db.prepare(`
    INSERT INTO purchases_idx (id, no, date, supplier_id, supplier_name, sales_no, customer_id, customer_name,
      status, pay_state, total_amount, paid, freight, created_by_name, tracking_no, lines_text, audit_status)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      no=excluded.no, date=excluded.date, supplier_id=excluded.supplier_id, supplier_name=excluded.supplier_name,
      sales_no=excluded.sales_no, customer_id=excluded.customer_id, customer_name=excluded.customer_name,
      status=excluded.status, pay_state=excluded.pay_state, total_amount=excluded.total_amount, paid=excluded.paid,
      freight=excluded.freight, created_by_name=excluded.created_by_name, tracking_no=excluded.tracking_no,
      lines_text=excluded.lines_text, audit_status=excluded.audit_status
  `);
  const del = db.prepare('DELETE FROM purchases_idx WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of ids) {
      const po = byId.get(id);
      if (!po) { del.run(id); continue; }
      const linesText = (po.lines || []).map((l) => `${l.code || ''} ${l.name || ''} ${l.spec || ''}`).join(' ');
      stmt.run(
        po.id, po.no || '', po.date || '', po.supplierId || '', po.supplierName || '',
        po.salesNo || '', po.customerId || '', po.customerName || '',
        po.status || '', payStateOfPurchase(po),
        Number(po.totalAmount) || 0, Number(po.paid) || 0, Number(po.freight) || 0,
        po.createdByName || '', po.trackingNo || '', linesText, po.auditStatus || 'approved',
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
    throw error;
  }
}

export function rebuildPurchasesIndex(db, state) {
  db.exec('DELETE FROM purchases_idx');
  const ids = (state.purchases || []).map((p) => p.id);
  for (let i = 0; i < ids.length; i += 500) indexPurchases(db, state, ids.slice(i, i + 500));
}

export function queryPurchasesPage(db, params = {}) {
  const size = Math.min(200, Math.max(1, Number(params.size) || 50));
  const where = [];
  const args = [];
  const q = String(params.q || '').trim();
  if (q) {
    // 同 querySalesPage：关键词之间是「或」
    const tokens = q.split(/[\s,，;；、|]+/).filter(Boolean).slice(0, 30);
    if (tokens.length) {
      const groups = [];
      for (const token of tokens) {
        groups.push('(lower(no) LIKE ? OR lower(supplier_name) LIKE ? OR lower(sales_no) LIKE ? OR lower(customer_name) LIKE ? OR lower(tracking_no) LIKE ? OR lower(lines_text) LIKE ?)');
        const like = `%${token.toLowerCase()}%`;
        args.push(like, like, like, like, like, like);
      }
      where.push(`(${groups.join(' OR ')})`);
    }
  }
  if (params.status && params.status !== 'all') { where.push('status = ?'); args.push(params.status); }
  if (params.from) { where.push('date >= ?'); args.push(params.from); }
  if (params.to) { where.push('date <= ?'); args.push(params.to); }
  if (params.min !== undefined && params.min !== null && params.min !== '') { where.push('total_amount >= ?'); args.push(Number(params.min)); }
  if (params.max !== undefined && params.max !== null && params.max !== '') { where.push('total_amount <= ?'); args.push(Number(params.max)); }
  if (params.by && params.by !== 'all') { where.push('created_by_name = ?'); args.push(params.by); }
  if (params.supplier && params.supplier !== 'all') { where.push('supplier_id = ?'); args.push(params.supplier); }
  if (params.customer && params.customer !== 'all') { where.push('customer_id = ?'); args.push(params.customer); }
  if (params.salesNo) { where.push('sales_no LIKE ?'); args.push(`%${params.salesNo}%`); }
  if (params.pay && params.pay !== 'all') { where.push('pay_state = ?'); args.push(params.pay); }
  if (params.audit && params.audit !== 'all') { where.push('audit_status = ?'); args.push(params.audit); }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  // 合计口径与列表页一致：已取消的采购单不计入金额/待付（条数仍算进 total）
  const agg = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status <> 'cancelled' THEN total_amount ELSE 0 END), 0) AS amount,
      COALESCE(SUM(CASE WHEN status <> 'cancelled' AND total_amount > paid THEN total_amount - paid ELSE 0 END), 0) AS unpaid
    FROM purchases_idx${whereSql}`).get(...args);
  const total = Number(agg?.total || 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Number(params.page) || 1), pages);
  const idRows = db.prepare(`SELECT id FROM purchases_idx${whereSql} ORDER BY date DESC, no DESC LIMIT ? OFFSET ?`)
    .all(...args, size, (page - 1) * size);
  return {
    total, pages, page, size,
    sums: { amount: Math.round(Number(agg?.amount || 0) * 100) / 100, unpaid: Math.round(Number(agg?.unpaid || 0) * 100) / 100 },
    ids: idRows.map((r) => r.id),
  };
}

export function getPurchasesByIds(db, ids) {
  if (!ids.length) return [];
  const rows = db.prepare(`SELECT id, data FROM docs WHERE kind = 'purchases' AND id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const map = new Map(rows.map((r) => [r.id, JSON.parse(r.data)]));
  return ids.map((id) => map.get(id)).filter(Boolean);
}
/* ---------------- 变更记录（增量同步用，v2.85） ---------------- */

export function recordChanges(db, revision, changedIds, deletedIds) {
  const rows = [];
  for (const [kind, ids] of (changedIds || new Map())) for (const id of ids) rows.push([revision, kind, id, 'upsert']);
  for (const [kind, ids] of (deletedIds || new Map())) for (const id of ids) rows.push([revision, kind, id, 'delete']);
  if (!rows.length) return 0;
  const stmt = db.prepare('INSERT INTO doc_changes (rev, kind, id, op) VALUES (?,?,?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) stmt.run(...row);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 忽略 */ }
    throw error;
  }
  return rows.length;
}

export function minChangeRevision(db) {
  const row = db.prepare('SELECT MIN(rev) AS r FROM doc_changes').get();
  return Number(row?.r || 0);
}

export function pruneChanges(db, keepRevisions = 300) {
  const row = db.prepare('SELECT MAX(rev) AS r FROM doc_changes').get();
  const max = Number(row?.r || 0);
  if (!max) return 0;
  const cut = max - keepRevisions;
  if (cut <= 0) return 0;
  const info = db.prepare('DELETE FROM doc_changes WHERE rev <= ?').run(cut);
  return Number(info.changes || 0);
}

/** 取 since 之后的变更：{ counts, kinds: { kind: { upsert:[ids], delete:[ids] } }, docs: [...records] } */
export function changesSince(db, since) {
  const rows = db.prepare('SELECT rev, kind, id, op FROM doc_changes WHERE rev > ? ORDER BY rev ASC').all(Number(since) || 0);
  const kinds = new Map();
  for (const row of rows) {
    if (!kinds.has(row.kind)) kinds.set(row.kind, { upsert: [], delete: [] });
    const bucket = kinds.get(row.kind);
    if (row.op === 'delete') bucket.delete.push(row.id);
    else if (!bucket.upsert.includes(row.id)) bucket.upsert.push(row.id);
  }
  const docs = new Map();
  for (const [kind, bucket] of kinds) {
    if (!bucket.upsert.length) continue;
    const stmt = db.prepare(`SELECT id, data FROM docs WHERE kind = ? AND id IN (${bucket.upsert.map(() => '?').join(',')})`);
    for (const row of stmt.all(kind, ...bucket.upsert)) docs.set(`${kind}:${row.id}`, JSON.parse(row.data));
  }
  return { kinds: Object.fromEntries(kinds), docs, count: rows.length };
}