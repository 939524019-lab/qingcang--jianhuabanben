import http from 'node:http';
import { applyPurchaseSaleSync } from './shared/purchase-sync.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { buildExport, buildTemplate, exportFilename, parseWorkbook, TYPE_DEFS, IMPORT_TYPES } from './server/xlsx.mjs';
import { importRows } from './server/importer.mjs';
import { openStore, loadFromStore, storeIsEmpty, storeCounts, createWriter, indexSales, rebuildSalesIndex, querySalesPage, getSalesByIds, indexPurchases, rebuildPurchasesIndex, queryPurchasesPage, getPurchasesByIds, recordChanges, changesSince, minChangeRevision, pruneChanges } from './server/store.mjs';
import {
  APP_VERSION,
  appendAudit,
  auditList,
  reopenPurchase,
  changePurchaseStatus,
  batchChangePurchaseStatus,
  changeSaleStatus,
  clone,
  createEmptyState,
  createPurchase,
  createReceipt,
  createReceiptAuto,
  createSale,
  allocateCustomerAdvance,
  allocateReceipt,
  cancelReceipt,
  reverseReceipt,
  addCustomer,
  addProduct,
  addPurchasePayment,
  addSalePayment,
  addSalePaymentsBatch,
  addSupplier,
  deleteCustomer,
  deleteProduct,
  deleteReceipt,
  deletePurchase,
  batchDeleteSales,
  deleteReturnOrder,
  payRefundCredit,
  batchDeleteReturnOrders,
  batchDeletePurchases,
  deleteSupplier,
  dateISO,
  deleteSale,
  generateDocumentNo,
  normalizeState,
  migratePartialStatuses,
  migrateFulfillments,
  periodStats,
  paymentStatus,
  purchasePaymentStatus,
  customerBalance,
  customerBalances,
  purchasePushText,
  previewPackageLogistics,
  publicState,
  removePurchasePayment,
  removeSalePayment,
  refundPrepayment,
  toggleCustomer,
  toggleProduct,
  toggleSupplier,
  updateCustomer,
  updateProduct,
  updatePurchase,
  updatePurchaseFreight,
  updatePurchasePayment,
  updateSale,
  approveSaleAudit,
  approvePurchaseAudit,
  changeSalePrice,
  changePurchasePrice,
  undoSaleReturn,
  issueH5Token,
  revokeH5Token,
  splitSale,
  createSeason,
  closeSeason,
  reopenSeason,
  activateSeason,
  updateSaleFreight,
  updateSalesLogisticsBatch,
  partialReturn,
  batchChangeSaleStatus,
  voidPartialReturn,
  voidReceiptAllocation,
  voidRefund,
  voidCustomerPayout,
  updateSalePayment,
  updateSettings,
  updateSupplier,
  validateState,
  dashboardStats,
  SALE_STATUS,
  PURCHASE_STATUS,
  SCHEMA_VERSION,
  round2,
  recordChange,
  canManageBusiness,
  canRegisterReceipt,
  isAdmin,
  roleOf,
  orderGroupSummaries,
  purchaseViewList,
  USER_ROLES,
  ROLE_KEYS,
  createPackagesFromAddresses,
  changePackageStatus,
  deletePackage,
  batchDeletePackages,
  batchUpdatePackageLogistics,
  shipSaleOrder,
  shipPurchaseOrder,
  registerSupplierShipment,
  returnPurchase,
  approvePurchaseReturn,
  rejectPurchaseReturn,
  markPurchaseReturnResultRead,
  closeSaleRemaining,
  packageAddressGroups,
  addPurchaseViewPayment,
  updatePriceLockActual,
  supplierReconciliation,
  customerReconciliation,
} from './shared/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SHARED_DIR = path.join(__dirname, 'shared');

/**
 * 数据目录：2026-11-25 起固定到 E 盘（C 盘 `%USERPROFILE%\轻仓礼盒数据` 已停用，只作历史备份）。
 * 所有副本（工作区、解压出来的新文件夹）共用同一份数据，避免“换了个文件夹启动就变成空库”。
 * 覆盖顺序：DATA_DIR（测试用）> LQC_DATA_DIR > 下面的固定路径。
 */
const CANONICAL_DATA_DIR = 'E:\\春节进销存系统\\轻仓礼盒数据';
function resolveDataDir() {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (process.env.LQC_DATA_DIR) return path.resolve(process.env.LQC_DATA_DIR);
  if (process.env.INV_DATA_DIR) return path.resolve(process.env.INV_DATA_DIR);
  const canonicalDb = path.join(CANONICAL_DATA_DIR, 'db.json');
  const localData = path.join(__dirname, 'data');
  const localDb = path.join(localData, 'db.json');
  if (fsSync.existsSync(canonicalDb)) return CANONICAL_DATA_DIR;
  // 首次升级：把程序目录里的旧数据迁移到固定目录（保留原文件，不删除）
  if (fsSync.existsSync(localDb)) {
    try {
      fsSync.mkdirSync(CANONICAL_DATA_DIR, { recursive: true });
      fsSync.copyFileSync(localDb, canonicalDb);
      const localBackups = path.join(localData, 'backups');
      if (fsSync.existsSync(localBackups)) {
        fsSync.cpSync(localBackups, path.join(CANONICAL_DATA_DIR, 'backups'), { recursive: true, force: false });
      }
      log(`已把数据迁移到固定目录：${CANONICAL_DATA_DIR}（原文件保留在 ${localDb}）`);
      return CANONICAL_DATA_DIR;
    } catch (error) {
      log('迁移数据目录失败，继续使用程序目录：', error.message);
      return localData;
    }
  }
  return CANONICAL_DATA_DIR;
}
const DATA_DIR = resolveDataDir();
const DB_PATH = path.join(DATA_DIR, 'db.json');
const STORE_PATH = path.join(DATA_DIR, 'qingcang.db');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
// v2.78：默认用 SQLite 存储（只写变化记录）；设 USE_JSON=1 可退回原来的单文件 JSON
const USE_SQLITE = process.env.USE_JSON !== '1';
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const STARTED_AT = new Date().toISOString();
const OPEN_BROWSER = process.env.NO_OPEN !== '1' && !process.argv.includes('--no-open');
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const MAX_BODY = 30 * 1024 * 1024;
const MAX_BACKUPS = 60;
const SESSION_MAX_AGE = 7 * 24 * 3600 * 1000;
const SESSION_IDLE = 24 * 3600 * 1000;

let currentState = null;
let writeChain = Promise.resolve();
let storeDb = null;
let storeWriter = null;
let lastDailyBackup = '';
let lastWrite = null;
const sseClients = new Set();

function publishRevision() {
  const payload = `event: revision\ndata: ${JSON.stringify({ revision: currentState?.revision || 0 })}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function handleEvents(req, res) {
  const auth = requireAuth(req);
  if (!auth) return;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: 3000\n\n`);
  res.write(`event: revision\ndata: ${JSON.stringify({ revision: currentState?.revision || 0 })}\n\n`);
  sseClients.add(res);
  const timer = setInterval(() => {
    try { res.write(`: ping ${Date.now()}\n\n`); } catch { clearInterval(timer); sseClients.delete(res); }
  }, 20000);
  const cleanup = () => { clearInterval(timer); sseClients.delete(res); };
  req.on('close', cleanup);
  req.on('aborted', cleanup);
  res.on('close', cleanup);
}
const sessions = new Map();
const loginAttempts = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function log(...args) {
  console.log(`[${new Date().toLocaleString('zh-CN', { hour12: false })}]`, ...args);
}

function nowISO() {
  return new Date().toISOString();
}

async function ensureDirs() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(BACKUP_DIR, { recursive: true });
}

function validateLoadedState(state) {
  const errors = validateState(state);
  if (errors.length) throw new Error(`数据库校验失败：${errors.slice(0, 5).join('；')}`);
}

async function atomicWrite(target, data) {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, target);
}

async function loadState() {
  await ensureDirs();
  if (USE_SQLITE) return loadStateFromSqlite();
  try {
    const raw = await fs.readFile(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (![2, 3, 4].includes(parsed.version)) {
      throw new Error(`数据版本不兼容（当前 ${parsed.version}），礼盒协作版需要 version 2 / 3 / 4 数据`);
    }
    const state = normalizeState(parsed);
    const migratedPartial = migratePartialStatuses(state);
    const migratedFulfillments = migrateFulfillments(state);
    validateLoadedState(state);
    if (parsed.version !== SCHEMA_VERSION || migratedPartial > 0 || migratedFulfillments > 0) {
      await atomicWrite(DB_PATH, state);
      if (migratedPartial > 0) log(`已迁移部分发货状态：${migratedPartial} 张单 partial → shipped`);
      if (migratedFulfillments > 0) log(`已生成/补齐履约子单关联：${migratedFulfillments} 处`);
      log(`数据已从 v${parsed.version || '?'} 升级到 schema v${SCHEMA_VERSION}`);
    }
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') {
      const state = createEmptyState();
      await atomicWrite(DB_PATH, state);
      log('已创建新数据库：', DB_PATH);
      return state;
    }
    if (error instanceof SyntaxError) {
      const corrupt = `${DB_PATH}.corrupt-${Date.now()}`;
      await fs.copyFile(DB_PATH, corrupt).catch(() => {});
      throw new Error(`数据文件不是有效 JSON，已保留副本：${corrupt}`);
    }
    throw error;
  }
}

/**
 * v2.78（存储改造第 1 步）：从 SQLite 载入。
 * 首次运行（库为空）时，如果存在 db.json 就自动迁移 + 校验；否则建空库。
 */
/** v2.80/v2.81：启动时校验索引，缺失/不一致就重建 */
function ensureSalesIndex(state) {
  try {
    const row = storeDb.prepare('SELECT COUNT(*) AS n FROM sales_idx').get();
    const indexed = Number(row?.n || 0);
    const actual = (state.sales || []).length;
    const nullNet = Number(storeDb.prepare('SELECT COUNT(*) AS n FROM sales_idx WHERE net_amount IS NULL').get()?.n || 0);
    const nullAudit = Number(storeDb.prepare('SELECT COUNT(*) AS n FROM sales_idx WHERE audit_status IS NULL').get()?.n || 0);
    if (indexed !== actual || nullNet > 0 || nullAudit > 0) {
      rebuildSalesIndex(storeDb, state);
      log(`已重建销售索引：${indexed} → ${actual} 张${nullNet ? `（补净额 ${nullNet} 条）` : ''}${nullAudit ? `（补审核状态 ${nullAudit} 条）` : ''}`);
    }
    const poRow = storeDb.prepare('SELECT COUNT(*) AS n FROM purchases_idx').get();
    const poIndexed = Number(poRow?.n || 0);
    const poActual = (state.purchases || []).length;
    if (poIndexed !== poActual) {
      rebuildPurchasesIndex(storeDb, state);
      log(`已重建采购索引：${poIndexed} → ${poActual} 张`);
    }
  } catch (error) {
    log('索引自检失败：', error.message);
  }
}

async function loadStateFromSqlite() {
  storeDb = openStore(STORE_PATH);
  if (storeIsEmpty(storeDb)) {
    if (fsSync.existsSync(DB_PATH)) {
      const raw = await fs.readFile(DB_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (![2, 3, 4].includes(parsed.version)) {
        throw new Error(`数据版本不兼容（当前 ${parsed.version}），需要 version 2 / 3 / 4`);
      }
      const state = normalizeState(parsed);
      const migratedPartial = migratePartialStatuses(state);
      const migratedFulfillments = migrateFulfillments(state);
      validateLoadedState(state);
      storeWriter = createWriter(storeDb);
      const result = storeWriter.write(state);
      if (migratedPartial > 0) log(`已迁移部分发货状态：${migratedPartial} 张单 partial → shipped`);
      if (migratedFulfillments > 0) log(`已生成/补齐履约子单关联：${migratedFulfillments} 处`);
      const counts = storeCounts(storeDb);
      const expect = [
        ['sales', state.sales.length], ['purchases', state.purchases.length],
        ['customers', state.customers.length], ['suppliers', state.suppliers.length],
        ['products', state.products.length], ['users', state.users.length],
        ['audit', (state.audit || []).length],
      ];
      for (const [kind, want] of expect) {
        const got = counts[kind] || 0;
        if (got !== want) throw new Error(`迁移校验失败：${kind} 期望 ${want} 条，实际 ${got} 条`);
      }
      log(`已把 db.json 迁移到 SQLite：写入 ${result.changed} 条，校验通过（销售单 ${state.sales.length} / 客户 ${state.customers.length} / 商品 ${state.products.length} / 成员 ${state.users.length}）`);
      log(`原 db.json 保留未动（回滚用）：${DB_PATH}`);
      ensureSalesIndex(state);
      return state;
    }
    const empty = createEmptyState();
    storeWriter = createWriter(storeDb);
    storeWriter.write(empty);
    log('已创建新的 SQLite 数据库：', STORE_PATH);
    return empty;
  }
  const meta = {};
  const rawState = loadFromStore(storeDb, createEmptyState(), meta);
  const state = normalizeState(rawState);
  const loadedCounts = storeCounts(storeDb);
  if ((state.sales || []).length !== (loadedCounts.sales || 0)) {
    throw new Error(`销售单读取不一致：状态 ${state.sales?.length || 0} 张，数据库 ${loadedCounts.sales || 0} 张；已停止启动，避免覆盖数据`);
  }
  if (!(state.sales || []).length && ((loadedCounts.packages || 0) > 0 || (loadedCounts.purchases || 0) > 0)) {
    throw new Error(`销售单读取为 0，但库内还有包裹/采购；已停止启动，避免覆盖数据`);
  }
  const migratedPartial = migratePartialStatuses(state);
  const migratedFulfillments = migrateFulfillments(state);
  validateLoadedState(state);
  // v2.92：复用 loadFromStore 读出的 fp/seq，避免 createWriter 再全表扫描一次
  if (!storeWriter) storeWriter = createWriter(storeDb, meta);
  if (migratedPartial > 0 || migratedFulfillments > 0) {
    storeWriter.write(state);
    try { rebuildSalesIndex(storeDb, state); } catch (error) { log('迁移后销售索引重建失败：', error.message); }
    if (migratedPartial > 0) log(`已迁移部分发货状态：${migratedPartial} 张单 partial → shipped`);
    if (migratedFulfillments > 0) log(`已生成/补齐履约子单关联：${migratedFulfillments} 处`);
  }
  // v2.95：旧数据里「销售单已删除、采购汇总/付款还在」的残留，载入时顺手从库里清掉
  const staleViews = (rawState.purchaseViews || []).length - (state.purchaseViews || []).length;
  const stalePayments = (rawState.purchasePayments || []).length - (state.purchasePayments || []).length;
  if (staleViews > 0 || stalePayments > 0) {
    storeWriter.write(state);
    log(`已清理失效采购汇总 ${staleViews} 条、付款记录 ${stalePayments} 条`);
  }
  log(`已从 SQLite 载入：${Object.entries(storeCounts(storeDb)).map(([k, v]) => `${k} ${v}`).slice(0, 6).join(' / ')}`);
  ensureSalesIndex(state);
  return state;
}

async function createBackup(reason = 'auto') {
  if (!currentState) return null;
  const stamp = nowISO().replace(/[:.]/g, '-');
  const file = path.join(BACKUP_DIR, `db-${stamp}-r${currentState.revision}-${reason}.json`);
  if (USE_SQLITE) {
    // SQLite 模式下 DB_PATH(db.json) 不再实时更新，备份直接写当前内存状态
    await atomicWrite(file, currentState);
  } else {
    try {
      await fs.copyFile(DB_PATH, file);
    } catch {
      await atomicWrite(file, currentState);
    }
  }
  const files = (await fs.readdir(BACKUP_DIR))
    .filter((name) => name.startsWith('db-') && name.endsWith('.json'))
    .sort();
  for (const old of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) {
    await fs.unlink(path.join(BACKUP_DIR, old)).catch(() => {});
  }
  return path.basename(file);
}

async function persist(next, { backup = true } = {}) {
  next.revision = (currentState?.revision || 0) + 1;
  next.updatedAt = nowISO();
  if (USE_SQLITE) {
    if (backup) await dailyBackupIfNeeded();
    const written = storeWriter.write(next);
    // v2.80：销售单索引增量更新（服务端分页/筛选靠它，避免全表重建）
    const touched = [
      ...((written.changedIds && written.changedIds.get('sales')) || []),
      ...((written.deletedIds && written.deletedIds.get('sales')) || []),
    ];
    if (touched.length) {
      try { indexSales(storeDb, next, touched); } catch (error) { log('销售索引更新失败：', error.message); }
    }
    const touchedPo = [
      ...((written.changedIds && written.changedIds.get('purchases')) || []),
      ...((written.deletedIds && written.deletedIds.get('purchases')) || []),
    ];
    if (touchedPo.length) {
      try { indexPurchases(storeDb, next, touchedPo); } catch (error) { log('采购索引更新失败：', error.message); }
    }
    // v2.85：记变更日志（增量同步用），并只保留最近 300 个 revision
    try {
      recordChanges(storeDb, next.revision, written.changedIds, written.deletedIds);
      pruneChanges(storeDb, 300);
    } catch (error) {
      log('变更日志写入失败（不影响保存）：', error.message);
    }
    lastWrite = { revision: next.revision, changedIds: written.changedIds, deletedIds: written.deletedIds };
    currentState = next;
    publishRevision();
    return next;
  }
  if (backup) await createBackup('auto');
  await atomicWrite(DB_PATH, next);
  currentState = next;
  publishRevision();
  return next;
}

/** SQLite 模式：每天第一次写入前留一份 JSON 快照（不再每次保存都备份） */
async function dailyBackupIfNeeded() {
  const day = nowISO().slice(0, 10);
  if (lastDailyBackup === day) return;
  lastDailyBackup = day;
  try {
    const name = await createBackup('daily');
    log('每日备份：', name);
  } catch (error) {
    log('每日备份失败（不影响保存）：', error.message);
  }
}

function serialized(fn) {
  const operation = writeChain.then(fn);
  writeChain = operation.catch(() => {});
  return operation;
}

/* ---------------- 密码与会话 ---------------- */
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { passwordHash: hash, passwordSalt: salt };
}

