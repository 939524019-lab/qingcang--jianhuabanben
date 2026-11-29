@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================
echo 轻仓礼盒 - 改动自检
echo 检查语法、重复函数、领域测试、Excel测试
echo ========================================
"C:\Users\dell\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts\verify-change.mjs --tests
echo.
pause
