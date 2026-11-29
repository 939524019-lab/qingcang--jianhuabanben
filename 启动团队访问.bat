@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 轻仓礼盒 - 团队访问模式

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

echo 未找到 Node.js。请安装 Node.js 18 或更高版本。
pause
exit /b 1

:run
echo.
echo 正在启动团队访问模式...
echo 本机访问：http://127.0.0.1:4173
echo 数据目录：E:\春节进销存系统\轻仓礼盒数据
echo 其他成员请使用本机局域网 IP 或 Tailscale IP 访问。
echo 启动日志里会打印可访问地址。
echo.
echo 建议仅在公司局域网 / Tailscale 内使用，不要直接把端口暴露到公网。
echo 使用期间请不要关闭此窗口。
echo.
set "HOST=0.0.0.0"
"%NODE_EXE%" server.js
echo.
echo 系统已停止。
pause