function verifyPassword(password, user) {
  if (!user?.passwordHash || !user?.passwordSalt) return false;
  const hash = crypto.scryptSync(String(password), user.passwordSalt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(user.passwordHash, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(hash, expected);
}

function newSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  sessions.set(token, {
    userId: user.id,
    csrf,
    createdAt: Date.now(),
    lastSeen: Date.now(),
  });
  return { token, csrf };
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function sessionFromRequest(req) {
  const token = parseCookies(req).gfit_session;
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_MAX_AGE || Date.now() - session.lastSeen > SESSION_IDLE) {
    sessions.delete(token);
    return null;
  }
  const user = currentState.users.find((u) => u.id === session.userId && u.active);
  if (!user) {
    sessions.delete(token);
    return null;
  }
  session.lastSeen = Date.now();
  return { token, session, user };
}

function setSessionCookies(res, token, csrf) {
  const maxAge = Math.floor(SESSION_MAX_AGE / 1000);
  const secure = COOKIE_SECURE ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `gfit_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`,
    `gfit_csrf=${csrf}; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`,
  ]);
}

function clearSessionCookies(res) {
  res.setHeader('Set-Cookie', [
    'gfit_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    'gfit_csrf=; SameSite=Lax; Path=/; Max-Age=0',
  ]);
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    active: user.active,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
  };
}

function requireAuth(req) {
  const auth = sessionFromRequest(req);
  if (!auth) {
    const error = new Error('请先登录');
    error.status = 401;
    throw error;
  }
  return auth;
}

function requireAdmin(req) {
  const auth = requireAuth(req);
  if (auth.user.role !== 'admin') {
    const error = new Error('只有管理员可以执行此操作');
    error.status = 403;
    throw error;
  }
  return auth;
}

function checkCsrf(req, auth) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const token = req.headers['x-csrf-token'];
  if (!token || token !== auth.session.csrf) {
    const error = new Error('页面安全令牌已失效，请刷新页面后重试');
    error.status = 403;
    throw error;
  }
}

/* ---------------- HTTP 工具 ---------------- */
function sendJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data));
  const req = res.req;
  const etag = `W/"${crypto.createHash('sha1').update(buf).digest('hex')}"`;
  // 大响应（如 /api/state）支持 gzip 和 304，几百上千张单时明显更快
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };
  if (req && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }
  let out = buf;
  if (buf.length > 1024 && req && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    // v2.86：超大响应降压缩级别（76MB 时 level 6 要 2-3 秒，level 1 只要 ~0.6 秒，体积只大 1-2MB）
    out = zlib.gzipSync(buf, { level: buf.length > 8 * 1024 * 1024 ? 1 : 6 });
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = out.length;
  res.writeHead(status, headers);
  res.end(out);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('数据超过 30MB，无法保存'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('请求内容不是有效 JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function checkRateLimit(key) {
  const now = Date.now();
  const record = loginAttempts.get(key) || { count: 0, first: now };
  if (now - record.first > 10 * 60 * 1000) {
    record.count = 0;
    record.first = now;
  }
  if (record.count >= 8) return false;
  loginAttempts.set(key, record);
  return true;
}

function recordLoginFailure(key) {
  const now = Date.now();
  const record = loginAttempts.get(key) || { count: 0, first: now };
  if (now - record.first > 10 * 60 * 1000) {
    record.count = 0;
    record.first = now;
  }
  record.count += 1;
  loginAttempts.set(key, record);
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

/* ---------------- 业务动作 ---------------- */
const BUSINESS_ACTIONS = {
  'product.create': (state, payload, actor) => addProduct(state, payload.input || {}, actor),
  'product.update': (state, payload, actor) => updateProduct(state, payload.id, payload.input || {}, actor),
  'product.toggle': (state, payload, actor) => toggleProduct(state, payload.id, actor),
  'product.delete': (state, payload, actor) => deleteProduct(state, payload.id, actor),
  'supplier.create': (state, payload, actor) => addSupplier(state, payload.input || {}, actor),
  'supplier.update': (state, payload, actor) => updateSupplier(state, payload.id, payload.input || {}, actor),
  'supplier.toggle': (state, payload, actor) => toggleSupplier(state, payload.id, actor),
  'supplier.delete': (state, payload, actor) => deleteSupplier(state, payload.id, actor),
  'customer.create': (state, payload, actor) => addCustomer(state, payload.input || {}, actor),
  'customer.update': (state, payload, actor) => updateCustomer(state, payload.id, payload.input || {}, actor),
  'customer.toggle': (state, payload, actor) => toggleCustomer(state, payload.id, actor),
  'customer.delete': (state, payload, actor) => deleteCustomer(state, payload.id, actor),
  'sale.create': (state, payload, actor) => createSale(state, payload.input || {}, actor),
  'sale.ship': (state, payload, actor) => shipSaleOrder(state, payload.id, payload.input || {}, actor),
  'purchase.ship': (state, payload, actor) => shipPurchaseOrder(state, payload.id, payload.input || {}, actor),
  'purchase.supplierShip': (state, payload, actor) => registerSupplierShipment(state, payload.id, payload.input || {}, actor),
  'purchase.return': (state, payload, actor) => returnPurchase(state, payload.id, payload.input || {}, actor),
  'purchase.return.approve': (state, payload, actor) => approvePurchaseReturn(state, payload.id, payload.returnId, actor, payload.note || ''),
  'purchase.return.reject': (state, payload, actor) => rejectPurchaseReturn(state, payload.id, payload.returnId, actor, payload.reason || ''),
  'notification.read': (state, payload, actor) => markPurchaseReturnResultRead(state, payload.purchaseId, payload.returnId, actor),
  'package.import': (state, payload, actor) => createPackagesFromAddresses(state, payload, actor),
  'package.status': (state, payload, actor) => changePackageStatus(state, payload.id, payload.status, payload.input || {}, actor),
  'package.delete': (state, payload, actor) => deletePackage(state, payload.id, actor, payload.reason || ''),
  'package.delete.batch': (state, payload, actor) => batchDeletePackages(state, payload.ids || [], actor, payload.reason || ''),
  'package.logistics.batch': (state, payload, actor) => batchUpdatePackageLogistics(state, payload.rows || [], actor),
  'purchaseView.payment': (state, payload, actor) => addPurchaseViewPayment(state, payload.id, payload.input || {}, actor),
  'priceLock.actual': (state, payload, actor) => updatePriceLockActual(state, payload.id, payload.input || {}, actor),
  'sale.closeRemaining': (state, payload, actor) => closeSaleRemaining(state, payload.saleId, payload.lineId, payload.qty, payload.reason || '', payload.refundOrReturn || 'none', actor),
  'sale.update': (state, payload, actor) => updateSale(state, payload.id, payload.input || {}, actor),
  'sale.audit': (state, payload, actor) => approveSaleAudit(state, payload.id, payload.note || '', actor),
  'sale.price': (state, payload, actor) => changeSalePrice(state, payload.id, payload.items || [], payload.reason || '', actor),
  'purchase.delete': (state, payload, actor) => deletePurchase(state, payload.id, actor),
  'purchase.batchDelete': (state, payload, actor) => batchDeletePurchases(state, payload.ids || [], actor),
  'sale.delete': (state, payload, actor) => deleteSale(state, payload.id, actor),
  'sale.freight': (state, payload, actor) => updateSaleFreight(state, payload.id, payload.input || {}, actor),
  'sale.status': (state, payload, actor) => changeSaleStatus(state, payload.id, payload.status, actor, payload.extra || {}),
  'sale.status.batch': (state, payload, actor) => batchChangeSaleStatus(state, payload.ids || [], payload.status, actor, payload.extra || {}),
  'sale.partialReturn': (state, payload, actor) => partialReturn(state, payload, actor),
  'sale.partialReturn.void': (state, payload, actor) => voidPartialReturn(state, payload.id, payload.returnId, actor),
  'sale.batchDelete': (state, payload, actor) => batchDeleteSales(state, payload.ids || [], actor),
  'return.delete': (state, payload, actor) => deleteReturnOrder(state, payload.id, actor),
  'sale.undoReturn': (state, payload, actor) => undoSaleReturn(state, payload.id, actor),
  'sale.h5Token': (state, payload, actor) => issueH5Token(state, payload.id, payload.days, actor),
  'sale.h5Token.revoke': (state, payload, actor) => revokeH5Token(state, payload.saleId || payload.id, actor),
  'sale.split': (state, payload, actor) => splitSale(state, payload.id, payload, actor),
  'season.create': (state, payload, actor) => createSeason(state, payload.input || {}, actor),
  'season.close': (state, payload, actor) => closeSeason(state, payload.id, actor),
  'season.reopen': (state, payload, actor) => reopenSeason(state, payload.id, actor),
  'season.activate': (state, payload, actor) => activateSeason(state, payload.id, actor),
  'customer.refundCredit.pay': (state, payload, actor) => payRefundCredit(state, payload, actor),
  'return.batchDelete': (state, payload, actor) => batchDeleteReturnOrders(state, payload.ids || [], actor),
  'sale.payment': (state, payload, actor) => addSalePayment(state, payload.id, {
    amount: payload.amount,
    date: payload.date,
    method: payload.method,
    note: payload.note,
  }, actor),
  'sale.payment.batch': (state, payload, actor) => addSalePaymentsBatch(state, payload.items || [], {
    date: payload.date,
    method: payload.method,
    note: payload.note,
  }, actor),
  'sale.logistics.batch': (state, payload, actor) => updateSalesLogisticsBatch(state, payload.items || [], actor, { markShipped: payload.markShipped !== false }),
  'receipt.create': (state, payload, actor) => createReceipt(state, payload, actor),
  'receipt.auto': (state, payload, actor) => createReceiptAuto(state, payload, actor),
  'receipt.allocate': (state, payload, actor) => allocateReceipt(state, payload.id, payload.allocations || [], actor, { date: payload.date }),
  'receipt.allocate.merge': (state, payload, actor) => allocateCustomerAdvance(state, payload.customerId, payload.allocations || [], actor, { date: payload.date }),
  'receipt.allocation.void': (state, payload, actor) => voidReceiptAllocation(state, payload.id, payload.allocationId, actor),
  'receipt.cancel': (state, payload, actor) => cancelReceipt(state, payload.id, payload.reason || '', actor),
  'receipt.reverse': (state, payload, actor) => reverseReceipt(state, payload.id, payload.reason || '', actor),
  'receipt.refund': (state, payload, actor) => refundPrepayment(state, payload, actor),
  'receipt.refund.void': (state, payload, actor) => voidRefund(state, payload.id, payload.refundId, actor),
  'customer.payout.void': (state, payload, actor) => voidCustomerPayout(state, payload.payoutId || payload.id, actor),
  'receipt.delete': (state, payload, actor) => deleteReceipt(state, payload.id, actor),
  'sale.payment.remove': (state, payload, actor) => removeSalePayment(state, payload.id, payload.paymentId, actor),
  'purchase.create': (state, payload, actor) => createPurchase(state, payload.input || {}, actor),
  'purchase.update': (state, payload, actor) => updatePurchase(state, payload.id, payload.input || {}, actor),
  'purchase.audit': (state, payload, actor) => approvePurchaseAudit(state, payload.id, payload.note || '', actor),
  'purchase.price': (state, payload, actor) => changePurchasePrice(state, payload.id, payload.items || [], payload.reason || '', actor),
  'purchase.freight': (state, payload, actor) => updatePurchaseFreight(state, payload.id, payload.input || {}, actor),
  'purchase.status': (state, payload, actor) => changePurchaseStatus(state, payload.id, payload.status, actor, payload.extra || {}, payload.options || {}),
  'purchase.reopen': (state, payload, actor) => reopenPurchase(state, payload.id, actor, payload.reason || ''),
  'purchase.syncFromSale': (state, payload, actor) => applyPurchaseSaleSync(state, payload.saleId, payload.selected, actor),
  'purchase.batchStatus': (state, payload, actor) => batchChangePurchaseStatus(state, payload.ids || [], payload.status, actor, payload.extra || {}),
  'purchase.payment': (state, payload, actor) => addPurchasePayment(state, payload.id, {
    amount: payload.amount,
    date: payload.date,
    method: payload.method,
    note: payload.note,
  }, actor),
  'purchase.payment.remove': (state, payload, actor) => removePurchasePayment(state, payload.id, payload.paymentId, actor),
};

async function handleBootstrap(req, res) {
  const auth = sessionFromRequest(req);
  sendJson(res, 200, {
    ok: true,
    needsSetup: currentState.users.length === 0,
    companyName: currentState.settings.companyName,
    version: APP_VERSION,
    user: auth ? publicUser(auth.user) : null,
    csrf: auth ? auth.session.csrf : '',
  });
}

async function handleSetup(req, res) {
  if (currentState.users.length > 0) return sendJson(res, 409, { ok: false, error: '系统已经初始化，请直接登录' });
  const body = await readJson(req);
  const name = String(body.name || '').trim().slice(0, 60);
  const username = String(body.username || '').trim().toLowerCase().slice(0, 60);
  const password = String(body.password || '');
  if (!name) return sendJson(res, 400, { ok: false, error: '请填写你的姓名' });
  if (!/^[a-z0-9_.-]{2,40}$/.test(username)) return sendJson(res, 400, { ok: false, error: '用户名需为 2-40 位字母、数字、下划线、点或横线' });
  if (password.length < 8) return sendJson(res, 400, { ok: false, error: '密码至少 8 位' });
  if (password === username) return sendJson(res, 400, { ok: false, error: '密码不能和用户名相同' });

  await serialized(async () => {
    if (currentState.users.length > 0) {
      const error = new Error('系统已经初始化，请直接登录');
      error.status = 409;
      throw error;
    }
    const next = clone(currentState);
    const credentials = hashPassword(password);
    const user = {
      id: `u_${crypto.randomBytes(6).toString('hex')}`,
      username,
      name,
      role: 'admin',
      active: true,
      passwordHash: credentials.passwordHash,
      passwordSalt: credentials.passwordSalt,
      createdAt: nowISO(),
      updatedAt: nowISO(),
      lastLoginAt: nowISO(),
    };
    next.users.push(user);
    appendAudit(next, user, 'auth.setup', 'user', user.id, user.username, `创建管理员账号 ${username}`);
    await persist(next, { backup: false });
    const session = newSession(user);
    setSessionCookies(res, session.token, session.csrf);
    sendJson(res, 200, { ok: true, user: publicUser(user), state: buildSlimState(user), csrf: session.csrf });
  });
}

async function handleLogin(req, res) {
  const body = await readJson(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const key = `${clientIp(req)}:${username}`;
  if (!checkRateLimit(key)) return sendJson(res, 429, { ok: false, error: '登录尝试过多，请 10 分钟后再试' });
  const user = currentState.users.find((u) => u.username === username);
  if (!user || !user.active || !verifyPassword(password, user)) {
    recordLoginFailure(key);
    return sendJson(res, 401, { ok: false, error: '用户名或密码不正确' });
  }
  loginAttempts.delete(key);
  // v2.91 压测优化：登录前先构造精简状态（缓存通常已热），写库只更新登录时间/审计，不再 clone 整库
  const slim = buildSlimState(user);
  await serialized(async () => {
    const target = currentState.users.find((u) => u.id === user.id);
    target.lastLoginAt = nowISO();
    appendAudit(currentState, target, 'auth.login', 'user', target.id, target.username, `${target.name} 登录系统`);
    try {
      await persist(currentState, { backup: false });
    } catch (error) {
      // 登录时间/审计写盘失败（磁盘只读、被占用等）不应阻塞登录
      log('记录登录信息失败：', error.message || error);
    }
  });
  const fresh = currentState.users.find((u) => u.id === user.id);
  // 登录只加了审计/登录时间，首页统计和余额不变：把 revision 对齐即可，不必重算
  slim.revision = currentState.revision;
  if (slim.dashboard) slim.dashboard.revision = currentState.revision;
  const slimUser = (slim.users || []).find((u) => u.id === fresh.id);
  if (slimUser) slimUser.lastLoginAt = fresh.lastLoginAt;
  const session = newSession(fresh);
  setSessionCookies(res, session.token, session.csrf);
  sendJson(res, 200, { ok: true, user: publicUser(fresh), state: slim, csrf: session.csrf });
}

async function handleLogout(req, res) {
  const auth = sessionFromRequest(req);
  if (auth) {
    sessions.delete(auth.token);
    try {
      await serialized(async () => {
        const next = clone(currentState);
        appendAudit(next, auth.user, 'auth.logout', 'user', auth.user.id, auth.user.username, `${auth.user.name} 退出系统`);
        await persist(next, { backup: false });
      });
    } catch {
      // 退出不因审计写入失败而阻塞
    }
  }
  clearSessionCookies(res);
  sendJson(res, 200, { ok: true });
}

async function handlePurchaseViewPush(req, res, auth, payload) {
  if (roleOf(auth.user) === 'readonly') return sendJson(res, 403, { ok: false, error: '只读账号不可推送' });
  const view = (currentState.purchaseViews || []).find((v) => v.id === payload.id);
  if (!view) return sendJson(res, 404, { ok: false, error: '采购汇总不存在' });
  const webhook = String(currentState.settings?.pushWebhook || '').trim();
  if (!currentState.settings?.pushEnabled || !/^https?:\/\//i.test(webhook)) {
    return sendJson(res, 422, { ok: false, error: '未配置企微/微信机器人 webhook，请先复制下单文本' });
  }
  const sale = currentState.sales.find((s) => s.id === view.salesOrderId);
  const lines = (sale?.lines || []).filter((l) => (view.lockIds || []).some((id) => currentState.priceLocks.find((lk) => lk.id === id)?.orderItemId === l.id));
  const lockByItem = new Map((currentState.priceLocks || []).map((l) => [l.orderItemId, l]));
  const text = [
    `【采购下单】${view.supplierName || ''}`,
    `采购汇总：${view.no}`,
    `销售单：${view.salesOrderNo || ''}${sale?.orderGroupNo ? ` · 订单组 ${sale.orderGroupNo}` : ''}`,
    ...lines.map((l) => `- ${l.name}${l.spec ? `（${l.spec}）` : ''} × ${l.qty}，锁价 ${round2(lockByItem.get(l.id)?.lockCostPrice ?? l.unitCost)}/件`),
    `预计运费：${round2(view.freight)}`,
    `合计成本：${round2(Number(view.totalCost || 0) + Number(view.freight || 0))}`,
    '请确认交期和加卡说明。',
  ].join('\n');
  try {
    const response = await fetch(webhook, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: text } }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || (data.errcode !== undefined && data.errcode !== 0)) {
      return sendJson(res, 502, { ok: false, error: `机器人推送失败：${data.errmsg || response.status}` });
    }
  } catch (error) {
    return sendJson(res, 502, { ok: false, error: `机器人推送失败：${error.message}` });
  }
  try {
    const saved = await serialized(async () => {
      const next = clone(currentState);
      const target = next.purchaseViews.find((v) => v.id === view.id);
      target.pushedAt = nowISO();
      target.orderChannel = 'wecom';
      recordChange(next, auth.user, {
        action: 'purchase_view.push', entityType: 'purchase_view', entityId: target.id,
        field: 'pushedAt', before: null, after: target.pushedAt, reason: '企微机器人推送',
      });
      appendAudit(next, auth.user, 'purchase_view.push', 'purchase_view', target.id, target.no, `采购汇总 ${target.no} 推送采购群`);
      await persist(next);
      return currentState;
    });
    sendJson(res, 200, { ok: true, state: publicState(saved, auth.user), revision: saved.revision });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || '推送记录保存失败' });
  }
}

