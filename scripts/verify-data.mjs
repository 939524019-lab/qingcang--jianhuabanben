/**
 * 数据自检 / 恢复后校验（v2.72 / T23）
 *
 * 用法：
 *   node scripts/verify-data.mjs                       # 默认检查 E:\春节进销存系统\轻仓礼盒数据\db.json
 *   node scripts/verify-data.mjs "D:\某份备份\db.json"  # 检查指定文件（比如从 backups 里挑一份）
 *   $env:DATA_DIR="..."; node scripts/verify-data.mjs   # 也可以走 DATA_DIR
 *
 * 检查项：JSON 可解析、schema 版本、必需集合、关键字段、余额/收款交叉校验（domain.validateState）。
 * 退出码：0 = 全部通过；1 = 有问题。
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeState, validateState, customerBalance, SCHEMA_VERSION } from '../shared/domain.mjs';

const defaultPath = process.env.DATA_DIR
  ? path.join(process.env.DATA_DIR, 'db.json')
  : 'E:\\春节进销存系统\\轻仓礼盒数据\\db.json';
const file = process.argv[2] || defaultPath;

const problems = [];
const notes = [];
const check = (name, cond, detail = '') => {
  if (cond) notes.push(`OK   ${name}${detail ? ' · ' + detail : ''}`);
  else problems.push(`${name}${detail ? ' · ' + detail : ''}`);
};

if (!fs.existsSync(file)) {
  console.error(`找不到数据文件：${file}`);
  process.exit(1);
}

let raw;
try {
  raw = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`不是有效 JSON：${error.message}`);
  process.exit(1);
}

check('schema 版本', Number(raw.version) === SCHEMA_VERSION, `文件 v${raw.version} / 当前 v${SCHEMA_VERSION}`);
check('revision 存在', Number.isFinite(Number(raw.revision)), `revision=${raw.revision}`);
check('更新时间的格式', typeof raw.updatedAt === 'string', raw.updatedAt || '(空)');

const state = normalizeState(raw);
const required = ['users', 'customers', 'suppliers', 'products', 'sales', 'purchases', 'receipts', 'packages'];
for (const key of required) {
  check(`集合 ${key}`, Array.isArray(state[key]), `${(state[key] || []).length} 条`);
}

check('至少有一个成员', state.users.length > 0, `${state.users.length} 人`);
check('成员都有角色', state.users.every((u) => ['admin', 'sales', 'readonly'].includes(u.role)));

const orphanSales = state.sales.filter((s) => !state.customers.some((c) => c.id === s.customerId));
check('销售单都能找到客户', orphanSales.length === 0, orphanSales.slice(0, 3).map((s) => s.no).join(','));
const orphanPurchases = state.purchases.filter((p) => p.salesId && !state.sales.some((s) => s.id === p.salesId));
check('采购单关联的销售单存在', orphanPurchases.length === 0, orphanPurchases.slice(0, 3).map((p) => p.no).join(','));
const orphanPkgs = state.packages.filter((p) => !state.sales.some((s) => s.id === p.salesOrderId));
check('包裹都能找到销售单', orphanPkgs.length === 0, orphanPkgs.slice(0, 3).map((p) => p.no).join(','));

// domain 层自带的一致性校验（金额勾稽、余额、核销上限等）
const validated = validateState(state);
if (validated && validated.ok === false) {
  check('domain 一致性校验', false, validated.error || '失败');
} else {
  check('domain 一致性校验', true);
}

// 余额抽样：钱不能是 NaN
let badBalance = 0;
for (const c of state.customers) {
  const bal = customerBalance(state, c.id);
  if (!Number.isFinite(bal)) badBalance += 1;
}
check('客户余额都是有效数字', badBalance === 0, `${badBalance} 个异常`);

const stats = {
  成员: state.users.length,
  客户: state.customers.length,
  供应商: state.suppliers.length,
  商品: state.products.length,
  销售单: state.sales.length,
  采购单: state.purchases.length,
  收款单: (state.receipts || []).length,
  包裹: (state.packages || []).length,
  退货单: (state.returnOrders || []).length,
  审计条数: (state.audit || []).length,
};

console.log(`检查文件：${file}`);
console.log(`revision ${raw.revision} · ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
for (const line of notes) console.log('  ' + line);
if (problems.length) {
  console.log(`\n发现 ${problems.length} 个问题：`);
  for (const p of problems) console.log('  ✖ ' + p);
  process.exit(1);
}
console.log('\n全部检查通过 ✅');
