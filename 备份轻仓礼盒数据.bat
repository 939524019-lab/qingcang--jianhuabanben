@echo off
chcp 65001 >nul
setlocal
rem 2026-11-25 起数据固定在 E 盘（C 盘旧目录已停用，只作历史留档）
set "SRC=E:\春节进销存系统\轻仓礼盒数据"
if not exist "%SRC%\db.json" (
  echo 找不到数据文件：%SRC%\db.json
  echo 请确认轻仓礼盒数据目录是否被移动过。
  pause
  exit /b 1
)
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "STAMP=%%i"
set "DEST=%~dp0轻仓礼盒数据备份\%STAMP%"
mkdir "%DEST%" >nul 2>nul
xcopy "%SRC%" "%DEST%" /E /I /H /Y >nul
echo 已备份到：
echo %DEST%
echo.
pause
