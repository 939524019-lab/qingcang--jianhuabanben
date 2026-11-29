# 一条命令把本机改动推到云服务器（Windows 上用）
#
# 用法（在 E:\春节进销存系统 里）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\轻仓礼盒\app\deploy\update.ps1
#
# 依赖：本机 ~/.ssh/config 里有一个主机别名 qingcang（HostName 43.132.174.246 / User ubuntu / BatchMode yes），
#       以及部署公钥已经在服务器的 authorized_keys 里。
#
# 做的事：
#   1. 服务器上备份 db.json（带时间戳）
#   2. 打包本机 app 源码（排除 node_modules / data / logs / data-backup-* / _backup-pre-*）
#   3. scp 上传并解压覆盖代码目录（/opt/qingcang-app 是符号链接）
#   4. docker compose 重新构建 + 启动（数据在 /srv/qingcang-data，不受影响）
#   5. 打 /api/health 验证

param(
  [string]$HostAlias = "qingcang",
  [string]$AppDir = "/opt/qingcang-app",
  [string]$DataDir = "/srv/qingcang-data",
  [string]$ComposeFile = "docker-compose.deploy.yml",
  [string]$LocalApp = "$PSScriptRoot\.."
)

$ErrorActionPreference = "Stop"
$LocalApp = (Resolve-Path $LocalApp).Path
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$tmp = Join-Path $env:TEMP ("qingcang-code-" + $stamp + ".tgz")

$backupCmd = "sudo cp -a $DataDir/db.json $DataDir/db.json.bak-$stamp; ls -lh $DataDir/db.json.bak-$stamp"
$deployCmd = "set -e; sudo tar -xzf /tmp/qingcang-code.tgz -C $AppDir; rm -f /tmp/qingcang-code.tgz; cd $AppDir; sudo docker compose -f $ComposeFile up -d --build 2>&1 | tail -6"
$healthCmd = "curl -s http://127.0.0.1/api/health; echo"

Write-Host "== 1/5 服务器上备份数据 ==" -ForegroundColor Cyan
ssh $HostAlias $backupCmd

Write-Host "== 2/5 打包本机源码（不含 node_modules / data / logs）==" -ForegroundColor Cyan
Push-Location $LocalApp
tar -czf $tmp --exclude node_modules --exclude data --exclude logs --exclude "data-backup-*" --exclude "_backup-pre-*" .
Pop-Location
$sizeKb = [math]::Round((Get-Item $tmp).Length / 1KB, 1)
Write-Host "   包大小：$sizeKb KB"

Write-Host "== 3/5 上传 ==" -ForegroundColor Cyan
scp $tmp ($HostAlias + ":/tmp/qingcang-code.tgz")

Write-Host "== 4/5 服务器上解压 + 重新构建 + 启动（1-2 分钟）==" -ForegroundColor Cyan
ssh $HostAlias $deployCmd

Write-Host "== 5/5 健康检查 ==" -ForegroundColor Cyan
Start-Sleep -Seconds 3
ssh $HostAlias $healthCmd

Remove-Item $tmp -Force -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "完成：/api/health 里的 version 应该是新版本，customers/products/users 数量不变。" -ForegroundColor Green
Write-Host "回滚数据：把 $DataDir/db.json.bak-$stamp 复制回 db.json，再重启容器。" -ForegroundColor DarkGray
