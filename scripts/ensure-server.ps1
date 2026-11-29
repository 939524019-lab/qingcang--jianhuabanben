# 轻仓礼盒：确保本地服务在跑（开机自启 / 快捷方式调用）
# 2026-11-25 起：代码与数据都在 E 盘，4173 由这份代码启动，监听 0.0.0.0 供团队访问。
$ErrorActionPreference = 'SilentlyContinue'

$AppDir = 'E:\春节进销存系统\轻仓礼盒\app'
$Url    = 'http://127.0.0.1:4173'
$LogDir = Join-Path $AppDir 'logs'
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$LogFile = Join-Path $LogDir 'autostart.log'

function Write-Log([string]$Message) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

# 1) 已经在跑：直接打开浏览器
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 2
  if ($r.StatusCode -eq 200) {
    Write-Log "already running: $($r.Content)"
    Start-Process $Url
    exit 0
  }
} catch { }

if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'server.js'))) {
  Write-Log "ERROR: server.js not found under $AppDir"
  exit 1
}

# 2) 找 Node：PATH → DSH 内置运行时 → 常见安装目录
$candidates = @()
$cmd = Get-Command node -ErrorAction SilentlyContinue
if ($cmd) { $candidates += $cmd.Source }
$candidates += (Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe')
$candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe')
if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe') }
$Node = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $Node) {
  Write-Log 'ERROR: Node.js not found.'
  exit 1
}

# 3) 端口被占但健康检查失败：不要起第二个实例，直接打开地址
$busy = Get-NetTCPConnection -LocalPort 4173 -State Listen -ErrorAction SilentlyContinue
if ($busy) {
  Write-Log "port 4173 busy (PID $($busy.OwningProcess)), opening existing address."
  Start-Process $Url
  exit 0
}

# 4) 隐藏启动：清掉继承的环境变量，固定线上数据目录（server.js 默认已是 E 盘），团队可访问
foreach ($v in @('DATA_DIR','INV_DATA_DIR','LQC_DATA_DIR','PORT','HOST')) {
  Remove-Item "Env:$v" -ErrorAction SilentlyContinue
}
$env:PORT = '4173'
$env:HOST = '0.0.0.0'
$env:NO_OPEN = '1'
$OutLog = Join-Path $LogDir 'server-out.log'
$ErrLog = Join-Path $LogDir 'server-err.log'
$proc = Start-Process -FilePath $Node -ArgumentList 'server.js' -WorkingDirectory $AppDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog
Remove-Item Env:NO_OPEN -ErrorAction SilentlyContinue
Write-Log "started server PID=$($proc.Id) node=$Node appDir=$AppDir"

# 5) 等健康检查，然后开浏览器；顺带确认数据目录是 E 盘
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 2
    if ($r.StatusCode -eq 200) { $ok = $true; break }
  } catch { }
}
if ($ok) {
  Write-Log "health ok: $($r.Content)"
  if ($r.Content -notmatch 'E:\\\\春节进销存系统\\\\轻仓礼盒数据') {
    Write-Log 'WARN: dataDir 不是 E 盘线上目录，请检查 DATA_DIR / LQC_DATA_DIR 环境变量。'
  }
  Start-Process $Url
} else {
  Write-Log 'ERROR: health check failed after start, see server-err.log.'
}