/** v2.67：采购单推送采购群（v2.64 移除采购汇总页后，这个功能曾失去入口） */
async function handlePurchasePush(req, res, auth, payload) {
  if (roleOf(auth.user) === 'readonly') return sendJson(res, 403, { ok: false, error: '只读账号不可推送' });
  const po = (currentState.purchases || []).find((p) => p.id === payload.id);
  if (!po) return sendJson(res, 404, { ok: false, error: '采购单不存在' });
  const text = purchasePushText(po);
  const webhook = String(currentState.settings?.pushWebhook || '').trim();
  const enabled = currentState.settings?.pushEnabled !== false && /^https?:\/\//i.test(webhook);
  let pushed = false;
  let reason = '';
  if (!enabled) {
    reason = '未配置企微/微信机器人 webhook（团队与设置 → 机器人 webhook）';
  } else {
    try {
      const response = await fetch(webhook, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msgtype: 'markdown', markdown: { content: text } }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || (data.errcode !== undefined && data.errcode !== 0)) {
        throw new Error(data.errmsg || `HTTP ${response.status}`);
      }
      pushed = true;
    } catch (error) {
      reason = `机器人推送失败：${error.message}`;
    }
  }
  if (!pushed) {
    // 没推送成功不算硬失败：把文本回给前端，让用户一键复制粘贴到群里
    return sendJson(res, 200, {
      ok: true, pushed: false, reason, text,
      state: publicState(currentState, auth.user), revision: currentState.revision,
    });
  }
  try {
    const saved = await serialized(async () => {
      const next = clone(currentState);
      const target = next.purchases.find((p) => p.id === po.id);
      target.pushedAt = nowISO();
      recordChange(next, auth.user, {
        action: 'purchase.push', entityType: 'purchase', entityId: target.id,
        field: 'pushedAt', before: null, after: target.pushedAt, reason: '企微机器人推送',
      });
      appendAudit(next, auth.user, 'purchase.push', 'purchase', target.id, target.no, `采购单 ${target.no} 推送采购群`);
      await persist(next);
      return currentState;
    });
    sendJson(res, 200, { ok: true, pushed: true, text, state: publicState(saved, auth.user), revision: saved.revision });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || '推送记录保存失败' });
  }
}

/** v2.85：把「这次写入变了哪些记录」整理成增量包（只带变化的记录，不整库） */
function buildWriteDelta(write) {
  const kinds = {};
  if (!write) return { revision: currentState.revision, updatedAt: currentState.updatedAt, settings: currentState.settings, kinds };
  for (const [kind, ids] of (write.changedIds || new Map())) {
    const list = Array.isArray(currentState[kind]) ? currentState[kind] : [];
    const byId = new Map(list.map((x) => [x.id, x]));
    if (!kinds[kind]) kinds[kind] = { upsert: [], delete: [] };
    for (const id of ids) {
      const record = byId.get(id);
      if (record) kinds[kind].upsert.push(record);
    }
  }
  for (const [kind, ids] of (write.deletedIds || new Map())) {
    if (!kinds[kind]) kinds[kind] = { upsert: [], delete: [] };
    kinds[kind].delete.push(...ids);
  }
  return { revision: currentState.revision, updatedAt: currentState.updatedAt, settings: currentState.settings, kinds };
}

/** v2.85：GET /api/changes?since=<revision> —— 轮询用它，避免每次拉整库 */
function handleChanges(req, res, url) {
  requireAuth(req);
  if (!USE_SQLITE) return sendJson(res, 200, { ok: true, full: true });
  const since = Number(url.searchParams.get('since') || 0);
  const min = minChangeRevision(storeDb);
  if (!since || since >= currentState.revision || (min && since < min - 1)) {
    return sendJson(res, 200, { ok: true, full: true, revision: currentState.revision });
  }
  try {
    const result = changesSince(storeDb, since);
    if (result.count > 2000) return sendJson(res, 200, { ok: true, full: true, revision: currentState.revision });
    const kinds = {};
    for (const [kind, bucket] of Object.entries(result.kinds)) {
      kinds[kind] = { upsert: [], delete: bucket.delete };
      for (const id of bucket.upsert) {
        const record = result.docs.get(`${kind}:${id}`);
        if (record) kinds[kind].upsert.push(record);
      }
    }
    sendJson(res, 200, {
      ok: true, full: false, revision: currentState.revision,
      updatedAt: currentState.updatedAt, settings: currentState.settings, kinds,
    });
  } catch (error) {
    sendJson(res, 200, { ok: true, full: true, revision: currentState.revision });
  }
}

async function handleAction(req, res) {
  const auth = requireAuth(req);
  checkCsrf(req, auth);
  const body = await readJson(req);
  const type = String(body.type || '');
  const payload = body.payload || {};
  if (!type) return sendJson(res, 400, { ok: false, error: '缺少操作类型' });
  if (type === 'purchaseView.push') return handlePurchaseViewPush(req, res, auth, payload);
  if (type === 'purchase.push') return handlePurchasePush(req, res, auth, payload);

  // v4 三角色：只读用户只允许登记收款（查询走 GET）；业务员不可做管理员动作
  const role = roleOf(auth.user);
  if (role === 'readonly' && !['receipt.create', 'receipt.auto'].includes(type)) {
    return sendJson(res, 403, { ok: false, error: '只读账号只能登记收款，不能修改业务数据' });
  }
  if (type.startsWith('user.') || type === 'settings.update') {
    if (role !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以执行此操作' });
    return handleAdminAction(req, res, auth, type, payload);
  }
  // 删除单据属于高风险操作，仅管理员可执行
  if ((type === 'sale.delete' || type === 'purchase.delete' || type === 'receipt.delete') && role !== 'admin') {
    // 普通业务员可以删除自己创建的单据，具体归属由域层校验
    if (!auth.user.id) return sendJson(res, 403, { ok: false, error: '只有管理员可以删除单据' });
  }

  // v2.69（T21）：写冲突检测——前端带上 baseRevision，和当前不一致说明别人刚改过，拒绝覆盖
  if (payload && payload.baseRevision !== undefined && payload.baseRevision !== null && payload.baseRevision !== '') {
    const baseRevision = Number(payload.baseRevision);
    if (Number.isFinite(baseRevision) && baseRevision !== currentState.revision) {
      return sendJson(res, 409, {
        ok: false,
        code: 'STALE_REVISION',
        error: `数据刚被其他人更新过（你基于 r${baseRevision}，当前 r${currentState.revision}），请刷新后再提交，避免覆盖对方的修改`,
        revision: currentState.revision,
      });
    }
  }

  const handler = BUSINESS_ACTIONS[type];
  if (!handler) return sendJson(res, 400, { ok: false, error: `未知操作：${type}` });

  try {
    let extras = null;
    const saved = await serialized(async () => {
      // v2.86：不再预先克隆整库——domain 的每个处理器内部都会自己 clone(state)，省掉一次 76MB 深拷贝
      const result = handler(currentState, payload, auth.user);
      if (!result.ok) {
        const error = new Error(result.error || '操作失败');
        error.status = 422;
        error.code = result.code || '';
        error.credit = result.credit || null;
        throw error;
      }
      // v2.68：把 domain 返回的 matched/failed 等附加信息透给前端（物流回填要显示失败行）
      if (result.matched || result.failed) {
        extras = { matched: result.matched || [], failed: result.failed || [] };
      }
      if (result.share || result.revoked) {
        extras = { ...(extras || {}), ...(result.share ? { share: result.share } : {}), ...(result.revoked ? { revoked: result.revoked } : {}) };
      }
      if (result.shortfall) extras = { ...(extras || {}), shortfall: result.shortfall };
      if (result.split) extras = { ...(extras || {}), split: result.split };
      await persist(result.state);
      return currentState;
    });
    log(`${auth.user.name} ${type} revision=${saved.revision}`);
    // v2.85：前端带 light:1 时只回增量（变化的那几条），不再整库下发
    if (body.light) {
      return sendJson(res, 200, {
        ok: true, revision: saved.revision, delta: buildWriteDelta(lastWrite), serverTime: nowISO(),
        ...(extras ? { result: extras } : {}),
      });
    }
    sendJson(res, 200, {
      ok: true, state: publicState(saved, auth.user), revision: saved.revision, serverTime: nowISO(),
      ...(extras ? { result: extras } : {}),
    });
  } catch (error) {
    sendJson(res, error.status || 500, { ok: false, error: error.message || '操作失败', code: error.code || '', credit: error.credit || null });
  }
}

async function handleAdminAction(req, res, auth, type, payload) {
  if (type === 'settings.update') {
    try {
      const saved = await serialized(async () => {
        const next = clone(currentState);
        const result = updateSettings(next, payload.input || {}, auth.user);
        if (!result.ok) {
          const error = new Error(result.error || '保存失败');
          error.status = 422;
          throw error;
        }
        await persist(result.state);
        return currentState;
      });
      return sendJson(res, 200, { ok: true, state: publicState(saved, auth.user), revision: saved.revision });
    } catch (error) {
      return sendJson(res, error.status || 500, { ok: false, error: error.message || '保存失败' });
    }
  }

  try {
    const saved = await serialized(async () => {
      const next = clone(currentState);
      let message = '';
      let targetId = '';
      let targetNo = '';
      if (type === 'user.create') {
        const input = payload.input || {};
        const username = String(input.username || '').trim().toLowerCase();
        const name = String(input.name || '').trim().slice(0, 60);
        const password = String(input.password || '');
        const role = ROLE_KEYS.includes(input.role) ? input.role : 'sales';
        if (!name) throw Object.assign(new Error('请填写成员姓名'), { status: 400 });
        if (!/^[a-z0-9_.-]{2,40}$/.test(username)) throw Object.assign(new Error('用户名格式不正确'), { status: 400 });
        if (next.users.some((u) => u.username === username)) throw Object.assign(new Error('用户名已存在'), { status: 400 });
        if (password.length < 8) throw Object.assign(new Error('初始密码至少 8 位'), { status: 400 });
        const credentials = hashPassword(password);
        const user = {
          id: `u_${crypto.randomBytes(6).toString('hex')}`,
          username,
          name,
          role,
          active: true,
          passwordHash: credentials.passwordHash,
          passwordSalt: credentials.passwordSalt,
          createdAt: nowISO(),
          updatedAt: nowISO(),
          lastLoginAt: '',
        };
        next.users.push(user);
        targetId = user.id;
        targetNo = username;
        message = `新增成员 ${name}（${username}）`;
      } else if (type === 'user.update') {
        const target = next.users.find((u) => u.id === payload.id);
        if (!target) throw Object.assign(new Error('成员不存在'), { status: 404 });
        const input = payload.input || {};
        if (input.name !== undefined) target.name = String(input.name).trim().slice(0, 60) || target.name;
        if (ROLE_KEYS.includes(input.role)) target.role = input.role;
        else if (input.role === 'member') target.role = 'sales';
        if (typeof input.active === 'boolean') target.active = input.active;
        if (target.active === false && target.role === 'admin') {
          const activeAdmins = next.users.filter((u) => u.active && u.role === 'admin');
          if (activeAdmins.length <= 1) throw Object.assign(new Error('至少保留一个启用状态的管理员'), { status: 400 });
        }
        if (target.id === auth.user.id && target.active === false) throw Object.assign(new Error('不能停用自己的账号'), { status: 400 });
        target.updatedAt = nowISO();
        targetId = target.id;
        targetNo = target.username;
        message = `修改成员 ${target.name} 的资料/权限`;
      } else if (type === 'user.resetPassword') {
        const target = next.users.find((u) => u.id === payload.id);
        if (!target) throw Object.assign(new Error('成员不存在'), { status: 404 });
        const password = String(payload.password || '');
        if (password.length < 8) throw Object.assign(new Error('新密码至少 8 位'), { status: 400 });
        const credentials = hashPassword(password);
        target.passwordHash = credentials.passwordHash;
        target.passwordSalt = credentials.passwordSalt;
        target.updatedAt = nowISO();
        for (const [token, session] of sessions) {
          if (session.userId === target.id && token !== auth.token) sessions.delete(token);
        }
        targetId = target.id;
        targetNo = target.username;
        message = `重置成员 ${target.name} 的密码`;
      } else {
        throw Object.assign(new Error(`未知操作：${type}`), { status: 400 });
      }
      appendAudit(next, auth.user, type, 'user', targetId, targetNo, message);
      await persist(next);
      return currentState;
    });
    sendJson(res, 200, { ok: true, state: publicState(saved, auth.user), revision: saved.revision });
  } catch (error) {
    sendJson(res, error.status || 500, { ok: false, error: error.message || '操作失败', code: error.code || '', credit: error.credit || null });
  }
}

async function handleChangePassword(req, res) {
  const auth = requireAuth(req);
  checkCsrf(req, auth);
  const body = await readJson(req);
  if (!verifyPassword(String(body.oldPassword || ''), auth.user)) {
    return sendJson(res, 400, { ok: false, error: '当前密码不正确' });
  }
  const nextPassword = String(body.newPassword || '');
  if (nextPassword.length < 8) return sendJson(res, 400, { ok: false, error: '新密码至少 8 位' });
  await serialized(async () => {
    const next = clone(currentState);
    const user = next.users.find((u) => u.id === auth.user.id);
    const credentials = hashPassword(nextPassword);
    user.passwordHash = credentials.passwordHash;
    user.passwordSalt = credentials.passwordSalt;
    user.updatedAt = nowISO();
    for (const [token, session] of sessions) {
      if (session.userId === user.id && token !== auth.token) sessions.delete(token);
    }
    appendAudit(next, user, 'auth.password', 'user', user.id, user.username, `${user.name} 修改了自己的密码`);
    await persist(next);
  });
  sendJson(res, 200, { ok: true, message: '密码已修改，下次登录请使用新密码' });
}

/** v2.87：报表数据改由服务端算（登录不必再为报表下发全量单据） */
﻿/**
 * v2.88：收款/包裹/退货的服务端分页（第 2 步 bootstrap 的前置件）。
 * 先沿用内存数组计算并只返回当页；前端切过来后，登录就不必再带这三类单据。
 */
/**
 * v2.88/v2.89：收款/包裹/退货/退款/地址组的服务端分页（登录瘦身第 2 步）。
 * 先在内存里算好当页（v2.88 起），前端切过来后，登录就不必再带这几类单据。
 * 每个 kind 提供：source（原始集合）/ row（对外行）/ search（关键词文本）/
 * key（排序）/ match（状态、客户、金额、日期等条件）/ stats（页面顶部统计）。
 */
function buildListContext() {
  const salesById = new Map((currentState.sales || []).map((s) => [s.id, s]));
  let groups = null;
  return {
    salesById,
    addressGroups() {
      if (!groups) groups = packageAddressGroups(currentState);
      return groups;
    },
    balanceTotals() {
      // 客户余额按 revision 缓存（与登录精简状态共用同一份）
      const snap = balanceSnapshot();
      return { prepaid: snap.prepaid, owed: snap.owed };
    },
  };
}

function sumBy(list, fn) {
  return round2(list.reduce((sum, item) => sum + Number(fn(item) || 0), 0));
}

function receiptListRow(r) {
  const allocated = sumBy(r.allocations || [], (a) => a.amount);
  const refunded = sumBy(r.refunds || [], (x) => x.amount);
  const remaining = Math.max(0, round2(Number(r.amount || 0) - allocated - refunded));
  const status = r.cancelledAt ? 'cancelled' : (r.refunds || []).length ? 'refunded' : remaining > 0 ? 'remaining' : 'allocated';
  return {
    id: r.id, no: r.no, date: r.date, customerId: r.customerId || '', customerName: r.customerName || '',
    method: r.method || '', amount: Number(r.amount) || 0,
    allocated, refunded, remaining, status, cancelled: Boolean(r.cancelledAt),
    reversedAt: r.reversedAt || '', reversalReason: r.reversalReason || '',
    refundCount: (r.refunds || []).length, createdBy: r.createdBy || '', note: r.note || '', createdAt: r.createdAt || '',
  };
}

function packageListRow(p, ctx) {
  const sale = ctx.salesById.get(p.salesOrderId);
  const line = (sale?.lines || []).find((l) => l.id === p.orderItemId);
  const supplier = (currentState.suppliers || []).find((s) => s.id === p.supplierId);
  const purchase = (currentState.purchases || []).find((po) => po.salesId === p.salesOrderId && po.supplierId === p.supplierId && po.status !== 'cancelled');
  return {
    id: p.id, no: p.no, salesOrderId: p.salesOrderId || '', salesNo: sale?.no || '',
    supplierId: p.supplierId || '', supplierName: supplier?.name || '',
    purchaseNo: purchase?.no || '', fulfillmentNo: p.fulfillmentNo || '',
    customerId: sale?.customerId || '', customerName: sale?.customerName || '',
    orderGroupNo: sale?.orderGroupNo || '', itemName: line?.name || '',
    qty: Number(p.qty) || 0, status: p.status || 'pending',
    receiver: p.receiver || '', phone: p.phone || '', region: p.region || '', address: p.address || '',
    expressCompany: p.expressCompany || '', expressNo: p.expressNo || '',
    exceptionReason: p.exceptionReason || '',
    createdAt: p.createdAt || '', shippedAt: p.shippedAt || '',
    date: (p.shippedAt || p.createdAt || '').slice(0, 10),
  };
}

function returnListRow(r, ctx) {
  const sale = ctx.salesById.get(r.originalSaleId);
  const items = (r.items || []).map((i) => ({
    code: i.code || '', name: i.name || '', qty: Number(i.qty) || 0,
    unitPrice: Number(i.unitPrice) || 0, amount: Number(i.amount) || 0,
  }));
  const onlyFreight = !items.length || items.every((i) => !i.qty);
  const type = onlyFreight ? 'freight' : sale?.status === 'returned' ? 'full' : 'partial';
  return {
    id: r.id, no: r.no, date: r.date, at: r.at || '',
    originalSaleId: r.originalSaleId || '', originalSaleNo: r.originalSaleNo || '',
    customerId: r.customerId || '', customerName: r.customerName || '',
    amount: Number(r.amount) || 0, by: r.by || '', type,
    freight: Number(r.freight) || 0, reason: r.reason || '',
    refundNo: r.refundNo || '', refundShortfall: Number(r.refundShortfall) || 0, items,
    saleStatus: sale?.status || '', saleContact: sale?.contact || '',
  };
}

/** 退款流水：收款单里的历史退款 + 新的现金退款（refundPayouts） */
function refundListRows() {
  const rows = [];
  for (const r of currentState.receipts || []) {
    for (const x of r.refunds || []) {
      rows.push({
        id: x.id, no: x.no || '', date: x.date || '', at: x.at || '',
        customerId: x.customerId || r.customerId || '', customerName: r.customerName || '',
        amount: Number(x.amount) || 0, method: x.method || '',
        receiptId: r.id, receiptNo: r.no, saleNo: x.saleNo || '',
        note: x.note || '', by: x.by || '', source: 'receipt',
      });
    }
  }
  for (const x of currentState.refundPayouts || []) {
    rows.push({
      id: x.id, no: x.no || '', date: x.date || '', at: x.at || '',
      customerId: x.customerId || '', customerName: x.customerName || '',
      amount: Number(x.amount) || 0, method: x.method || '',
      receiptId: '', receiptNo: '现金退款', saleNo: x.saleNo || '',
      note: x.note || '', by: x.by || '', source: 'payout',
    });
  }
  return rows;
}

function listDateMatch(row, params) {
  if (params.from && String(row.date || '') < params.from) return false;
  if (params.to && String(row.date || '') > params.to) return false;
  return true;
}

function listAmountMatch(row, params, value = row.amount) {
  if (params.min !== null && params.min !== '' && Number(value) < Number(params.min)) return false;
  if (params.max !== null && params.max !== '' && Number(value) > Number(params.max)) return false;
  return true;
}

const LIST_KINDS = {
  receipts: (ctx) => ({
    source: () => currentState.receipts || [],
    row: (r) => receiptListRow(r),
    key: (row) => [row.date, row.createdAt],
    search: (row) => `${row.no} ${row.customerName} ${row.note} ${row.method}`.toLowerCase(),
    match: (row, params) => {
      if (params.method && params.method !== 'all' && row.method !== params.method) return false;
      if (params.customer && params.customer !== 'all' && row.customerId !== params.customer) return false;
      if (params.status && params.status !== 'all' && row.status !== params.status) return false;
      if (!listDateMatch(row, params)) return false;
      return listAmountMatch(row, params);
    },
    stats: () => {
      const active = (currentState.receipts || []).filter((r) => !r.cancelledAt).map((r) => receiptListRow(r));
      const { prepaid, owed } = ctx.balanceTotals();
      return {
        count: active.length,
        total: sumBy(active, (r) => r.amount),
        unallocated: sumBy(active, (r) => r.remaining),
        prepaid,
        owed,
      };
    },
  }),
  packages: (ctx) => ({
    source: () => currentState.packages || [],
    row: (p) => packageListRow(p, ctx),
    key: (row) => [row.createdAt, row.no],
    search: (row) => `${row.no} ${row.receiver} ${row.phone} ${row.region} ${row.address} ${row.salesNo} ${row.purchaseNo} ${row.fulfillmentNo} ${row.supplierName} ${row.customerName} ${row.itemName}`.toLowerCase(),
    match: (row, params) => {
      if (params.status && params.status !== 'all' && row.status !== params.status) return false;
      if (params.customer && params.customer !== 'all' && row.customerId !== params.customer) return false;
      if (params.express) {
        if (params.express === 'none') {
          if (String(row.expressCompany || '').trim()) return false;
        } else if (!String(row.expressCompany || '').includes(params.express)) return false;
      }
      if (params.linked) {
        const hasSale = Boolean(row.salesNo);
        if (params.linked === 'yes' && !hasSale) return false;
        if (params.linked === 'no' && hasSale) return false;
      }
      if (params.issue && params.issue !== 'all') {
        const today = dateISO();
        if (params.issue === 'overdue_pending' && (row.status !== 'pending' || ageDays(row.date, today) < 1)) return false;
        if (params.issue === 'overdue_shipped' && (row.status !== 'shipped' || ageDays(row.date, today) < 7)) return false;
        if (params.issue === 'no_tracking' && (row.status !== 'shipped' || String(row.expressNo || '').trim())) return false;
        if (params.issue === 'bad_address' && row.receiver && row.phone && row.address) return false;
      }
      return listDateMatch(row, params);
    },
    stats: () => {
      const list = currentState.packages || [];
      const count = (status) => list.filter((p) => p.status === status).length;
      const today = dateISO();
      return {
        total: list.length,
        pending: count('pending'), shipped: count('shipped'), signed: count('signed'),
        exception: count('exception'), void: count('void'),
        shippedToday: list.filter((p) => p.shippedAt && dateISO(p.shippedAt) === today).length,
        groups: ctx.addressGroups().length,
      };
    },
  }),
  returnOrders: (ctx) => ({
    source: () => currentState.returnOrders || [],
    row: (r) => returnListRow(r, ctx),
    key: (row) => [row.date, row.at],
    search: (row) => `${row.no} ${row.originalSaleNo} ${row.customerName} ${row.items.map((i) => i.name).join(' ')}`.toLowerCase(),
    match: (row, params) => {
      if (params.type && params.type !== 'all' && row.type !== params.type) return false;
      if (params.customer && params.customer !== 'all' && row.customerId !== params.customer) return false;
      if (!listDateMatch(row, params)) return false;
      return listAmountMatch(row, params, Math.abs(row.amount));
    },
    stats: () => {
      const list = currentState.returnOrders || [];
      const typeRows = list.map((r) => returnListRow(r, ctx));
      return {
        count: list.length,
        amount: sumBy(list, (r) => -Number(r.amount || 0)),
        full: typeRows.filter((r) => r.type === 'full').length,
        partial: typeRows.filter((r) => r.type === 'partial').length,
        freight: typeRows.filter((r) => r.type === 'freight').length,
      };
    },
  }),
  refunds: (ctx) => ({
    source: () => refundListRows(),
    row: (x) => x,
    key: (row) => [row.date, row.at],
    search: (row) => `${row.no} ${row.customerName} ${row.note} ${row.saleNo} ${row.receiptNo}`.toLowerCase(),
    match: (row, params) => {
      if (params.method && params.method !== 'all' && row.method !== params.method) return false;
      if (params.source && params.source !== 'all' && row.source !== params.source) return false;
      if (!listDateMatch(row, params)) return false;
      return listAmountMatch(row, params);
    },
    stats: () => {
      const list = refundListRows();
      return { count: list.length, total: sumBy(list, (x) => x.amount) };
    },
  }),
  addressGroups: (ctx) => ({
    source: () => ctx.addressGroups(),
    row: (g) => ({
      key: g.key, receiver: g.receiver || '', phone: g.phone || '', region: g.region || '',
      address: g.address || '', status: g.status || '', packages: (g.packages || []).length,
      qty: Number(g.qty) || 0, createdAt: g.packages?.[0]?.createdAt || '',
    }),
    key: (row) => [row.createdAt, row.receiver],
    search: (row) => `${row.receiver} ${row.phone} ${row.region} ${row.address}`.toLowerCase(),
    match: (row, params) => !params.status || params.status === 'all' || row.status === params.status,
    stats: () => ({ groups: ctx.addressGroups().length }),
  }),
};

function handleListPage(req, res, url) {
  requireAuth(req);
  const qp = url.searchParams;
  // 转成普通对象：各 kind 的 match 直接读 params.xxx（URLSearchParams 只能用 get）
  const params = {
    status: String(qp.get('status') || ''),
    method: String(qp.get('method') || ''),
    type: String(qp.get('type') || ''),
    customer: String(qp.get('customer') || ''),
    source: String(qp.get('source') || ''),
    express: String(qp.get('express') || ''),
    linked: String(qp.get('linked') || ''),
    issue: String(qp.get('issue') || ''),
    from: String(qp.get('from') || ''),
    to: String(qp.get('to') || ''),
    min: qp.get('min'),
    max: qp.get('max'),
  };
  const kind = String(qp.get('kind') || '');
  const builder = LIST_KINDS[kind];
  if (!builder) return sendJson(res, 400, { ok: false, error: '不支持的列表类型' });
  const ctx = buildListContext();
  const spec = builder(ctx);
  const size = Math.min(500, Math.max(1, Number(qp.get('size')) || 50));
  const q = String(qp.get('q') || '').trim().toLowerCase();
  const tokens = q ? q.split(/[\s,，;；、|]+/).filter(Boolean).slice(0, 6) : [];
  let rows = spec.source().map((item) => spec.row(item));
  if (tokens.length) {
    rows = rows.filter((row) => {
      const hay = spec.search(row);
      // 关键词之间是「或」：宽表/包裹/收款这些列表一次粘多个单号也能一起出来
      return tokens.some((token) => hay.includes(token));
    });
  }
  rows = rows.filter((row) => spec.match(row, params));
  rows.sort((a, b) => String(spec.key(b).join('')).localeCompare(String(spec.key(a).join(''))));
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Number(qp.get('page')) || 1), pages);
  const slice = rows.slice((page - 1) * size, page * size);
  sendJson(res, 200, { ok: true, kind, total, page, size, pages, stats: spec.stats ? spec.stats() : null, rows: slice });
}

