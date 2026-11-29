/**
 * 轻仓礼盒：数据关系不变量检查（只读）。
 *
 * 用法：
 *   node scripts/check-data-invariants.mjs
 *   node scripts/check-data-invariants.mjs --data "E:\...\qingcang.db"
 *
 * 默认只检查简化试验库，不会指向线上 4173。
 */
import { existsSync } from 'node:fs';
import { openStore, loadFromStore } from '../server/store.mjs';
import { createEmptyState, normalizeState } from '../shared/domain.mjs';

const args = process.argv.slice(2);
const dataIndex = args.indexOf('--data');
const dbPath = dataIndex >= 0 ? args[dataIndex + 1] : (process.env.DATA_DB || 'E:\\春节进销存系统\\轻仓礼盒数据-简化试验\\qingcang.db');

if (!existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(2);
}

const store = openStore(dbPath);
const state = normalizeState(loadFromStore(store, createEmptyState()));
const errors = [];
const warnings = [];

function addError(message) { errors.push(message); }
function addWarning(message) { warnings.push(message); }
function duplicates(rows, field) {
  const map = new Map();
  for (const row of rows || []) {
    const value = String(row[field] || '').trim();
    if (!value) continue;
    map.set(value, (map.get(value) || 0) + 1);
  }
  return [...map.entries()].filter(([, count]) => count > 1);
}

for (const [kind, rows] of Object.entries({
  sales: state.sales, purchases: state.purchases, receipts: state.receipts,
  packages: state.packages, returnOrders: state.returnOrders,
})) {
  for (const [no, count] of duplicates(rows, 'no')) addError(`${kind} 单号重复：${no} × ${count}`);
}

const saleById = new Map((state.sales || []).map((s) => [s.id, s]));
const purchaseIds = new Set((state.purchases || []).map((p) => p.id));

for (const pkg of state.packages || []) {
  if (!saleById.has(pkg.salesOrderId)) addError(`包裹 ${pkg.no} 找不到销售单 ${pkg.salesOrderId}`);
  if (pkg.purchaseId && !purchaseIds.has(pkg.purchaseId)) addWarning(`包裹 ${pkg.no} 的采购单 ${pkg.purchaseId} 不存在`);
}

for (const po of state.purchases || []) {
  if (po.salesId && !saleById.has(po.salesId)) addError(`采购单 ${po.no} 找不到销售单 ${po.salesId}`);
}

for (const receipt of state.receipts || []) {
  if (receipt.cancelledAt) continue;
  let allocated = 0;
  for (const alloc of receipt.allocations || []) {
    allocated += Number(alloc.amount || 0);
    if (!saleById.has(alloc.saleId)) addError(`收款单 ${receipt.no} 有孤儿核销：销售单 ${alloc.saleNo || alloc.saleId}`);
    if (!(Number(alloc.amount) > 0)) addError(`收款单 ${receipt.no} 核销金额异常：${alloc.amount}`);
  }
  const refunded = (receipt.refunds || []).reduce((sum, x) => sum + Number(x.amount || 0), 0);
  if (allocated + refunded > Number(receipt.amount || 0) + 0.005) {
    addError(`收款单 ${receipt.no} 核销+退款 ${allocated + refunded} 超过收款 ${receipt.amount}`);
  }
}

for (const [key, value] of Object.entries(state.sequences || {})) {
  if (typeof value !== 'number' || value < 0) addError(`编号序列 ${key} 非法：${value}`);
}

console.log(`检查数据库：${dbPath}`);
console.log(`销售 ${state.sales?.length || 0} / 采购 ${state.purchases?.length || 0} / 收款 ${state.receipts?.length || 0} / 包裹 ${state.packages?.length || 0} / 核销台账 ${state.receiptAllocations?.length || 0}`);
if (warnings.length) {
  console.log('\n警告：');
  for (const warning of warnings) console.log(`- ${warning}`);
}
if (errors.length) {
  console.error('\n错误：');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log('\n数据关系检查通过');
