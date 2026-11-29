/**
 * 压测数据生成：往指定 SQLite 数据目录里灌 N 张销售单（默认 8 万）。
 *
 * 用法（在 app 目录，先启动一次实例并用 /api/setup 建管理员，然后停服）：
 *   node scripts/seed-scale.mjs --data "E:\春节进销存系统\tmp-scale-data" --orders 80000
 *
 * 直接写 docs 表（单条 JSON 逐条插入，不构建整库内存对象），
 * 不写 sales_idx（启动时服务端检测到索引条数不符会自动重建）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fingerprintOf } from '../server/store.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  const next = process.argv[i + 1];
  if (next && !next.startsWith('--')) { args.set(key.slice(2), next); i += 1; }
  else args.set(key.slice(2), '1');
}
const DATA_DIR = args.get('data') || process.env.DATA_DIR;
const ORDERS = Number(args.get('orders') || 80000);
const CUSTOMERS = Number(args.get('customers') || 60);
const PRODUCTS = Number(args.get('products') || 60);
const LINES = Number(args.get('lines') || 3);
if (!DATA_DIR) { console.error('缺少 --data 数据目录'); process.exit(1); }
const DB_PATH = path.join(DATA_DIR, 'qingcang.db');
if (!fs.existsSync(DB_PATH)) { console.error('数据库不存在：' + DB_PATH); process.exit(1); }

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA busy_timeout = 5000');
db.exec(`CREATE TABLE IF NOT EXISTS docs (
  kind TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, fp TEXT, PRIMARY KEY (kind, id)
) WITHOUT ROWID`);
try {
  const cols = db.prepare('PRAGMA table_info(docs)').all().map((c) => c.name);
  if (!cols.includes('fp')) db.exec('ALTER TABLE docs ADD COLUMN fp TEXT');
} catch { /* ignore */ }
db.exec('CREATE INDEX IF NOT EXISTS idx_docs_kind_seq ON docs(kind, seq)');
db.exec('CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
// 压测库允许重复执行：清掉旧的业务数据
db.exec(`DELETE FROM docs WHERE kind IN ('sales','receipts','customers','products','suppliers')`);
db.exec('DELETE FROM sales_idx');

let seq = db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM docs').get().n || 0;
const insert = db.prepare('INSERT OR REPLACE INTO docs (kind, id, seq, data, fp) VALUES (?, ?, ?, ?, ?)');
const put = (kind, row) => insert.run(kind, row.id, ++seq, JSON.stringify(row), fingerprintOf(kind, row));
const writeRoot = db.prepare("INSERT INTO blobs (key, value) VALUES ('root', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");

const rootRow = db.prepare("SELECT value FROM blobs WHERE key = 'root'").get();
const root = rootRow ? JSON.parse(rootRow.value) : {};
const admin = db.prepare("SELECT data FROM docs WHERE kind = 'users' ORDER BY seq LIMIT 1").get();
const adminUser = admin ? JSON.parse(admin.data) : { id: 'u_scale', name: '压测' };

const pad = (n, w = 3) => String(n).padStart(w, '0');
const dayISO = (offset) => new Date(Date.UTC(2026, 5, 1) + offset * 86400000).toISOString().slice(0, 10);

const suppliers = [];
for (let i = 0; i < 6; i += 1) {
  suppliers.push({
    id: `s_seed_${i}`, code: `S${pad(i + 1)}`, name: `压测供应商${pad(i + 1)}`,
    contact: '联系人', phone: `1380000${pad(i, 4)}`, address: '杭州市', note: '',
    active: true, createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
  });
}
const products = [];
for (let i = 0; i < PRODUCTS; i += 1) {
  products.push({
    id: `p_seed_${i}`, code: `SP${pad(i + 1)}`, name: `压测礼盒${pad(i + 1)}`, spec: '大盒', unit: '盒',
    category: '礼盒', supplierId: suppliers[i % suppliers.length].id,
    costPrice: 80 + (i % 20) * 5, salePrice: 200 + (i % 30) * 10, moq: 1,
    active: true, createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
  });
}
const customers = [];
for (let i = 0; i < CUSTOMERS; i += 1) {
  customers.push({
    id: `c_seed_${i}`, code: `C${pad(i + 1)}`, name: `压测客户${pad(i + 1)}`,
    contact: `联系人${pad(i + 1)}`, phone: `139${pad(i, 8)}`, address: `杭州市西湖区文一路 ${i + 1} 号`,
    note: '', type: '终端客户', settleType: '现结', creditLimit: 0, creditDays: 0,
    addresses: [], active: true, createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
  });
}

db.exec('BEGIN IMMEDIATE');
try {
  for (const rows of [['suppliers', suppliers], ['products', products], ['customers', customers]]) {
    const [kind, list] = rows;
    for (const row of list) put(kind, row);
  }
  for (let i = 0; i < ORDERS; i += 1) {
    const customer = customers[i % customers.length];
    const date = dayISO((i * 7) % 180);
    const status = i % 100 < 55 ? 'completed' : i % 100 < 75 ? 'shipped' : i % 100 < 85 ? 'processing' : i % 100 < 92 ? 'pending' : i % 100 < 97 ? 'returned' : 'cancelled';
    const lines = [];
    let goods = 0;
    for (let j = 0; j < LINES; j += 1) {
      const product = products[(i * LINES + j) % products.length];
      const qty = 1 + ((i + j) % 3);
      const amount = Math.round(product.salePrice * qty * 100) / 100;
      goods += amount;
      lines.push({
        id: `sl_${i}_${j}`, productId: product.id, code: product.code, name: product.name,
        spec: product.spec, unit: product.unit, price: product.salePrice, qty,
        returnedQty: 0, remainingQty: qty, closedRemainingQty: 0,
        amount, unitCost: product.costPrice, cost: Math.round(product.costPrice * qty * 100) / 100,
        supplierId: product.supplierId, estFreight: 0,
        // 模拟已迁移到 v4 的数据（已生成锁价记录），避免走历史迁移的 O(n²) 路径
        priceLockId: `pl_seed_${i}_${j}`,
      });
    }
    const freight = i % 5 === 0 ? 20 : 0;
    const total = Math.round((goods + freight) * 100) / 100;
    const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
    const goodsCost = lines.reduce((sum, l) => sum + l.cost, 0);
    const totalCost = Math.round((goodsCost + freight) * 100) / 100;
    // 已完成单：收款单里已有同 id 的核销（ra_seed_i），这里把 sale.payments 也带上同一条，
    // 避免 normalizeState 把 received 当成「历史收款」再补一张收款单（那是 O(n²) 迁移）
    const payments = status === 'completed'
      ? [{ id: `ra_seed_${i}`, date, amount: total, method: '微信', note: '', by: adminUser.name, at: `${date}T10:00:00.000Z` }]
      : [];
    const sale = {
      id: `so_seed_${i}`, no: `XS${date.replace(/-/g, '')}-${pad(i + 1, 5)}`, date,
      customerId: customer.id, customerName: customer.name, contact: customer.contact,
      phone: customer.phone, address: customer.address, orderGroupNo: '',
      status, lines, freight, freightCost: freight, payments,
      // 预先算好 recalc 会得到的字段，避免服务端首写对 8 万单做全量重写（指纹不一致）
      totalQty, goodsAmount: goods, totalAmount: total, totalCost,
      returnedAmount: 0, returnedCost: 0, returnedGoodsAmount: 0,
      goodsProfit: Math.round((goods - goodsCost) * 100) / 100,
      netAmount: total, netCost: totalCost,
      netProfit: Math.round((total - totalCost) * 100) / 100,
      received: status === 'completed' ? total : 0,
      lockedCost: goodsCost, estimatedProfit: Math.round((total - goodsCost - freight) * 100) / 100,
      actualCost: totalCost, actualGoodsCost: goodsCost, actualFreightCost: freight,
      profit: Math.round((total - totalCost) * 100) / 100,
      note: i % 10 === 0 ? '压测单据' : '',
      shippingCompany: ['completed', 'shipped'].includes(status) ? '顺丰' : '',
      trackingNo: ['completed', 'shipped'].includes(status) ? `SF${String(100000000000 + i)}` : '',
      shippedAt: status === 'shipped' ? `${date}T12:00:00.000Z` : '',
      createdBy: adminUser.id, createdByName: adminUser.name,
      createdAt: `${date}T09:00:00.000Z`, updatedAt: `${date}T09:00:00.000Z`,
    };
    put('sales', sale);
    // 已完成的单挂一张收款单（核销到本单），recalc 会自动回填 sale.received，避免走旧版 payments 迁移
    if (status === 'completed') {
      const receipt = {
        id: `rc_seed_${i}`, no: `SK${date.replace(/-/g, '')}-${pad(i + 1, 5)}`, date,
        customerId: customer.id, customerName: customer.name, amount: total,
        method: '微信', note: '', cancelledAt: '', cancelReason: '',
        allocations: [{ id: `ra_seed_${i}`, saleId: sale.id, saleNo: sale.no, amount: total, at: `${date}T10:00:00.000Z`, by: adminUser.name }],
        refunds: [], createdBy: adminUser.id, createdByName: adminUser.name,
        createdAt: `${date}T10:00:00.000Z`, updatedAt: `${date}T10:00:00.000Z`,
      };
      put('receipts', receipt);
    }
    if ((i + 1) % 2000 === 0) {
      db.exec('COMMIT');
      db.exec('BEGIN IMMEDIATE');
      if ((i + 1) % 20000 === 0) console.log(`  已写入 ${i + 1} 张销售单…`);
    }
  }
  root.revision = (Number(root.revision) || 1) + 1;
  root.updatedAt = new Date().toISOString();
  writeRoot.run(JSON.stringify(root));
  db.exec('COMMIT');
} catch (error) {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
  throw error;
}
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const counts = db.prepare('SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind').all();
db.close();
console.log(`完成：${ORDERS} 张销售单，${CUSTOMERS} 客户 / ${PRODUCTS} 商品 / ${suppliers.length} 供应商`);
console.log('docs 条数：', counts.map((c) => `${c.kind}=${c.n}`).join(' '));
const size = fs.statSync(DB_PATH).size;
console.log(`数据库大小：${(size / 1024 / 1024).toFixed(1)} MB`);
