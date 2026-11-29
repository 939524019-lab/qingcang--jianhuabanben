@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================
echo 轻仓礼盒 - 数据关系检查
echo 默认检查 4174 简化试验库；不会修改数据
echo ========================================
if "%~1"=="" (
  "C:\Users\dell\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\check-data-invariants.mjs
) else (
  "C:\Users\dell\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\check-data-invariants.mjs --data "%~1"
)
echo.
pause
