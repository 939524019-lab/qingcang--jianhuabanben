@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 轻仓礼盒 - 使用期间请保留此窗口

rem v2.72（T26）：端口占用护栏，避免两个实例抢 4173
netstat -ano | findstr ":4173" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo 4173 已被占用：可能已经启动过了，或旧窗口还开着。
  echo 直接打开 http://127.0.0.1:4173 即可；要重启请先关闭旧窗口。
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

if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
  set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
  goto run
)

echo.
echo 未找到 Node.js，无法启动轻仓礼盒。
echo 请安装 Node.js 18 或更高版本后重试。
echo.
pause
exit /b 1

:run
echo.
echo 正在启动轻仓礼盒...
echo 本机访问：http://127.0.0.1:4173
echo 数据目录：E:\春节进销存系统\轻仓礼盒数据
echo 使用期间请不要关闭此窗口；关闭窗口即停止系统。
echo.
set "HOST=127.0.0.1"
"%NODE_EXE%" server.js
echo.
echo 系统已停止。数据保存在 E:\春节进销存系统\轻仓礼盒数据。
pause

