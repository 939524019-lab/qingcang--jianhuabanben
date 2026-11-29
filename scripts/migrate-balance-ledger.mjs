/**
 * 客户余额总账迁移脚本（v2.54.0）
 *
 * 作用：把历史单据折算成每个客户的期初余额快照，写入 customer.openingBalance，
 *       并标记 ledgerMigrated / 升级 schemaVersion，幂等（已迁移则跳过）。
 *
 * 口径：余额 = Σ收款 + Σ退货 − Σ销售毛额 − Σ现金退款（正=预收，负=欠款）
 * 迁移不改变任何余额数字，只写历史快照作为基线；迁移前后客户余额合计必须一致。
 *
 * 用法：
 *   node scripts/migrate-balance-ledger.mjs
 *   DATA_DIR=/path/to/data node scripts/migrate-balance-ledger.mjs   （可覆盖数据目录）
 */
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  SCHEMA_VERSION,
  normalizeState,
  migrateToBalanceState,
  customerBalances,
  customerBalance,
  validateState,
} from '../shared/domain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

function resolveDataDir() {
  if (process.env.DATA_DIR) return path.resolve(process.env.DATA_DIR);
  if (process.env.INV_DATA_DIR) return path.resolve(process.env.INV_DATA_DIR);
  const canonical = path.join(os.homedir(), '轻仓礼盒数据');
  const canonicalDb = path.join(canonical, 'db.json');
  if (fsSync.existsSync(canonicalDb)) return canonical;
  return path.join(__dirname, '..', 'data');
}

const DATA_DIR = resolveDataDir();
const DB_PATH = path.join(DATA_DIR, 'db.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

async function atomicWrite(target, data) {
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmp, target);
}

async function main() {
  console.log('轻仓礼盒 · 客户余额总账迁移');
  console.log(`程序版本 ${APP_VERSION}，目标 schemaVersion ${SCHEMA_VERSION}`);
  console.log(`数据目录：${DATA_DIR}\n`);

  let raw;
  try {
    raw = JSON.parse(await fs.readFile(DB_PATH, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.error(`未找到数据库：${DB_PATH}`);
      process.exit(1);
    }
    throw new Error(`数据库不是有效 JSON：${error.message}`);
  }

  if (raw.version !== 2 && raw.version !== 3) {
    throw new Error(`数据版本不兼容（当前 ${raw.version}），仅支持 version 2 / 3`);
  }
  if (raw.ledgerMigrated === true) {
    console.log('已迁移过（ledgerMigrated=true），无需重复执行。');
    return;
  }

  const state = normalizeState(raw);
  const errors = validateState(state);
  if (errors.length) throw new Error(`数据库校验失败：${errors.slice(0, 5).join('；')}`);

  const beforeRows = customerBalances(state);
  const beforeTotal = round2(beforeRows.reduce((sum, row) => sum + row.balance, 0));

  console.log('── 迁移前客户余额 ──');
  for (const row of beforeRows) {
    console.log(`  ${row.code || '—'} ${row.name}：收款 ${round2(row.receipts)} · 退货 ${round2(row.returns)} · 销售 ${round2(row.sales)} · 退款 ${round2(row.refunds)} → 余额 ${round2(row.balance)}`);
  }
  console.log(`  客户余额合计：${beforeTotal}\n`);

  const result = migrateToBalanceState(state, { id: 'migrate', name: '迁移脚本', role: 'admin' });
  if (!result.ok) throw new Error(result.error || '迁移失败');

  const next = result.state;
  const afterRows = customerBalances(next);
  const afterTotal = round2(afterRows.reduce((sum, row) => sum + row.balance, 0));

  console.log('── 迁移后客户余额 ──');
  for (const row of afterRows) {
    console.log(`  ${row.code || '—'} ${row.name}：期初余额 ${round2(row.openingBalance)} · 当前余额 ${round2(row.balance)}`);
  }
  console.log(`  客户余额合计：${afterTotal}\n`);

  if (Math.abs(beforeTotal - afterTotal) > 0.005) {
    throw new Error(`迁移前后余额合计不一致：${beforeTotal} → ${afterTotal}`);
  }
  console.log(`✓ 迁移前后客户余额合计一致（${beforeTotal}），未产生差额。\n`);

  // 落库前再备份一次
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const backupFile = path.join(BACKUP_DIR, `db-${stamp()}-before-balance-ledger.json`);
  await fs.copyFile(DB_PATH, backupFile);
  console.log(`已备份当前数据库：${backupFile}`);

  next.revision = (Number(raw.revision) || 0) + 1;
  next.updatedAt = new Date().toISOString();
  await atomicWrite(DB_PATH, next);

  console.log(`已写入：${DB_PATH}`);
  console.log(`  schemaVersion=${next.version}，ledgerMigrated=${next.ledgerMigrated}，revision=${next.revision}`);
  console.log(`  ${result.rows.length} 个客户，余额合计 ${afterTotal} 元。`);
  console.log('迁移完成。');
}

main().catch((error) => {
  console.error('\n迁移失败：', error.message);
  process.exit(1);
});