function ageDays(dateText, today) {
  if (!dateText) return 0;
  const diff = (new Date(`${today}T00:00:00Z`) - new Date(`${dateText}T00:00:00Z`)) / 86400000;
  return Math.max(0, Math.floor(diff));
}
function addDaysDate(dateText, days) {
  if (!dateText) return '';
  return new Date(new Date(`${dateText}T00:00:00Z`).getTime() + Math.max(0, Number(days) || 0) * 86400000).toISOString().slice(0, 10);
}
function agingBucket(days) {
  if (days <= 30) return '0-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '90+';
}
function buildReceivableRows(today) {
  const balances = customerBalances(currentState);
  const rows = [];
  for (const item of balances) {
    let owed = round2(Math.max(0, -Number(item.balance || 0)));
    if (owed <= 0.005) continue;
    const customer = (currentState.customers || []).find((c) => c.id === item.customerId);
    const sales = (currentState.sales || [])
      .filter((s) => s.customerId === item.customerId && !['cancelled', 'returned'].includes(s.status))
      .sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
    for (const sale of sales) {
      if (owed <= 0.005) break;
      const net = Number(sale.netAmount ?? sale.totalAmount ?? 0);
      const unpaid = round2(Math.max(0, net - Number(sale.received || 0)));
      if (unpaid <= 0.005) continue;
      const amount = round2(Math.min(owed, unpaid));
      const dueDate = addDaysDate(sale.date, customer?.creditDays || 0);
      const days = ageDays(dueDate, today);
      rows.push({ id: sale.id, no: sale.no, party: sale.customerName || item.name || '', date: dueDate, amount, days, bucket: agingBucket(days), hash: `#/sales/${sale.id}` });
      owed = round2(owed - amount);
    }
  }
  return rows;
}

function handleAging(req, res) {
  requireAuth(req);
  const today = dateISO();
  const receivableRows = buildReceivableRows(today);
  const payableRows = [];
  for (const po of currentState.purchases || []) {
    if (po.status === 'cancelled') continue;
    const unpaid = round2(Math.max(0, Number(po.totalAmount || 0) - Number(po.paid || 0)));
    if (unpaid <= 0.005) continue;
    const days = ageDays(po.date, today);
    payableRows.push({ id: po.id, no: po.no, party: po.supplierName || '', date: po.date, amount: unpaid, days, bucket: agingBucket(days), hash: `#/purchases/${po.id}` });
  }
  const summarize = (rows) => {
    const buckets = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
    for (const row of rows) buckets[row.bucket] = round2(buckets[row.bucket] + row.amount);
    return { total: round2(rows.reduce((sum, row) => sum + row.amount, 0)), buckets, rows: rows.sort((a, b) => b.days - a.days) };
  };
  sendJson(res, 200, { ok: true, today, receivable: summarize(receivableRows), payable: summarize(payableRows) });
}

function handleReceiptAllocations(req, res, url) {
  requireAuth(req);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const size = Math.min(100, Math.max(10, Number(url.searchParams.get('size')) || 50));
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
  const customer = String(url.searchParams.get('customer') || 'all');
  const from = String(url.searchParams.get('from') || '');
  const to = String(url.searchParams.get('to') || '');
  const rows = [];
  for (const alloc of currentState.receiptAllocations || []) {
    if (alloc.receiptCancelledAt) continue;
    if (customer !== 'all' && alloc.customerId !== customer) continue;
    if (from && alloc.receiptDate < from) continue;
    if (to && alloc.receiptDate > to) continue;
    const hay = `${alloc.receiptNo} ${alloc.customerName} ${alloc.saleNo} ${alloc.operator}`.toLowerCase();
    if (q && !hay.includes(q)) continue;
    rows.push({
      id: alloc.id, receiptId: alloc.receiptId, receiptNo: alloc.receiptNo, receiptDate: alloc.receiptDate,
      customerId: alloc.customerId, customerName: alloc.customerName,
      saleId: alloc.saleId, saleNo: alloc.saleNo, saleDate: alloc.saleDate,
      amount: Number(alloc.amount || 0), method: alloc.method, operator: alloc.operator, at: alloc.at,
    });
  }
  rows.sort((a, b) => String(b.receiptDate + b.at).localeCompare(String(a.receiptDate + a.at)));
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * size, current * size);
  const amount = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  sendJson(res, 200, { ok: true, total, page: current, size, pages, amount, rows: pageRows });
}

function csvText(headers, rows) {
  const esc = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
  return '\ufeff' + [headers, ...rows].map((row) => row.map(esc).join(',')).join('\r\n');
}

