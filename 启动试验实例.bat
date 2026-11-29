@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 轻仓礼盒 - 试验实例（4174，不碰线上数据）

rem 2026-11-25（v2.72 / T26）：用归档快照起一个独立实例，端口 4174，数据目录是 archive-runtime-data。
rem 线上是 4173 + E:\春节进销存系统\轻仓礼盒数据，这个脚本不会碰它。

netstat -ano | findstr ":4174" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo 4174 端口已被占用，可能已经有一个试验实例在跑。
  echo 直接打开 http://127.0.0.1:4174 看看；要重开请先关掉旧窗口。
  pause
  exit /b 1
)

where node >nul 2>nul
if not errorlevel 1 (
  set "NODE_EXE=node"
  goto run
)
if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" (
  set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
  goto run
)
if exist "%ProgramFiles%\nodejs\node.exe" (
  set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  goto run
)
echo 未找到 Node.js。
pause
exit /b 1

:run
set "PORT=4174"
set "HOST=127.0.0.1"
set "DATA_DIR=E:\春节进销存系统\轻仓礼盒\data\archive-runtime-data"
echo.
echo 试验实例启动中：http://127.0.0.1:4174
echo 数据目录：%DATA_DIR%（归档快照，可随便改）
echo 线上 4173 不受影响；关掉这个窗口即停止试验实例。
echo.
"%NODE_EXE%" server.js
echo.
echo 试验实例已停止。
pause
