/**
 * 发布打包（v2.72 / T27）
 *
 * 用法（在 app/ 下）：
 *   node scripts/release.mjs            # 用 package.json 里的版本号
 *   node scripts/release.mjs 2.72.1     # 指定版本号
 *
 * 做的事：
 *   1. 把源码复制到临时目录，排除 node_modules / data / logs / data-backup-* / _backup-pre-*
 *   2. 用 PowerShell Compress-Archive 打成 zip
 *   3. 输出到 ../releases/轻仓礼盒-团队协作版-v<版本>.zip，并写同名 .sha256
 *   4. 打印文件数、体积、校验和（MANIFEST.txt 仍由人手动补，这里只保证包本身可复现）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const version = process.argv[2] || pkg.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`版本号格式不对：${version}（应为 2.72.1 这种）`);
  process.exit(1);
}

const releasesDir = path.resolve(appDir, '..', 'releases');
fs.mkdirSync(releasesDir, { recursive: true });
const zipName = `轻仓礼盒-团队协作版-v${version}.zip`;
const zipPath = path.join(releasesDir, zipName);
const shaPath = `${zipPath}.sha256`;

const exclude = [/\\node_modules(\\|$)/, /\\data(\\|$)/, /\\logs(\\|$)/, /\\data-backup-/, /\\_backup-pre-/, /\\\.pnpm(\\|$)/, /\.log$/];
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'lqc-release-'));
const stageApp = path.join(staging, `轻仓礼盒-团队协作版-v${version}`);

let fileCount = 0;
fs.cpSync(appDir, stageApp, {
  recursive: true,
  filter: (src) => {
    if (exclude.some((re) => re.test(src))) return false;
    if (fs.statSync(src).isFile()) fileCount += 1;
    return true;
  },
});

if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
/*
 * v2.76.2：不能用 Compress-Archive —— Windows PowerShell 5.1 打出来的 zip 条目分隔符是反斜杠，
 * Linux 的 unzip 会把 "deploy\docker-compose.yml" 当成一个文件名，解压出来目录全是扁平的。
 * 这里改成逐条 Add，路径统一换成 "/"。
 */
const psScript = [
  'Add-Type -AssemblyName System.IO.Compression.FileSystem',
  `$src = '${stageApp.replace(/'/g, "''")}'`,
  `$prefix = '${path.basename(stageApp).replace(/'/g, "''")}'`,
  `$zipPath = '${zipPath.replace(/'/g, "''")}'`,
  'if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }',
  "$archive = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')",
  'try {',
  '  foreach ($file in Get-ChildItem -LiteralPath $src -Recurse -File -Force) {',
  '    $rel = $prefix + "/" + ($file.FullName.Substring($src.Length + 1) -replace [regex]::Escape([string][char]92), "/")',
  '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
  '  }',
  '} finally { $archive.Dispose() }',
].join('\n');
const ps = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], { stdio: 'inherit' });
if (ps.status !== 0) {
  console.error('打包失败：zip 写入返回非 0');
  process.exit(1);
}
fs.rmSync(staging, { recursive: true, force: true });

// 自检：不能再有反斜杠条目，否则 Linux 解压会出错
{
  const check = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); $bad=@($z.Entries | Where-Object { $_.FullName -like '*\\*' }).Count; $z.Dispose(); Write-Output $bad`,
  ], { encoding: 'utf8' });
  const bad = Number(String(check.stdout || '0').trim());
  if (bad > 0) {
    console.error(`打包自检失败：有 ${bad} 个条目用了反斜杠分隔符，Linux 解压会出错`);
    process.exit(1);
  }
}

const buffer = fs.readFileSync(zipPath);
const sha = crypto.createHash('sha256').update(buffer).digest('hex');
fs.writeFileSync(shaPath, `${sha}  ${zipName}\n`, 'utf8');

const mb = (buffer.length / 1024 / 1024).toFixed(2);
console.log(`\n已生成：${zipPath}`);
console.log(`文件数（未压缩前）：${fileCount} · 压缩后：${mb} MB`);
console.log(`SHA-256：${sha}`);
console.log(`校验文件：${path.basename(shaPath)}`);
console.log(`\n解压后：pnpm install && node server.js（数据目录仍指向 E 盘线上数据，不会带数据库）。`);