function sendCsv(res, filename, headers, rows) {
  const body = Buffer.from(csvText(headers, rows));
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function handleReceiptExport(req, res, url) {
  requireAuth(req);
  const kind = String(url.searchParams.get('kind') || 'receipts');
  if (kind === 'receipts') {
    const rows = (currentState.receipts || []).map((r) => {
      const allocated = round2((r.allocations || []).reduce((s, a) => s + Number(a.amount || 0), 0));
      const refunded = round2((r.refunds || []).reduce((s, x) => s + Number(x.amount || 0), 0));
      return [r.no, r.date, r.customerName, r.method, r.amount, allocated, refunded, round2(Math.max(0, Number(r.amount || 0) - allocated - refunded)), r.cancelledAt ? (r.reversedAt ? '已冲正' : '已作废') : '有效', r.note || ''];
    });
    return sendCsv(res, '收款记录.csv', ['收款单号', '日期', '客户', '方式', '金额', '已核销', '退款', '预收余额', '状态', '备注'], rows);
  }
  if (kind === 'allocations') {
    const rows = (currentState.receiptAllocations || []).map((a) => [a.receiptNo, a.receiptDate, a.customerName, a.saleNo, a.saleDate, a.amount, a.operator, a.receiptCancelledAt ? '已作废' : '有效']);
    return sendCsv(res, '核销记录.csv', ['收款单号', '收款日期', '客户', '销售单号', '销售日期', '核销金额', '操作人', '状态'], rows);
  }
  if (kind === 'summary') {
    const map = new Map();
    for (const r of currentState.receipts || []) {
      if (r.cancelledAt) continue;
      const key = r.customerId || r.customerName;
      if (!map.has(key)) map.set(key, { name: r.customerName, count: 0, total: 0, allocated: 0, refunded: 0 });
      const g = map.get(key); const allocated = (r.allocations || []).reduce((s, a) => s + Number(a.amount || 0), 0); const refunded = (r.refunds || []).reduce((s, x) => s + Number(x.amount || 0), 0);
      g.count += 1; g.total += Number(r.amount || 0); g.allocated += allocated; g.refunded += refunded;
    }
    const rows = [...map.values()].map((g) => [g.name, g.count, round2(g.total), round2(g.allocated), round2(g.refunded), round2(Math.max(0, g.total - g.allocated - g.refunded))]);
    return sendCsv(res, '客户收款汇总.csv', ['客户', '收款笔数', '收款合计', '已核销', '退款', '预收余额'], rows);
  }
  if (kind === 'refunds') {
    const rows = [];
    for (const r of currentState.receipts || []) for (const x of r.refunds || []) rows.push([x.no, x.date, r.customerName, r.no, x.amount, x.method, x.note || '']);
    for (const x of currentState.refundPayouts || []) rows.push([x.no || '', x.date || '', x.customerName || '', '', x.amount, x.method || '', x.note || '']);
    return sendCsv(res, '退款记录.csv', ['退款单号', '日期', '客户', '原收款单', '退款金额', '方式', '备注'], rows);
  }
  return sendJson(res, 400, { ok: false, error: '不支持的导出类型' });
}

function handleReceiptAnomalies(req, res) {
  requireAuth(req);
  const rows = [];
  const seenNo = new Map();
  const saleIds = new Set((currentState.sales || []).map((s) => s.id));
  for (const receipt of currentState.receipts || []) {
    if (receipt.cancelledAt) continue;
    if (!receipt.no) rows.push({ type: '缺单号', level: 'danger', receiptId: receipt.id, receiptNo: '（空）', detail: '收款单没有单号' });
    seenNo.set(receipt.no, (seenNo.get(receipt.no) || 0) + 1);
    if (!(Number(receipt.amount) > 0)) rows.push({ type: '金额异常', level: 'danger', receiptId: receipt.id, receiptNo: receipt.no, detail: '收款金额 ' + receipt.amount });
    const allocated = round2((receipt.allocations || []).reduce((sum, a) => sum + Number(a.amount || 0), 0));
    const refunded = round2((receipt.refunds || []).reduce((sum, x) => sum + Number(x.amount || 0), 0));
    if (allocated + refunded > Number(receipt.amount || 0) + 0.005) rows.push({ type: '核销超收款', level: 'danger', receiptId: receipt.id, receiptNo: receipt.no, detail: '收款 ' + receipt.amount + '，核销 ' + allocated + '，退款 ' + refunded });
    if (refunded > Number(receipt.amount || 0) + 0.005) rows.push({ type: '退款超收款', level: 'danger', receiptId: receipt.id, receiptNo: receipt.no, detail: '收款 ' + receipt.amount + '，退款 ' + refunded });
    for (const alloc of receipt.allocations || []) {
      if (!saleIds.has(alloc.saleId)) rows.push({ type: '核销孤儿', level: 'danger', receiptId: receipt.id, receiptNo: receipt.no, saleNo: alloc.saleNo || '', detail: '核销到不存在的销售单 ' + (alloc.saleNo || alloc.saleId) });
      if (!(Number(alloc.amount) > 0)) rows.push({ type: '核销金额异常', level: 'danger', receiptId: receipt.id, receiptNo: receipt.no, saleNo: alloc.saleNo || '', detail: '核销金额 ' + alloc.amount });
    }
  }
  for (const [no, count] of seenNo) if (no && count > 1) rows.push({ type: '重复单号', level: 'warn', receiptNo: no, detail: '有效收款单号出现 ' + count + ' 次' });
  sendJson(res, 200, { ok: true, total: rows.length, rows });
}

function handleReceiptSummary(req, res) {
  requireAuth(req);
  const groups = new Map();
  const ensure = (customerId, customerName) => {
    const key = customerId || customerName || 'unknown';
    if (!groups.has(key)) groups.set(key, { customerId: customerId || '', customerName: customerName || '未命名客户', count: 0, total: 0, allocated: 0, refunded: 0, receipts: [], salesTotal: 0, salesReceived: 0, salesUnpaid: 0, orders: [] });
    return groups.get(key);
  };
  for (const receipt of currentState.receipts || []) {
    if (receipt.cancelledAt) continue;
    const group = ensure(receipt.customerId, receipt.customerName);
    const allocated = round2((receipt.allocations || []).reduce((sum, a) => sum + Number(a.amount || 0), 0));
    const refunded = round2((receipt.refunds || []).reduce((sum, x) => sum + Number(x.amount || 0), 0));
    group.count += 1;
    group.total = round2(group.total + Number(receipt.amount || 0));
    group.allocated = round2(group.allocated + allocated);
    group.refunded = round2(group.refunded + refunded);
    group.receipts.push({
      id: receipt.id, no: receipt.no, date: receipt.date, method: receipt.method,
      amount: Number(receipt.amount || 0), allocated, refunded,
      remaining: round2(Math.max(0, Number(receipt.amount || 0) - allocated - refunded)),
      note: receipt.note || '',
      allocations: (receipt.allocations || []).map((a) => {
        const sale = (currentState.sales || []).find((s) => s.id === a.saleId);
        return { saleId: a.saleId || '', saleNo: a.saleNo || sale?.no || '', date: sale?.date || '', amount: Number(a.amount || 0) };
      }),
    });
  }
  for (const sale of currentState.sales || []) {
    if (sale.status === 'cancelled' || sale.status === 'returned') continue;
    const group = ensure(sale.customerId, sale.customerName);
    const net = round2(Number(sale.netAmount ?? sale.totalAmount ?? 0));
    const received = round2(Number(sale.received || 0));
    group.salesTotal = round2(group.salesTotal + net);
    group.salesReceived = round2(group.salesReceived + received);
    group.salesUnpaid = round2(group.salesUnpaid + Math.max(0, net - received));
    group.orders.push({ id: sale.id, no: sale.no, date: sale.date, total: net, received, unpaid: round2(Math.max(0, net - received)), status: sale.status });
  }
  const customers = [...groups.values()].map((g) => ({ ...g, prepaid: round2(Math.max(0, g.total - g.allocated - g.refunded)) }))
    .sort((a, b) => b.total - a.total || a.customerName.localeCompare(b.customerName, 'zh-CN'));
  sendJson(res, 200, { ok: true, customers });
}

function handleNotifications(req, res) {
  const auth = requireAuth(req);
  const user = auth.user;
  const showAll = new URL(req.url, 'http://localhost').searchParams.get('all') === '1';
  const today = dateISO();
  const list = [];
  const staleReady = (currentState.sales || []).filter((s) => ['processing', 'partial'].includes(s.status) && ageDays(s.date, today) >= 1);
  if (staleReady.length) list.push({ type: 'ship', level: 'warn', title: `${staleReady.length} 张订单待发货超过 1 天`, detail: staleReady.slice(0, 3).map((s) => s.no).join('、'), hash: '#/sales?tab=processing' });
  const stalePkgs = (currentState.packages || []).filter((p) => p.status === 'shipped' && p.shippedAt && ageDays(p.shippedAt.slice(0, 10), today) >= 7);
  if (stalePkgs.length) list.push({ type: 'logistics', level: 'danger', title: `${stalePkgs.length} 个包裹发出 7 天未签收`, detail: stalePkgs.slice(0, 3).map((p) => p.trackingNo || p.no).join('、'), hash: '#/packages' });
  const pendingPurchaseReturns = (currentState.purchases || []).flatMap((p) => (p.returns || []).filter((r) => (r.status || 'approved') === 'pending').map((r) => ({ po: p, r })));
  if (roleOf(user) === 'admin' && pendingPurchaseReturns.length) {
    list.unshift({ type: 'purchase-return', level: 'warn', title: `${pendingPurchaseReturns.length} 张采购退货待审批`, detail: pendingPurchaseReturns.slice(0, 3).map(({ r }) => r.no).join('、'), hash: '#/purchase-returns?status=pending' });
  }
  const resultReturns = (currentState.purchases || []).flatMap((p) => (p.returns || [])
    .filter((r) => r.byId === user.id && ['approved', 'rejected'].includes(r.status))
    .map((r) => ({ po: p, r })))
    .filter(({ r }) => {
      const at = r.approvedAt || r.rejectedAt || r.updatedAt || '';
      return !at || (Date.now() - new Date(at).getTime()) <= 90 * 86400000;
    })
    .sort((a, b) => String(b.r.approvedAt || b.r.rejectedAt).localeCompare(String(a.r.approvedAt || a.r.rejectedAt)));
  for (const { po, r } of resultReturns) {
    const read = (r.resultReadBy || []).includes(user.id);
    if (!showAll && read) continue;
    list.push({
      type: 'purchase-return-result',
      level: r.status === 'rejected' ? 'danger' : 'info',
      title: r.status === 'rejected' ? `采购退货 ${r.no} 被驳回` : `采购退货 ${r.no} 已通过`,
      detail: `${po.no} · ${r.reason || '采购退货'}${r.rejectReason ? ` · 原因：${r.rejectReason}` : (r.approvalNote ? ` · 意见：${r.approvalNote}` : '')}`,
      hash: '#/purchase-returns',
      read,
      at: r.approvedAt || r.rejectedAt || r.updatedAt || '',
      purchaseId: po.id,
      returnId: r.id,
    });
  }
  const auditPending = (currentState.sales || []).filter((s) => s.auditStatus === 'pending');
  if (auditPending.length) list.push({ type: 'audit', level: 'warn', title: `${auditPending.length} 张订单待审核`, detail: auditPending.slice(0, 3).map((s) => s.no).join('、'), hash: '#/sales?tab=audit' });
  const overdue = buildReceivableRows(today).filter((row) => row.days > 30);
  if (overdue.length) list.push({ type: 'ar', level: 'danger', title: `${overdue.length} 张订单逾期超过 30 天`, detail: overdue.slice(0, 3).map((row) => row.no).join('、'), hash: '#/reports' });
  const unpaidPo = (currentState.purchases || []).filter((p) => p.status !== 'cancelled'
    && Number(p.totalAmount || 0) - Number(p.paid || 0) > 0.005 && ageDays(p.date, today) > 30);
  if (unpaidPo.length) list.push({ type: 'ap', level: 'warn', title: `${unpaidPo.length} 张采购单欠供应商超过 30 天`, detail: unpaidPo.slice(0, 3).map((p) => p.no).join('、'), hash: '#/purchases?tab=unpaid' });
  const overdueReceipt = (currentState.purchases || []).filter((p) => p.status !== 'cancelled' && p.status !== 'received'
    && p.expectedDate && p.expectedDate < today);
  if (overdueReceipt.length) list.push({ type: 'eta', level: 'danger', title: `${overdueReceipt.length} 张采购单超过预计到货日`, detail: overdueReceipt.slice(0, 3).map((p) => `${p.no}（${p.expectedDate}）`).join('、'), hash: '#/purchases' });
  const unread = list.filter((n) => !n.read).length;
  sendJson(res, 200, { ok: true, count: unread, notifications: list.slice(0, showAll ? 100 : 8) });
}


function handleCashflow(req, res) {
  requireAuth(req);
  const today = dateISO();
  const bucketOf = (dueDate) => {
    if (!dueDate) return '7天内';
    const days = Math.ceil((new Date(`${dueDate}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
    if (days <= 7) return '7天内';
    if (days <= 15) return '8-15天';
    if (days <= 30) return '16-30天';
    if (days <= 60) return '31-60天';
    return '60天以上';
  };
  const addDays = (date, days) => {
    if (!date) return today;
    return new Date(new Date(`${date}T00:00:00Z`).getTime() + Math.max(0, Number(days) || 0) * 86400000).toISOString().slice(0, 10);
  };
  const inflow = [];
  const outflow = [];
  for (const row of buildReceivableRows(today)) {
    inflow.push({ no: row.no, party: row.party, dueDate: row.date, amount: row.amount, bucket: bucketOf(row.date) });
  }
  for (const po of currentState.purchases || []) {
    if (po.status === 'cancelled') continue;
    const amount = round2(Math.max(0, Number(po.totalAmount || 0) - Number(po.paid || 0)));
    if (amount <= 0.005) continue;
    const due = po.expectedDate || addDays(po.date, 0);
    outflow.push({ no: po.no, party: po.supplierName || '', dueDate: due, amount, bucket: bucketOf(due) });
  }
  const buckets = ['7天内', '8-15天', '16-30天', '31-60天', '60天以上'].map((label) => ({
    label,
    inflow: round2(inflow.filter((x) => x.bucket === label).reduce((s, x) => s + x.amount, 0)),
    outflow: round2(outflow.filter((x) => x.bucket === label).reduce((s, x) => s + x.amount, 0)),
  }));
  const sum = (arr) => round2(arr.reduce((s, x) => s + x.amount, 0));
  sendJson(res, 200, {
    ok: true, today, buckets,
    totals: { inflow: sum(inflow), outflow: sum(outflow), net: round2(sum(inflow) - sum(outflow)) },
    inflow: inflow.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 50),
    outflow: outflow.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 50),
  });
}

function handleReport(req, res, url) {
  requireAuth(req);
  const from = String(url.searchParams.get('from') || '').slice(0, 10);
  const to = String(url.searchParams.get('to') || '').slice(0, 10);
  if (!from || !to) return sendJson(res, 422, { ok: false, error: '请提供报表起止日期' });
  const stats = periodStats(currentState, from, to);
  const statusCounts = {};
  for (const sale of currentState.sales || []) statusCounts[sale.status] = (statusCounts[sale.status] || 0) + 1;
  const creditOverrides = (currentState.sales || [])
    .filter((sale) => sale.creditOverride && sale.creditOverride.at)
    .map((sale) => ({ saleId: sale.id, saleNo: sale.no, customerName: sale.customerName, date: sale.date, override: sale.creditOverride }))
    .sort((a, b) => String(b.override.at).localeCompare(String(a.override.at)))
    .slice(0, 100);
  sendJson(res, 200, { ok: true, from, to, stats, statusCounts, creditOverrides });
}
/* ============================================================
   v2.91（登录瘦身第 3/4 步）：登录只发基础资料；单据详情按需取
   ============================================================ */
const DOC_KINDS = ['sales', 'purchases', 'receipts', 'packages', 'returnOrders'];

let balanceSnapshotCache = { revision: -1, balances: {}, prepaid: 0, owed: 0 };
function balanceSnapshot() {
  if (balanceSnapshotCache.revision !== currentState.revision) {
    const rows = customerBalances(currentState);
    const balances = {};
    let prepaid = 0;
    let owed = 0;
    for (const row of rows) {
      balances[row.customerId] = row.balance;
      prepaid += Math.max(0, row.balance);
      owed += Math.max(0, -row.balance);
    }
    balanceSnapshotCache = { revision: currentState.revision, balances, prepaid: round2(prepaid), owed: round2(owed) };
  }
  return balanceSnapshotCache;
}

let dashboardSummaryCache = { revision: -1, value: null };
function dashboardSummary() {
  if (dashboardSummaryCache.revision === currentState.revision && dashboardSummaryCache.value) return dashboardSummaryCache.value;
  // v2.91：不再用 dashboardStats（内部会再算一遍全客户余额），复用 balanceSnapshot 的结果
  const today = dateISO();
  const monthStart = `${today.slice(0, 7)}-01`;
  const month = periodStats(currentState, monthStart, today);
  const todayStats = periodStats(currentState, today, today);
  const statusCounts = {};
  for (const s of currentState.sales || []) statusCounts[s.status] = (statusCounts[s.status] || 0) + 1;
  const pendingPurchases = (currentState.purchases || []).filter((p) => ['pending', 'ordered'].includes(p.status));
  const readyToShip = (currentState.sales || []).filter((s) => s.status === 'processing');
  const auditPending = (currentState.sales || []).filter((s) => s.auditStatus === 'pending');
  const unpaidSales = (currentState.sales || []).filter((s) => !['cancelled', 'returned'].includes(s.status)
    && Number(s.netAmount ?? s.totalAmount ?? 0) - Number(s.received || 0) > 0.005);
  const unpaidPurchases = (currentState.purchases || []).filter((p) => p.status !== 'cancelled'
    && Number(p.totalAmount || 0) - Number(p.paid || 0) > 0.005);
  const recentSales = [...(currentState.sales || [])]
    .sort((a, b) => `${b.date}${b.createdAt}`.localeCompare(`${a.date}${a.createdAt}`))
    .slice(0, 6);
  const lightSale = (s) => ({
    id: s.id, no: s.no, date: s.date, customerId: s.customerId || '', customerName: s.customerName || '',
    status: s.status, totalAmount: s.totalAmount, received: s.received || 0, linesCount: (s.lines || []).length,
  });
  const lightPo = (p) => ({
    id: p.id, no: p.no, date: p.date, supplierName: p.supplierName || '', status: p.status,
    totalAmount: p.totalAmount, salesNo: p.salesNo || '',
  });
  const balances = balanceSnapshot();
  const value = {
    revision: currentState.revision,
    month,
    today: todayStats,
    saleStatusCounts: statusCounts,
    activeSalesCount: (currentState.sales || []).filter((s) => s.status !== 'cancelled' && s.status !== 'returned').length,
    readyToShip: readyToShip.slice(0, 3).map(lightSale),
    readyToShipCount: readyToShip.length,
    auditPending: auditPending.slice(0, 3).map(lightSale),
    auditPendingCount: auditPending.length,
    unpaidSales: unpaidSales.slice(0, 3).map(lightSale),
    unpaidSalesCount: unpaidSales.length,
    unpaidPurchases: unpaidPurchases.slice(0, 3).map(lightPo),
    unpaidPurchaseCount: unpaidPurchases.length,
    pendingPurchases: pendingPurchases.slice(0, 3).map(lightPo),
    pendingPurchaseCount: pendingPurchases.length,
    pendingPurchaseReturnCount: (currentState.purchases || []).flatMap((p) => (p.returns || []).filter((r) => (r.status || 'approved') === 'pending')).length,
    recentSales: recentSales.map(lightSale),
    balanceSummary: { prepaid: balances.prepaid, owed: balances.owed, net: round2(balances.prepaid - balances.owed) },
  };
  dashboardSummaryCache = { revision: currentState.revision, value };
  return value;
}

/** 登录/轮询下发的精简状态：基础资料 + 首页统计 + 客户余额，不含任何单据 */
function buildSlimState(viewer) {
  const balances = balanceSnapshot();
  const dashboard = dashboardSummary();
  const base = {
    version: currentState.version,
    revision: currentState.revision,
    updatedAt: currentState.updatedAt,
    settings: currentState.settings,
    users: currentState.users,
    customers: currentState.customers,
    suppliers: currentState.suppliers,
    products: currentState.products,
    audit: (currentState.audit || []).slice(-60),
    changeEvents: [],
    h5Queries: [],
    priceLocks: [],
    purchasePayments: [],
    purchaseViews: [],
    customerBalances: balances.balances,
    dashboard,
  };
  return publicState(base, viewer);
}

/** 单据及关联单据（详情弹窗要用到的其它记录） */
function relatedDocs(kind, doc) {
  if (kind === 'sales') {
    return {
      purchases: (currentState.purchases || []).filter((p) => p.salesId === doc.id),
      packages: (currentState.packages || []).filter((p) => p.salesOrderId === doc.id),
      returns: (currentState.returnOrders || []).filter((r) => r.originalSaleId === doc.id),
      // 兼容旧前端键名
      returnOrders: (currentState.returnOrders || []).filter((r) => r.originalSaleId === doc.id),
      priceLocks: (currentState.priceLocks || []).filter((l) => l.salesOrderId === doc.id),
      receipts: (currentState.receipts || []).filter((r) => (r.allocations || []).some((a) => a.saleId === doc.id) || (r.refunds || []).some((x) => x.saleId === doc.id)),
      refundPayouts: (currentState.refundPayouts || []).filter((x) => x.saleId === doc.id),
    };
  }
  if (kind === 'purchases') {
    return {
      sales: (currentState.sales || []).filter((s) => s.id === doc.salesId),
      packages: (currentState.packages || []).filter((p) => p.salesOrderId === doc.salesId),
    };
  }
  if (kind === 'packages') return { sales: (currentState.sales || []).filter((s) => s.id === doc.salesOrderId) };
  if (kind === 'returnOrders') return { sales: (currentState.sales || []).filter((s) => s.id === doc.originalSaleId) };
  return {};
}

function maskDocs(kind, docs, related, viewer) {
  const state = {
    version: currentState.version,
    users: currentState.users,
    customers: currentState.customers,
    suppliers: currentState.suppliers,
    products: currentState.products,
    [kind]: docs,
  };
  for (const [k, list] of Object.entries(related || {})) state[k] = list;
  const masked = publicState(state, viewer);
  const outRelated = {};
  for (const k of Object.keys(related || {})) outRelated[k] = masked[k] || [];
  return { docs: masked[kind] || [], related: outRelated };
}

function handleDoc(req, res, url) {
  const auth = requireAuth(req);
  const kind = String(url.searchParams.get('kind') || '');
  const id = String(url.searchParams.get('id') || '');
  if (!DOC_KINDS.includes(kind)) return sendJson(res, 400, { ok: false, error: '不支持的单据类型' });
  const doc = (currentState[kind] || []).find((x) => x.id === id);
  if (!doc) return sendJson(res, 404, { ok: false, error: '单据不存在或已被删除' });
  const related = url.searchParams.get('with') === '1' ? relatedDocs(kind, doc) : {};
  const masked = maskDocs(kind, [doc], related, auth.user);
  sendJson(res, 200, { ok: true, kind, doc: masked.docs[0] || null, related: masked.related });
}

function handleDocs(req, res, url) {
  const auth = requireAuth(req);
  const kind = String(url.searchParams.get('kind') || '');
  const ids = String(url.searchParams.get('ids') || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 300);
  if (!DOC_KINDS.includes(kind)) return sendJson(res, 400, { ok: false, error: '不支持的单据类型' });
  const set = new Set(ids);
  const docs = (currentState[kind] || []).filter((d) => set.has(d.id));
  const masked = maskDocs(kind, docs, {}, auth.user);
  sendJson(res, 200, { ok: true, kind, docs: masked.docs });
}

/** 核销/合并核销弹窗：某客户的待收销售单（轻量字段） */
function handleCustomerOpenSales(req, res, url) {
  requireAuth(req);
  const customerId = String(url.searchParams.get('customerId') || '');
  const rows = (currentState.sales || [])
    .filter((s) => s.customerId === customerId && s.status !== 'cancelled' && Number(s.totalAmount) - Number(s.received) > 0.005)
    .map((s) => ({
      id: s.id, no: s.no, date: s.date, orderGroupNo: s.orderGroupNo || '',
      totalAmount: s.totalAmount, received: s.received,
      unpaid: round2(Math.max(0, Number(s.totalAmount) - Number(s.received))),
    }))
    .sort((a, b) => `${a.date}${a.no}`.localeCompare(`${b.date}${b.no}`));
  sendJson(res, 200, { ok: true, rows });
}

async function handleState(req, res, url) {
  const auth = requireAuth(req);
  const slim = Boolean(url) && url.searchParams.get('slim') === '1';
  sendJson(res, 200, {
    ok: true,
    state: slim ? buildSlimState(auth.user) : publicState(currentState, auth.user),
    revision: currentState.revision,
    user: publicUser(auth.user),
  });
}

async function handleRevision(req, res) {
  requireAuth(req);
  const last = currentState.audit[currentState.audit.length - 1];
  sendJson(res, 200, { ok: true, revision: currentState.revision, updatedAt: currentState.updatedAt, lastUserName: last?.userName || '', lastSummary: last?.summary || '' });
}

/** v2.72（T22）：备份列表 / 立即备份 / 下载 / 恢复（管理员） */
function backupNameSafe(name) {
  return /^db-[A-Za-z0-9._-]+\.json$/.test(String(name || ''));
}

/** v2.77（T29）：数据体检——库大小、各集合条数、备份占用、磁盘余量（管理员） */
async function dirUsage(dir) {
  let bytes = 0;
  let files = 0;
  try {
    const list = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of list) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        const sub = await dirUsage(full);
        bytes += sub.bytes;
        files += sub.files;
      } else {
        const stat = await fs.stat(full).catch(() => null);
        if (stat) { bytes += stat.size; files += 1; }
      }
    }
  } catch { /* 目录不存在按 0 算 */ }
  return { bytes, files };
}

async function handleDataStats(req, res) {
  const auth = requireAuth(req);
  if (roleOf(auth.user) !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以查看数据体检' });
  const dbStat = await fs.stat(USE_SQLITE ? STORE_PATH : DB_PATH).catch(() => null);
  const backups = await dirUsage(BACKUP_DIR);
  let disk = null;
  try {
    const st = await fs.statfs(DATA_DIR);
    disk = { free: st.bavail * st.bsize, total: st.blocks * st.bsize };
  } catch { /* 旧内核没有 statfs，忽略 */ }
  const counts = {};
  for (const key of ['sales', 'purchases', 'receipts', 'packages', 'returnOrders', 'customers', 'suppliers', 'products', 'users']) {
    counts[key] = Array.isArray(currentState[key]) ? currentState[key].length : 0;
  }
  const auditCount = (currentState.audit || []).length;
  const changeEventCount = (currentState.changeEvents || []).length;
  const dbBytes = dbStat ? dbStat.size : 0;
  // 粗估：按每张销售单约 2.5KB 算还能放多少张
  const estimatedSalesCapacity = Math.max(0, Math.round((20 * 1024 * 1024 - dbBytes) / 2500));
  sendJson(res, 200, {
    ok: true,
    dbPath: USE_SQLITE ? STORE_PATH : DB_PATH,
    dbBytes,
    backups: { count: backups.files, bytes: backups.bytes },
    disk,
    counts,
    auditCount,
    changeEventCount,
    estimatedSalesCapacity,
    thresholds: { dbWarn: 10 * 1024 * 1024, dbDanger: 25 * 1024 * 1024, backupWarn: 3 * 1024 * 1024 * 1024, diskDanger: 2 * 1024 * 1024 * 1024 },
  });
}

async function handleBackupList(req, res) {
  const auth = requireAuth(req);
  if (roleOf(auth.user) !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以查看备份' });
  const files = await fs.readdir(BACKUP_DIR).catch(() => []);
  const list = [];
  for (const name of files.filter((n) => n.endsWith('.json'))) {
    const stat = await fs.stat(path.join(BACKUP_DIR, name)).catch(() => null);
    if (!stat) continue;
    list.push({ name, size: stat.size, mtime: stat.mtime.toISOString(), revision: Number((name.match(/-r(\d+)-/) || [])[1] || 0) });
  }
  list.sort((a, b) => b.mtime.localeCompare(a.mtime));
  sendJson(res, 200, { ok: true, backups: list, dataDir: DATA_DIR });
}

async function handleBackupAction(req, res) {
  const auth = requireAuth(req);
  checkCsrf(req, auth);
  if (roleOf(auth.user) !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以操作备份' });
  const body = await readJson(req);
  const action = String(body.action || '');
  if (action === 'create') {
    const file = await createBackup('manual');
    if (!file) return sendJson(res, 500, { ok: false, error: '备份失败' });
    return sendJson(res, 200, { ok: true, name: path.basename(file) });
  }
  if (action === 'restore') {
    const name = String(body.name || '');
    if (!backupNameSafe(name)) return sendJson(res, 400, { ok: false, error: '备份文件名不正确' });
    const source = path.join(BACKUP_DIR, name);
    if (!fsSync.existsSync(source)) return sendJson(res, 404, { ok: false, error: '备份文件不存在' });
    await createBackup('before-restore');
    await serialized(async () => {
      await fs.copyFile(source, DB_PATH);
      currentState = await loadState();
      appendAudit(currentState, auth.user, 'backup.restore', 'settings', '', '',
        `从备份 ${name} 恢复数据（revision ${currentState.revision}）`);
      await persist(currentState, { backup: false });
    });
    return sendJson(res, 200, { ok: true, state: publicState(currentState, auth.user), revision: currentState.revision });
  }
  return sendJson(res, 400, { ok: false, error: '不支持的备份操作' });
}

async function handleBackupDownload(req, res, url) {
  const auth = requireAuth(req);
  if (roleOf(auth.user) !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以下载备份' });
  const name = String(url.searchParams.get('name') || '');
  if (!backupNameSafe(name)) return sendJson(res, 400, { ok: false, error: '备份文件名不正确' });
  const file = path.join(BACKUP_DIR, name);
  if (!fsSync.existsSync(file)) return sendJson(res, 404, { ok: false, error: '备份文件不存在' });
  const buffer = await fs.readFile(file);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${name}"`,
    'Content-Length': buffer.length,
    'Cache-Control': 'no-store',
  });
  res.end(buffer);
}

async function handleAudit(req, res) {  requireAuth(req);
  const url = new URL(req.url, 'http://x');
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 200)));
  const entityType = url.searchParams.get('entityType') || '';
  const entityId = url.searchParams.get('entityId') || '';
  let list = auditList(currentState, limit);
  if (entityType) list = list.filter((a) => a.entityType === entityType);
  if (entityId) list = list.filter((a) => a.entityId === entityId);
  sendJson(res, 200, { ok: true, audit: list });
}

