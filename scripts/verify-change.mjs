/**
 * 轻仓礼盒：改动后最低限度自检。
 *
 * 用法：
 *   node scripts/verify-change.mjs
 *   node scripts/verify-change.mjs --tests
 *   node scripts/verify-change.mjs --tests --full
 *
 * 检查：
 * 1. 所有 JS/MJS 语法；
 * 2. 同一文件内重复的顶层函数声明（近期多次出现 function X {function X {）；
 * 3. 是否残留常见的“重复锚点”拼接；
 * 4. 可选运行领域/Excel 测试。
 *
 * 这个脚本不替代 E2E，也不能证明业务正确；它只负责挡住低级的文件损坏。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const SKIP = new Set(['node_modules', '.git', 'data', 'backups', 'dist']);
const files = [];

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (['.js', '.mjs'].includes(extname(entry.name))) files.push(full);
  }
}
walk(ROOT);

const errors = [];
const warnings = [];
const funcPattern = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm;

for (const file of files) {
  const rel = relative(ROOT, file);
  const code = readFileSync(file, 'utf8');
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) {
    errors.push(`${rel}: 语法错误\n${(check.stderr || '').trim()}`);
    continue;
  }

  const names = new Map();
  for (const match of code.matchAll(funcPattern)) {
    const name = match[1];
    names.set(name, (names.get(name) || 0) + 1);
  }
  for (const [name, count] of names) {
    if (count > 1) warnings.push(`${rel}: 函数 ${name} 出现 ${count} 次（确认是否不同作用域；同名顶层声明通常意味着拼接损坏）`);
  }

  if (/function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*function\s+\1\s*\(/.test(code)) {
    errors.push(`${rel}: 检测到相邻重复函数头`);
  }
  if (/\+anchor\s*\+\s*anchor/.test(code)) {
    errors.push(`${rel}: 检测到重复 anchor 拼接`);
  }
}

console.log(`检查 ${files.length} 个 JS/MJS 文件`);
if (warnings.length) {
  console.log('\n警告：');
  for (const warning of warnings) console.log(`- ${warning}`);
}

if (process.argv.includes('--tests')) {
  for (const test of ['tests/domain.test.mjs', 'tests/excel.test.mjs']) {
    console.log(`\n运行 ${test} ...`);
    const result = spawnSync(process.execPath, [test], { stdio: 'inherit', cwd: ROOT });
    if (result.status !== 0) errors.push(`${test} 失败`);
  }
}

if (errors.length) {
  console.error('\n失败：');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}
console.log('\n通过：语法和低级文件损坏检查');