/** v2.71（T07）：H5 查询日志（管理员），按时间倒序 */
async function handleH5Queries(req, res, url) {
  const auth = requireAuth(req);
  if (roleOf(auth.user) !== 'admin') return sendJson(res, 403, { ok: false, error: '只有管理员可以查看 H5 查询日志' });
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 200)));
  const list = [...(currentState.h5Queries || [])].slice(-limit).reverse();
  sendJson(res, 200, { ok: true, queries: list });
}

/* ---------------- Excel 导入导出 ---------------- */
function sendXlsx(res, buffer, filename) {
  const fallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Content-Length': buffer.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buffer);
}

async function handleTemplate(req, res, type) {
  requireAuth(req);
  if (!TYPE_DEFS[type]) return sendJson(res, 404, { ok: false, error: '模板类型不存在' });
  const buffer = await buildTemplate(type);
  sendXlsx(res, Buffer.from(buffer), `${TYPE_DEFS[type].filename}.xlsx`);
}

async function handleXlsxExport(req, res, url) {
  const auth = requireAuth(req);
  if (roleOf(auth.user) === 'readonly') return sendJson(res, 403, { ok: false, error: '只读账号不可导出' });
  const type = String(url.searchParams.get('type') || '');
  const allowed = new Set(['products', 'suppliers', 'customers', 'sales', 'purchases', 'packages', 'purchase-returns', 'report', 'all']);
  if (!allowed.has(type)) return sendJson(res, 400, { ok: false, error: '导出类型不正确' });
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  let exportState = currentState;
  if (type === 'sales' || type === 'purchases') {
    const list = type === 'sales' ? filterSalesForExport(currentState.sales, url.searchParams) : filterPurchasesForExport(currentState.purchases, url.searchParams);
    exportState = type === 'sales' ? { ...currentState, sales: list } : { ...currentState, purchases: list };
  } else if (type === 'packages') {
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const status = String(url.searchParams.get('status') || 'all');
    const customer = String(url.searchParams.get('customer') || 'all');
    const from = String(url.searchParams.get('from') || '');
    const to = String(url.searchParams.get('to') || '');
    const list = (currentState.packages || []).filter((p) => {
      const sale = (currentState.sales || []).find((s) => s.id === p.salesOrderId);
      const purchase = (currentState.purchases || []).find((po) => po.salesId === p.salesOrderId && po.supplierId === p.supplierId && po.status !== 'cancelled');
      if (status !== 'all' && p.status !== status) return false;
      if (customer !== 'all' && sale?.customerId !== customer) return false;
      const day = String(p.shippedAt || p.createdAt || '').slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      if (q && !`${p.no} ${sale?.no || ''} ${purchase?.no || ''} ${p.fulfillmentNo || ''} ${p.receiver} ${p.phone} ${p.address} ${sale?.customerName || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    exportState = { ...currentState, packages: list };
  }
  const stats = type === 'report' ? periodStats(currentState, from || dateISO(), to || from || dateISO()) : undefined;
  // v2.67：销售单导出列顺序跟随前端「列设置」；其他类型忽略 order
  const order = (url.searchParams.get('order') || '').split(',').map((k) => k.trim()).filter(Boolean);
  const buffer = await buildExport(type, exportState, { stats, from: stats?.from || from, to: stats?.to || to, order });
  sendXlsx(res, Buffer.from(buffer), exportFilename(type, { from: stats?.from, to: stats?.to }));
}

/** 销售列表顶部统计（全库、不受筛选影响；按 revision 缓存） */
let salesPageStatsCache = { revision: -1, value: null };

/** 订单列表/详情显示的供应商：优先单据供应商，其次商品行供应商，最多显示两家 */
function saleSupplierLabel(sale) {
  const ids = [...new Set([sale.supplierId, ...(sale.lines || []).map((l) => l.supplierId)].filter(Boolean))];
  const names = [...new Set(ids.map((id) => (currentState.suppliers || []).find((x) => x.id === id)?.name).filter(Boolean))];
  if (names.length > 2) return `${names.slice(0, 2).join('、')} 等${names.length}家`;
  return names.join('、');
}

/** 采购单关联销售单的毛利风险：售价低于成本或整单负毛利 */
function saleRiskOfPurchase(purchase) {
  const sale = (currentState.sales || []).find((s) => s.id === purchase.salesId);
  if (!sale) return { saleProfit: null, saleBelowCost: false, riskText: '' };
  const belowCost = (sale.lines || []).some((l) => Number(l.price) < Number(l.unitCost) - 0.005);
  const profit = Number(sale.profit || 0);
  const negative = profit < -0.005;
  if (!belowCost && !negative) return { saleProfit: profit, saleBelowCost: false, riskText: '' };
  return {
    saleProfit: profit,
    saleBelowCost: belowCost,
    riskText: belowCost
      ? `售价低于成本${negative ? `，整单毛利 ${profit.toFixed(2)}` : ''}`
      : `整单毛利 ${profit.toFixed(2)}`,
  };
}
function salesPageStats() {
  if (salesPageStatsCache.revision === currentState.revision && salesPageStatsCache.value) return salesPageStatsCache.value;
  const sales = currentState.sales || [];
  const active = sales.filter((s) => s.status !== 'cancelled' && s.status !== 'returned');
  const value = {
    count: active.length,
    amount: sumBy(active, (s) => s.totalAmount),
    unpaid: sumBy(active, (s) => Math.max(0, Number(s.netAmount ?? (Number(s.totalAmount) - Number(s.returnedAmount || 0))) - Number(s.received))),
    pending: active.filter((s) => s.status === 'pending').length,
    processing: active.filter((s) => s.status === 'processing').length,
    creators: [...new Set(sales.map((s) => s.createdByName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    returnCount: (currentState.returnOrders || []).length,
    auditPendingCount: sales.filter((s) => s.auditStatus === 'pending').length,
    statusCounts: sales.reduce((acc, s) => { acc[s.status] = (acc[s.status] || 0) + 1; return acc; }, {}),
  };
  salesPageStatsCache = { revision: currentState.revision, value };
  return value;
}

/** 服务端分页：销售单列表（筛选与列表页一致，返回当前页 + 合计） */
function handleSalesPage(req, res, url) {
  requireAuth(req);
  if (USE_SQLITE) return handleSalesPageSql(req, res, url);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const size = Math.min(200, Math.max(1, Number(url.searchParams.get('size')) || 50));
  const filtered = filterSalesForExport(currentState.sales, url.searchParams);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);
  const rows = filtered.slice((current - 1) * size, current * size).map((s) => {
    const pay = paymentStatus(s.totalAmount, s.received, s.returnedAmount, s.status);
    const supplierLogistics = saleSupplierLogistics(s);
    return {
      id: s.id,
      no: s.no,
      date: s.date,
      customerName: s.customerName,
      contact: s.contact,
      phone: s.phone,
      address: s.address || '',
      status: s.status,
      statusLabel: SALE_STATUS[s.status]?.label || s.status,
      totalAmount: s.totalAmount,
      netAmount: s.netAmount,
      returnedAmount: s.returnedAmount,
      received: s.received,
      unpaid: pay.unpaid,
      payKey: pay.key,
      customerOrderNo: s.customerOrderNo || '',
      supplierName: saleSupplierLabel(s),
      auditStatus: s.auditStatus || 'approved',
      auditReasons: s.auditReasons || [],
      freight: s.freight,
      shippingCompany: s.shippingCompany || supplierLogistics.company,
      trackingNo: s.trackingNo || (!s.shippingCompany ? supplierLogistics.trackingNo : ''),
      supplierShipments: s.supplierShipments || [],
      createdAt: s.createdAt || '',
      createdByName: s.createdByName,
      lines: s.lines.map((l) => ({ code: l.code, name: l.name, qty: l.qty, amount: l.amount })),
    };
  });
  const sums = {
    amount: Math.round(filtered.reduce((sum, s) => sum + s.totalAmount, 0) * 100) / 100,
    unpaid: Math.round(filtered.reduce((sum, s) => sum + Math.max(0, Number(s.netAmount ?? (Number(s.totalAmount) - Number(s.returnedAmount || 0))) - Number(s.received)), 0) * 100) / 100,
  };
  return sendJson(res, 200, { ok: true, total, page: current, size, pages, sums, stats: salesPageStats(), rows });
}

/**
 * v2.80：销售单列表改走 SQL 索引（历史全量可查，只返回当页 50 条）。
 * 返回结构与原来的内存分页完全一致，前端不用改。
 */
function saleSupplierLogistics(s) {
  const list = s.supplierShipments || [];
  if (!list.length) return { company: '', trackingNo: '' };
  return {
    company: `供应商 ${list.map((x) => x.company || '').filter(Boolean).join('/')}`.trim(),
    trackingNo: list.map((x) => x.trackingNo || '').filter(Boolean).join('/'),
  };
}
function handleSalesPageSql(req, res, url) {
  const params = url.searchParams;
  const result = querySalesPage(storeDb, {
    page: params.get('page'), size: params.get('size'),
    q: params.get('q'), status: params.get('status'), pay: params.get('pay'), audit: params.get('audit'),
    from: params.get('from'), to: params.get('to'), min: params.get('min'), max: params.get('max'),
    by: params.get('by'), customer: params.get('customer'), salesNo: params.get('salesNo'), ids: params.get('ids'),
  });
  const rows = getSalesByIds(storeDb, result.ids).map((s) => {
    const pay = paymentStatus(s.totalAmount, s.received, s.returnedAmount, s.status);
    const supplierLogistics = saleSupplierLogistics(s);
    return {
      id: s.id, no: s.no, date: s.date, customerName: s.customerName,
      contact: s.contact, phone: s.phone, address: s.address || '', status: s.status,
      statusLabel: SALE_STATUS[s.status]?.label || s.status,
      totalAmount: s.totalAmount, netAmount: s.netAmount, returnedAmount: s.returnedAmount, received: s.received, unpaid: pay.unpaid, payKey: pay.key,
      customerOrderNo: s.customerOrderNo || '',
      supplierName: saleSupplierLabel(s),
      auditStatus: s.auditStatus || 'approved',
      auditReasons: s.auditReasons || [],
      freight: s.freight, shippingCompany: s.shippingCompany || supplierLogistics.company, trackingNo: s.trackingNo || supplierLogistics.trackingNo, supplierShipments: s.supplierShipments || [],
      createdAt: s.createdAt || '',
      createdByName: s.createdByName,
      lines: (s.lines || []).map((l) => ({ code: l.code, name: l.name, qty: l.qty, amount: l.amount })),
    };
  });
  sendJson(res, 200, { ok: true, total: result.total, page: result.page, size: result.size, pages: result.pages, sums: result.sums, stats: salesPageStats(), rows });
}

/**
 * v2.89（登录瘦身第 1 步）：采购列表顶部的全库统计。
 * 不受筛选影响；已取消的采购单不计入金额/待付，与列表合计口径一致。
 * 放在服务端算，前端列表改调分页接口后不再依赖整库数据。
 */
function purchaseListStats() {
  const rows = currentState.purchases || [];
  let count = 0;
  let amount = 0;
  let unpaid = 0;
  let pending = 0;
  let ordered = 0;
  let received = 0;
  let cancelled = 0;
  let auditPending = 0;
  const creators = new Set();
  for (const p of rows) {
    if (p.createdByName) creators.add(p.createdByName);
    if (p.auditStatus === 'pending') auditPending += 1;
    if (p.status === 'cancelled') { cancelled += 1; continue; }
    count += 1;
    amount += Number(p.totalAmount) || 0;
    unpaid += Math.max(0, (Number(p.totalAmount) || 0) - (Number(p.paid) || 0));
    if (p.status === 'pending') pending += 1;
    if (p.status === 'ordered') ordered += 1;
    if (p.status === 'received') received += 1;
  }
  return {
    count,
    amount: round2(amount),
    unpaid: round2(unpaid),
    pending,
    ordered,
    received,
    cancelled,
    auditPending,
    creators: [...creators].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  };
}

/** v2.81：采购单列表也走 SQL 索引（历史全量可查） */
function handlePurchaseShipQueue(req, res) {
  requireAuth(req);
  const groups = new Map();
  for (const po of currentState.purchases || []) {
    if (po.status !== 'pending' || !po.salesId) continue;
    const key = po.supplierId || po.supplierName || 'unknown';
    if (!groups.has(key)) groups.set(key, { supplierId: po.supplierId || '', supplierName: po.supplierName || '未命名供应商', count: 0, qty: 0, amount: 0, rows: [] });
    const group = groups.get(key);
    const lines = po.lines || [];
    const itemText = lines.map((l) => `${l.name || l.code || ''}×${Number(l.qty) || 0}`).join('、');
    const qtyValue = lines.reduce((sum, l) => sum + Number(l.qty || 0), 0);
    group.count += 1;
    group.qty = round2(group.qty + qtyValue);
    group.amount = round2(group.amount + Number(po.totalAmount || 0));
    group.rows.push({
      id: po.id, no: po.no, date: po.date, salesId: po.salesId, salesNo: po.salesNo || '',
      customerName: po.customerName || '', itemText, qty: qtyValue, amount: Number(po.totalAmount || 0),
      auditStatus: po.auditStatus || 'approved', autoGenerated: Boolean(po.autoGenerated),
    });
  }
  const suppliers = [...groups.values()].sort((a, b) => b.count - a.count || a.supplierName.localeCompare(b.supplierName, 'zh-CN'));
  sendJson(res, 200, { ok: true, total: suppliers.reduce((sum, g) => sum + g.count, 0), suppliers });
}

function handlePurchasesPageSql(req, res, url) {
  const params = url.searchParams;
  const result = queryPurchasesPage(storeDb, {
    page: params.get('page'), size: params.get('size'),
    q: params.get('q'), status: params.get('status'), pay: params.get('pay'), audit: params.get('audit'),
    from: params.get('from'), to: params.get('to'), min: params.get('min'), max: params.get('max'),
    by: params.get('by'), supplier: params.get('supplier'), customer: params.get('customer'), salesNo: params.get('salesNo'),
  });
  // 客户余额按 id 缓存：一页 50 行里同一个客户只算一次（customerBalance 是 O(全库) 的）
  const balanceCache = new Map();
  const balanceOf = (customerId) => {
    if (!customerId) return null;
    if (!balanceCache.has(customerId)) balanceCache.set(customerId, customerBalance(currentState, customerId));
    return balanceCache.get(customerId);
  };
  const rows = getPurchasesByIds(storeDb, result.ids).map((p) => {
    const pay = purchasePaymentStatus(p.totalAmount, p.paid);
    const customerId = p.customerId || '';
    return {
      id: p.id, no: p.no, date: p.date, supplierId: p.supplierId, supplierName: p.supplierName,
      salesId: p.salesId, salesNo: p.salesNo,
      customerId, customerName: p.customerName || '',
      customerBalance: balanceOf(customerId),
      status: p.status, statusLabel: PURCHASE_STATUS[p.status]?.label || p.status,
      totalAmount: p.totalAmount, paid: p.paid, unpaid: pay.unpaid, payKey: pay.key,
      freight: p.freight, shippingCompany: p.shippingCompany, trackingNo: p.trackingNo,
      createdBy: p.createdBy, createdByName: p.createdByName,
      linesCount: (p.lines || []).length, autoGenerated: Boolean(p.autoGenerated),
      orderGroupNo: p.orderGroupNo || '',
      ...saleRiskOfPurchase(p),
      auditStatus: p.auditStatus || 'approved',
      auditReasons: p.auditReasons || [],
    };
  });
  sendJson(res, 200, { ok: true, total: result.total, page: result.page, size: result.size, pages: result.pages, sums: result.sums, stats: purchaseListStats(), rows });
}

function handlePurchasesPage(req, res, url) {  requireAuth(req);
  if (USE_SQLITE) return handlePurchasesPageSql(req, res, url);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const size = Math.min(200, Math.max(1, Number(url.searchParams.get('size')) || 50));
  const filtered = filterPurchasesForExport(currentState.purchases, url.searchParams);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);
  const balanceCache = new Map();
  const balanceOf = (customerId) => {
    if (!customerId) return null;
    if (!balanceCache.has(customerId)) balanceCache.set(customerId, customerBalance(currentState, customerId));
    return balanceCache.get(customerId);
  };
  const rows = filtered.slice((current - 1) * size, current * size).map((p) => {
    const pay = purchasePaymentStatus(p.totalAmount, p.paid);
    const customerId = p.customerId || '';
    return {
      id: p.id,
      no: p.no,
      date: p.date,
      supplierId: p.supplierId || '',
      supplierName: p.supplierName,
      salesId: p.salesId || '',
      salesNo: p.salesNo,
      customerId,
      customerName: p.customerName || '',
      customerBalance: balanceOf(customerId),
      status: p.status,
      statusLabel: PURCHASE_STATUS[p.status]?.label || p.status,
      totalAmount: p.totalAmount,
      paid: p.paid,
      unpaid: pay.unpaid,
      payKey: pay.key,
      freight: p.freight,
      returnedQty: p.returnedQty || 0,
      returnedFreight: p.returnedFreight || 0,
      returnedGoodsAmount: p.returnedGoodsAmount || 0,
      shippingCompany: p.shippingCompany,
      trackingNo: p.trackingNo,
      createdBy: p.createdBy,
      createdByName: p.createdByName,
      linesCount: (p.lines || []).length,
      autoGenerated: Boolean(p.autoGenerated),
      orderGroupNo: p.orderGroupNo || '',
      ...saleRiskOfPurchase(p),
      auditStatus: p.auditStatus || 'approved',
      auditReasons: p.auditReasons || [],
    };
  });
  // 合计口径与 SQL 分页一致：已取消的采购单不计入金额/待付
  const active = filtered.filter((p) => p.status !== 'cancelled');
  const sums = {
    amount: Math.round(active.reduce((sum, p) => sum + p.totalAmount, 0) * 100) / 100,
    unpaid: Math.round(active.reduce((sum, p) => sum + Math.max(0, p.totalAmount - p.paid), 0) * 100) / 100,
  };
  return sendJson(res, 200, { ok: true, total, page: current, size, pages, sums, stats: purchaseListStats(), rows });
}

/** 按列表当前筛选条件导出销售单（与前端筛选逻辑保持一致） */
function filterSalesForExport(sales, params) {
  const q = String(params.get('q') || '').trim().toLowerCase();
  const status = params.get('status') || '';
  const pay = params.get('pay') || '';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const min = params.get('min');
  const max = params.get('max');
  const by = params.get('by') || '';
  const audit = params.get('audit') || '';
  const idsParam = String(params.get('ids') || '').trim();
  const idSet = idsParam ? new Set(idsParam.split(',').filter(Boolean)) : null;
  return sales.filter((s) => {
    if (idSet && !idSet.has(s.id)) return false;
    if (status && status !== 'all' && s.status !== status) return false;
    if (audit && audit !== 'all' && (s.auditStatus || 'approved') !== audit) return false;
    if (by && by !== 'all' && (s.createdByName || '') !== by) return false;
    if (from && s.date < from) return false;
    if (to && s.date > to) return false;
    if (min !== null && min !== '' && s.totalAmount < Number(min)) return false;
    if (max !== null && max !== '' && s.totalAmount > Number(max)) return false;
    if (pay && pay !== 'all' && paymentStatus(s.totalAmount, s.received, s.returnedAmount, s.status).key !== pay) return false;
    if (q) {
      const hay = `${s.no} ${s.customerName} ${s.contact || ''} ${s.phone || ''} ${s.address || ''} ${s.shippingCompany || ''} ${s.trackingNo || ''} ${s.lines.map((l) => `${l.code} ${l.name}`).join(' ')}`.toLowerCase();
      if (!q.split(/[\s,，;；、|]+/).filter(Boolean).some((token) => hay.includes(token))) return false;
    }
    return true;
  });
}

function filterPurchasesForExport(purchases, params) {
  const q = String(params.get('q') || '').trim().toLowerCase();
  const status = params.get('status') || '';
  const pay = params.get('pay') || '';
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const min = params.get('min');
  const max = params.get('max');
  const by = params.get('by') || '';
  const supplier = params.get('supplier') || '';
  const customer = params.get('customer') || '';
  const salesNo = String(params.get('salesNo') || '').trim().toLowerCase();
  return purchases.filter((p) => {
    if (status && status !== 'all' && p.status !== status) return false;
    if (by && by !== 'all' && (p.createdByName || '') !== by) return false;
    if (supplier && supplier !== 'all' && p.supplierId !== supplier) return false;
    if (customer && customer !== 'all' && p.customerId !== customer) return false;
    if (salesNo && !String(p.salesNo || '').toLowerCase().includes(salesNo)) return false;
    if (from && p.date < from) return false;
    if (to && p.date > to) return false;
    if (min !== null && min !== '' && p.totalAmount < Number(min)) return false;
    if (max !== null && max !== '' && p.totalAmount > Number(max)) return false;
    if (pay && pay !== 'all' && purchasePaymentStatus(p.totalAmount, p.paid).key !== pay) return false;
    if (q) {
      const hay = `${p.no} ${p.supplierName} ${p.salesNo || ''} ${p.customerName || ''} ${p.orderGroupNo || ''} ${p.shippingCompany || ''} ${p.trackingNo || ''} ${p.lines.map((l) => `${l.code} ${l.name}`).join(' ')}`.toLowerCase();
      if (!q.split(/[\s,，;；、|]+/).filter(Boolean).some((token) => hay.includes(token))) return false;
    }
    return true;
  });
}

/** 只读 H5 查单：分享令牌（带有效期）或 单号/订单组号 + 手机后四位；限流、脱敏、写查询日志 */
function h5PayloadForSales(sales) {
  return {
    groupNo: sales[0].orderGroupNo || '',
    customerName: sales[0].customerName || '',
    sales: sales.map((s) => ({
      no: s.no, date: s.date, status: s.status, statusLabel: SALE_STATUS[s.status]?.label || s.status,
      totalAmount: round2(s.totalAmount), received: round2(s.received),
      unpaid: round2(Math.max(0, s.totalAmount - s.received)),
    })),
    packages: (currentState.packages || []).filter((p) => sales.some((s) => s.id === p.salesOrderId) && p.status !== 'void').map((p) => ({
      no: p.no, saleNo: sales.find((s) => s.id === p.salesOrderId)?.no || '',
      receiver: p.receiver, phone: String(p.phone || '').replace(/^(\d{3})\d+(\d{4})$/, '$1****$2'),
      region: p.region, address: p.address, status: p.status,
      expressCompany: p.expressCompany, expressNo: p.expressNo,
      shippedAt: p.shippedAt, signedAt: p.signedAt,
    })),
  };
}

/** v2.71（T06）：限流计数用持久化的 h5Queries 算，重启不清零、多实例也一致 */
function h5RateExceeded(ip) {
  const since = Date.now() - 60_000;
  const recent = (currentState.h5Queries || []).filter((q) => q.ip === ip && Date.parse(q.at || '') >= since).length;
  return recent >= 20;
}

async function handleH5Lookup(req, res) {
  // v2.76.1：放在 Caddy/Nginx 后面时要用 X-Forwarded-For，否则限流和查询日志都记成反向代理的 IP
  const ip = clientIp(req).replace(/^::ffff:/, '');
  if (h5RateExceeded(ip)) return sendJson(res, 429, { ok: false, error: '查询过于频繁，请稍后再试' });

  let body = {};
  try { body = await readJson(req); } catch { /* 空 body */ }
  const token = String(body.token || '').trim();
  const no = String(body.no || '').trim().toUpperCase();
  const last4 = String(body.last4 || '').trim();
  let reason = '';
  let sales = [];
  let via = token ? 'token' : 'code';

  if (token) {
    const rec = (currentState.h5Tokens || []).find((t) => t.token === token);
    if (!rec) reason = '链接无效或已被替换';
    else if (rec.revokedAt) reason = '这个链接已被撤销';
    else if (rec.expiresAt && Date.parse(rec.expiresAt) < Date.now()) reason = '这个链接已过期，请向业务员重新索要';
    else {
      const sale = currentState.sales.find((s) => s.id === rec.saleId);
      if (!sale) reason = '订单不存在';
      else sales = [sale];
    }
  } else {
    if (!no) reason = '请输入销售单号或订单组号';
    else if (!/^\d{4}$/.test(last4)) reason = '请输入手机后四位';
    if (!reason) {
      sales = currentState.sales.filter((s) => String(s.no || '').toUpperCase() === no);
      if (!sales.length) sales = currentState.sales.filter((s) => s.orderGroupNo && String(s.orderGroupNo).toUpperCase() === no);
      if (!sales.length) reason = '没有找到对应的销售单/订单组';
    }
    if (!reason) {
      const customer = currentState.customers.find((c) => c.id === sales[0].customerId);
      const phone = String(sales[0].phone || customer?.phone || '').replace(/\D/g, '');
      if (!phone.endsWith(last4)) reason = '手机后四位不匹配';
    }
    if (!reason && sales.length > 1) {
      const groupNo = sales[0].orderGroupNo;
      if (groupNo) sales = currentState.sales.filter((s) => s.orderGroupNo === groupNo);
    }
  }

  const result = reason ? null : h5PayloadForSales(sales);
  try {
    await serialized(async () => {
      const next = clone(currentState);
      if (!Array.isArray(next.h5Queries)) next.h5Queries = [];
      next.h5Queries.push({
        id: `h5_${Date.now().toString(36)}`, no: (token ? 'token' : no).slice(0, 60), ip,
        ok: !reason, reason: reason || '', via, at: nowISO(),
      });
      if (next.h5Queries.length > 1000) next.h5Queries = next.h5Queries.slice(-1000);
      await persist(next);
    });
  } catch { /* 查询日志失败不影响结果 */ }
  if (reason) return sendJson(res, 404, { ok: false, error: reason });
  sendJson(res, 200, { ok: true, via, ...result });
}

/** 地址清单 6 列预览：只解析，不入库；生成包裹走 package.import */async function handleAddressPreview(req, res) {
  const auth = requireAuth(req);
  checkCsrf(req, auth);
  if (roleOf(auth.user) === 'readonly') return sendJson(res, 403, { ok: false, error: '只读账号不能导入地址' });
  const body = await readJson(req);
  const raw = String(body.fileBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) return sendJson(res, 400, { ok: false, error: '没有收到 Excel 文件' });
  let parsed;
  try {
    parsed = await parseWorkbook(Buffer.from(raw, 'base64'));
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: `Excel 解析失败：${error.message}` });
  }
  const norm = (value) => String(value ?? '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');
  const headers = parsed.headers.map(norm);
  const idx = (names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
  const receiverIdx = idx(['收件人', '姓名', '联系人']);
  const phoneIdx = idx(['电话', '手机', '联系电话']);
  const regionIdx = idx(['省市区', '地区', '区域']);
  const addressIdx = idx(['详细地址', '地址']);
  const companyIdx = idx(['物流公司', '快递公司', '物流']);
  const noIdx = idx(['物流单号', '快递单号', '运单号']);
  // v2.74（T10）：可选「商品编码/商品名称/数量」列，用来在前端自动建议商品行和包裹数量
  const codeIdx = idx(['商品编码', '商品代码', 'SKU']);
  const nameIdx = idx(['商品名称', '品名', '商品']);
  const qtyIdx = idx(['包裹数量', '数量', '件数']);
  if (receiverIdx < 0 || phoneIdx < 0 || addressIdx < 0) {
    return sendJson(res, 422, { ok: false, error: '地址模板至少需要：收件人、电话、详细地址三列' });
  }
  const rows = [];
  for (const item of parsed.rows) {
    const get = (i) => (i >= 0 ? String(item.values[parsed.headers[i]] ?? '').trim() : '');
    const receiver = get(receiverIdx);
    const phone = get(phoneIdx).replace(/[\s\-()（）]/g, '').replace(/^\+?86(?=\d{11}$)/, '');
    const region = get(regionIdx);
    const address = get(addressIdx);
    if (!receiver && !phone && !address) continue;
    const rawQty = Number(String(get(qtyIdx)).replace(/[^\d.-]/g, ''));
    rows.push({
      rowNumber: item.rowNumber, receiver, phone, region, address,
      expressCompany: get(companyIdx), expressNo: get(noIdx),
      productCode: get(codeIdx), productName: nameIdx >= 0 && nameIdx !== codeIdx ? get(nameIdx) : '',
      qty: Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0,
      error: !receiver ? '缺少收件人' : !phone ? '缺少电话' : !address ? '缺少详细地址' : '',
    });
    if (rows.length > 500) return sendJson(res, 422, { ok: false, error: '单次最多导入 500 行地址' });
  }
  if (!rows.length) return sendJson(res, 422, { ok: false, error: 'Excel 中没有地址数据' });
  sendJson(res, 200, { ok: true, rows });
}

/**
 * 物流回填 Excel 预览（v2.68 / T01）：解析 5 列（电话/收件人/快递公司/物流单号/运费），
 * 按电话+收件人匹配待发货包裹，只返回匹配结果，不写库；确认后再走 package.logistics.batch。
 */
async function handleLogisticsPreview(req, res) {
  const auth = requireAuth(req);
  checkCsrf(req, auth);
  if (roleOf(auth.user) === 'readonly') return sendJson(res, 403, { ok: false, error: '只读账号不能回填物流' });
  const body = await readJson(req);
  const raw = String(body.fileBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) return sendJson(res, 400, { ok: false, error: '没有收到 Excel 文件' });
  let parsed;
  try {
    parsed = await parseWorkbook(Buffer.from(raw, 'base64'));
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: `Excel 解析失败：${error.message}` });
  }
  const norm = (value) => String(value ?? '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');
  const headers = parsed.headers.map(norm);
  const idx = (names) => headers.findIndex((h) => names.some((n) => h.includes(n)));
  const phoneIdx = idx(['电话', '手机', '联系电话']);
  const receiverIdx = idx(['收件人', '姓名', '联系人']);
  const companyIdx = idx(['快递公司', '物流公司', '物流']);
  const noIdx = idx(['物流单号', '快递单号', '运单号']);
  const freightIdx = idx(['运费']);
  const packageNoIdx = idx(['包裹号', '包裹编号']);
  const salesNoIdx = idx(['销售单号']);
  const purchaseNoIdx = idx(['采购单号']);
  const fulfillmentNoIdx = idx(['履约子单号', '子单号', '采购子单号']);
  const supplierIdx = idx(['供应商']);
  const productCodeIdx = idx(['商品编码', '商品编号']);
  const qtyIdx = idx(['数量']);
  const addressIdx = idx(['详细地址', '地址']);
  if (noIdx < 0 || (phoneIdx < 0 && packageNoIdx < 0 && salesNoIdx < 0)) {
    return sendJson(res, 422, { ok: false, error: '物流模板至少需要：物流单号，以及包裹号/销售单号/电话中的一组识别信息' });
  }
  const rawRows = [];
  for (const item of parsed.rows) {
    const get = (i) => (i >= 0 ? String(item.values[parsed.headers[i]] ?? '').trim() : '');
    const phone = get(phoneIdx);
    const expressNo = get(noIdx);
    const packageNo = get(packageNoIdx);
    const salesNo = get(salesNoIdx);
    if (!phone && !expressNo && !packageNo && !salesNo) continue;
    rawRows.push({
      rowNumber: item.rowNumber,
      packageNo, salesNo,
      purchaseNo: get(purchaseNoIdx), fulfillmentNo: get(fulfillmentNoIdx),
      supplier: get(supplierIdx), productCode: get(productCodeIdx),
      qty: Number(String(get(qtyIdx)).replace(/[^\d.-]/g, '')) || 0,
      phone,
      receiver: get(receiverIdx),
      address: get(addressIdx),
      expressCompany: get(companyIdx),
      expressNo,
      freight: Number(String(get(freightIdx)).replace(/[^\d.-]/g, '')) || 0,
    });
    if (rawRows.length > 500) return sendJson(res, 422, { ok: false, error: '单次最多回填 500 行物流' });
  }
  if (!rawRows.length) return sendJson(res, 422, { ok: false, error: 'Excel 中没有物流数据' });
  const rows = previewPackageLogistics(currentState, rawRows);
  sendJson(res, 200, {
    ok: true, rows,
    matched: rows.filter((r) => !r.error).length,
    failed: rows.filter((r) => r.error).length,
  });
}

async function handleImport(req, res) {  const auth = requireAuth(req);
  checkCsrf(req, auth);
  const body = await readJson(req);
  const type = String(body.type || '');
  if (!IMPORT_TYPES.has(type)) return sendJson(res, 400, { ok: false, error: '导入类型不正确' });
  const raw = String(body.fileBase64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!raw) return sendJson(res, 400, { ok: false, error: '没有收到 Excel 文件' });
  let parsed;
  try {
    parsed = await parseWorkbook(Buffer.from(raw, 'base64'));
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: `Excel 解析失败：${error.message}` });
  }
  const normalize = (value) => String(value ?? '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');
  const normalizedHeaders = parsed.headers.map(normalize);
  const rows = parsed.rows.map((item) => {
    const values = {};
    normalizedHeaders.forEach((header, index) => {
      if (header) values[header] = item.values[parsed.headers[index]] ?? '';
    });
    return { rowNumber: item.rowNumber, values };
  });
  if (!rows.length) return sendJson(res, 422, { ok: false, error: 'Excel 中没有数据行' });
  if (body.preview) {
    const clone = JSON.parse(JSON.stringify(currentState));
    const result = importRows(clone, type, rows, auth.user);
    const duplicates = [];
    const seen = new Set();
    const valueOf = (row, names) => {
      for (const name of names) {
        const key = Object.keys(row).find((k) => k.replace(/[（(].*?[)）]/g, '') === name);
        if (key && row[key] !== '') return String(row[key]).trim();
      }
      return '';
    };
    if (type === 'sales') {
      const existing = new Set((currentState.sales || []).map((s) => String(s.customerOrderNo || '').toLowerCase()).filter(Boolean));
      for (const item of rows) {
        const key = valueOf(item.values, ['销售单编号', '客户单号', '客户订单号', '销售单号', '订单号']);
        if (!key) continue;
        const lower = key.toLowerCase();
        if (existing.has(lower) || seen.has(lower)) duplicates.push({ row: item.rowNumber, message: `客户单号可能重复：${key}` });
        seen.add(lower);
      }
    } else if (type === 'products' || type === 'customers' || type === 'suppliers') {
      const list = type === 'products' ? currentState.products : type === 'customers' ? currentState.customers : currentState.suppliers;
      const codes = new Set((list || []).map((x) => String(x.code || '').toLowerCase()).filter(Boolean));
      for (const item of rows) {
        const code = valueOf(item.values, [type === 'products' ? '商品编码' : type === 'customers' ? '客户编码' : '供应商编码', '编码']);
        if (code && codes.has(code.toLowerCase())) duplicates.push({ row: item.rowNumber, message: `编码已存在：${code}（会更新）` });
      }
    }
    return sendJson(res, 200, {
      ok: true, preview: true, rows: rows.length,
      result: result.result || { created: 0, updated: 0, failed: 0, errors: [] },
      duplicates,
    });
  }
  // v2.77（T30）：导入行数护栏——整库是单 JSON 文件，一次写太多会拖慢/超限
  const IMPORT_ROW_LIMIT = 2000;
  if (rows.length > IMPORT_ROW_LIMIT) {
    return sendJson(res, 422, {
      ok: false,
      error: `单次最多导入 ${IMPORT_ROW_LIMIT} 行（这次 ${rows.length} 行），请按 2000 行一批拆开导入；已导入的数据不会重复，可以放心分批`,
    });
  }

  let outcome;
  try {
    outcome = await serialized(async () => {
      const result = importRows(currentState, type, rows, auth.user);
      if (!result.ok) return { result };
      const errors = validateState(result.state);
      if (errors.length) {
        const error = new Error(errors[0]);
        error.status = 422;
        throw error;
      }
      await persist(result.state);
      return { result, state: currentState };
    });
  } catch (error) {
    return sendJson(res, error.status || 500, { ok: false, error: error.message || '导入失败' });
  }
  if (!outcome.result.ok) {
    return sendJson(res, 422, { ok: false, error: outcome.result.error || '没有可导入的数据', result: outcome.result.result });
  }
  log(`${auth.user.name} 导入 ${type}：新增 ${outcome.result.result.created}，更新 ${outcome.result.result.updated}，失败 ${outcome.result.result.failed}`);
  sendJson(res, 200, {
    ok: true,
    state: publicState(currentState, auth.user),
    revision: currentState.revision,
    result: outcome.result.result,
  });
}

async function handleManualBackup(req, res) {
  requireAdmin(req);
  checkCsrf(req, requireAuth(req));
  try {
    const name = await serialized(() => createBackup('manual'));
    sendJson(res, 200, { ok: true, file: name });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || '备份失败' });
  }
}

async function handleExport(req, res) {
  requireAdmin(req);
  const payload = {
    app: '轻仓礼盒',
    version: APP_VERSION,
    exportedAt: nowISO(),
    state: currentState,
  };
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="giftbox-backup-${new Date().toISOString().slice(0, 10)}.json"`,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleRestore(req, res) {
  const auth = requireAdmin(req);
  checkCsrf(req, auth);
  const body = await readJson(req);
  const raw = body.state || body;
  if (!raw || typeof raw !== 'object') return sendJson(res, 400, { ok: false, error: '备份内容不正确' });
  let imported;
  try {
    imported = normalizeState(raw);
  } catch (error) {
    return sendJson(res, 400, { ok: false, error: `备份解析失败：${error.message}` });
  }
  const errors = validateState(imported);
  if (errors.length) return sendJson(res, 422, { ok: false, error: errors[0], details: errors });
  if (!imported.users.some((u) => u.role === 'admin' && u.active)) {
    return sendJson(res, 422, { ok: false, error: '备份中至少需要一个启用的管理员账号' });
  }
  await serialized(async () => {
    await createBackup('before-restore');
    appendAudit(imported, auth.user, 'data.restore', 'data', '', '', `从备份恢复数据（商品 ${imported.products.length}，销售单 ${imported.sales.length}，采购单 ${imported.purchases.length}）`);
    await persist(imported, { backup: false });
  });
  const stillExists = currentState.users.find((u) => u.id === auth.user.id && u.active);
  if (!stillExists) sessions.delete(auth.token);
  sendJson(res, 200, { ok: true, state: publicState(currentState, auth.user), revision: currentState.revision, relogin: !stillExists });
}

/* ---------------- 静态资源 ---------------- */
function safeJoin(root, requestPath) {
  const decoded = decodeURIComponent(requestPath).replaceAll('\\', '/');
  const normalized = path.posix.normalize(`/${decoded}`);
  const full = path.join(root, normalized);
  const relative = path.relative(root, full);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return full;
}

async function serveStatic(req, res, pathname) {
  let root = PUBLIC_DIR;
  let relative = pathname === '/' ? '/index.html' : pathname;
  if (pathname.startsWith('/shared/')) {
    root = SHARED_DIR;
    relative = pathname.slice('/shared'.length);
  }
  const full = safeJoin(root, relative);
  if (!full) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const stat = await fs.stat(full);
    if (stat.isDirectory()) {
      const index = path.join(full, 'index.html');
      return serveFile(res, index);
    }
    return serveFile(res, full);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('页面不存在');
  }
}

async function serveFile(res, file) {
  const ext = path.extname(file).toLowerCase();
  const data = await fs.readFile(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

/* ---------------- 请求路由 ---------------- */
async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const { pathname } = url;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');

  if (pathname === '/h5') return serveStatic(req, res, '/h5.html');
  if (pathname === '/api/h5/lookup' && req.method === 'POST') return handleH5Lookup(req, res);
  if (pathname === '/api/health' && req.method === 'GET') {    return sendJson(res, 200, {
      ok: true,
      name: '轻仓礼盒',
      version: APP_VERSION,
      dataDir: DATA_DIR,
      revision: currentState?.revision ?? 0,
      sales: currentState?.sales?.length ?? 0,
      customers: currentState?.customers?.length ?? 0,
      products: currentState?.products?.length ?? 0,
      users: currentState?.users?.length ?? 0,
      startedAt: STARTED_AT,
      uptimeSeconds: Math.round((Date.now() - new Date(STARTED_AT).getTime()) / 1000),
    });
  }
  if (pathname === '/api/bootstrap' && req.method === 'GET') return handleBootstrap(req, res);
  if (pathname === '/api/setup' && req.method === 'POST') return handleSetup(req, res);
  if (pathname === '/api/login' && req.method === 'POST') return handleLogin(req, res);
  if (pathname === '/api/logout' && req.method === 'POST') return handleLogout(req, res);
  if (pathname === '/api/me' && req.method === 'GET') {
    const auth = requireAuth(req);
    return sendJson(res, 200, { ok: true, user: publicUser(auth.user), csrf: auth.session.csrf });
  }
  if (pathname === '/api/state' && req.method === 'GET') return handleState(req, res, url);
  if (pathname === '/api/doc' && req.method === 'GET') return handleDoc(req, res, url);
  if (pathname === '/api/docs' && req.method === 'GET') return handleDocs(req, res, url);
  if (pathname === '/api/customer-open-sales' && req.method === 'GET') return handleCustomerOpenSales(req, res, url);
  if (pathname === '/api/sales/page' && req.method === 'GET') return handleSalesPage(req, res, url);
  if (pathname === '/api/purchases/page' && req.method === 'GET') return handlePurchasesPage(req, res, url);
  if (pathname === '/api/purchases/ship-queue' && req.method === 'GET') return handlePurchaseShipQueue(req, res);
  if (pathname === '/api/revision' && req.method === 'GET') return handleRevision(req, res);
  if (pathname === '/api/audit' && req.method === 'GET') return handleAudit(req, res);
  if (pathname === '/api/h5-queries' && req.method === 'GET') return handleH5Queries(req, res, url);
  if (pathname === '/api/backups' && req.method === 'GET') return handleBackupList(req, res);
  if (pathname === '/api/stats' && req.method === 'GET') return handleDataStats(req, res);
  if (pathname === '/api/changes' && req.method === 'GET') return handleChanges(req, res, url);
  if (pathname === '/api/report' && req.method === 'GET') return handleReport(req, res, url);
  if (pathname === '/api/aging' && req.method === 'GET') return handleAging(req, res);
  if (pathname === '/api/cashflow' && req.method === 'GET') return handleCashflow(req, res);
  if (pathname === '/api/cashflow' && req.method === 'GET') return handleCashflow(req, res);
  if (pathname === '/api/notifications' && req.method === 'GET') return handleNotifications(req, res);
  if (pathname === '/api/receipts/summary' && req.method === 'GET') return handleReceiptSummary(req, res);
  if (pathname === '/api/receipts/allocations' && req.method === 'GET') return handleReceiptAllocations(req, res, url);
  if (pathname === '/api/receipts/anomalies' && req.method === 'GET') return handleReceiptAnomalies(req, res);
  if (pathname === '/api/receipts/export' && req.method === 'GET') return handleReceiptExport(req, res, url);
  if (pathname === '/api/events' && req.method === 'GET') return handleEvents(req, res);
  if (pathname === '/api/list' && req.method === 'GET') return handleListPage(req, res, url);
  if (pathname === '/api/backups' && req.method === 'POST') return handleBackupAction(req, res);
  if (pathname === '/api/backups/download' && req.method === 'GET') return handleBackupDownload(req, res, url);
  if (pathname === '/api/action' && req.method === 'POST') return handleAction(req, res);
  if (pathname === '/api/change-password' && req.method === 'POST') return handleChangePassword(req, res);
  if (pathname === '/api/backup' && req.method === 'POST') return handleManualBackup(req, res);
  if (pathname === '/api/import' && req.method === 'POST') return handleImport(req, res);
  if (pathname === '/api/addresses/preview' && req.method === 'POST') return handleAddressPreview(req, res);
  if (pathname === '/api/logistics/preview' && req.method === 'POST') return handleLogisticsPreview(req, res);
  if (pathname.startsWith('/api/template/') && req.method === 'GET') {
    return handleTemplate(req, res, decodeURIComponent(pathname.slice('/api/template/'.length)));
  }
  if (pathname === '/api/export/xlsx' && req.method === 'GET') return handleXlsxExport(req, res, url);
  if (pathname === '/api/export' && req.method === 'GET') return handleExport(req, res);
  if (pathname === '/api/restore' && req.method === 'POST') return handleRestore(req, res);
  if (pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: '接口不存在' });
  return serveStatic(req, res, pathname);
}

async function main() {
  currentState = await loadState();
  log(`数据库：${USE_SQLITE ? STORE_PATH : DB_PATH}（revision ${currentState.revision}，成员 ${currentState.users.length}）`);
  // v2.91：启动时预热登录用的聚合（首页统计/客户余额），第一次登录不用现算
  try {
    const tw = Date.now();
    balanceSnapshot();
    dashboardSummary();
    log(`登录聚合预热完成：${Date.now() - tw}ms`);
  } catch (error) {
    log('登录聚合预热失败：', error.message);
  }
  // 每次启动先留一份快照，防止误删/断电后无据可查
  if (currentState.users.length > 0) {
    try { log(`启动备份：${await createBackup('startup')}`); } catch (error) { log('启动备份失败：', error.message); }
  }

  const server = http.createServer((req, res) => {
    Promise.resolve().then(() => {
      if (!sameOrigin(req)) {
        const error = new Error('请求来源不被允许');
        error.status = 403;
        throw error;
      }
      return handleRequest(req, res);
    }).catch((error) => {
      if (res.headersSent) return res.end();
      if (error.status === 401) return sendJson(res, 401, { ok: false, error: error.message, needLogin: true });
      if (error.status === 403) return sendJson(res, 403, { ok: false, error: error.message });
      log('请求处理错误：', error);
      sendJson(res, error.status || 500, { ok: false, error: error.message || '服务器错误' });
    });
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      log(`端口 ${PORT} 已被占用：http://${HOST}:${PORT}`);
      if (OPEN_BROWSER) openBrowser(`http://${HOST}:${PORT}`);
      setTimeout(() => process.exit(0), 500);
      return;
    }
    throw error;
  });

  server.listen(PORT, HOST, () => {
    const localUrl = `http://127.0.0.1:${PORT}`;
    log(`轻仓礼盒协作版已启动：${localUrl}`);
    if (HOST === '0.0.0.0') {
      for (const ip of networkAddresses()) log(`局域网 / Tailscale 访问：http://${ip}:${PORT}`);
    }
    log(currentState.users.length === 0
      ? '首次使用：请在浏览器中创建管理员账号。'
      : `成员 ${currentState.users.length} 人，已就绪。`);
    log(`数据目录：${DATA_DIR}`);
    if (OPEN_BROWSER) openBrowser(localUrl);
  });

  const shutdown = () => {
    log('正在关闭系统…');
    try { if (storeDb) storeDb.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* 忽略 */ }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function networkAddresses() {
  const result = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) result.push(item.address);
    }
  }
  return [...new Set(result)];
}

function openBrowser(url) {
  // 打不开浏览器（没有默认浏览器、权限受限等）不能影响服务本身运行；
  // exec 必须带回调，否则子进程错误会变成未捕获异常把整个服务带崩。
  const ignore = () => {};
  try {
    if (process.platform === 'win32') exec(`start "" "${url}"`, { windowsHide: true }, ignore);
    else if (process.platform === 'darwin') exec(`open "${url}"`, ignore);
    else exec(`xdg-open "${url}"`, ignore);
  } catch {
    /* 忽略：服务已经在运行，用户可手动打开地址 */
  }
}

main().catch((error) => {
  console.error('启动失败：', error.message);
  process.exit(1);
});




