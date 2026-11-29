@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
title 轻仓礼盒 - 恢复数据
rem 2026-11-25 起数据固定在 E 盘（C 盘旧目录已停用，只作历史留档）
set "DATA=E:\春节进销存系统\轻仓礼盒数据"
set "BACKUPS=%DATA%\backups"

echo.
echo 请先关闭正在运行的轻仓礼盒窗口（否则恢复后会被运行中的进程覆盖）。
echo 数据目录：%DATA%
echo.
pause

if not exist "%DATA%" mkdir "%DATA%" >nul 2>nul
if not exist "%BACKUPS%" (
  echo 还没有自动备份。请先正常使用一段时间，系统会在每次保存前自动备份。
  pause
  exit /b 1
)

echo.
echo 可恢复的备份（按时间从新到旧）：
echo.
set /a N=0
for /f "delims=" %%f in ('dir /b /o-d "%BACKUPS%\*.json" 2^>nul') do (
  set /a N+=1
  set "FILE[!N]!=%%f"
  echo   !N!.  %%f
)
if %N%==0 (
  echo 没有找到备份文件。
  pause
  exit /b 1
)
echo.
set /p PICK=请输入要恢复的编号（直接回车取消）：
if "%PICK%"=="" exit /b 0
if not defined FILE[%PICK%] (
  echo 编号不对。
  pause
  exit /b 1
)

set "CHOSEN=!FILE[%PICK%]!"
echo.
echo 即将用这个备份覆盖当前数据：
echo   %BACKUPS%\%CHOSEN%
echo.
set /p OK=确认恢复请输入 YES：
if /i not "%OK%"=="YES" (
  echo 已取消。
  pause
  exit /b 0
)

if exist "%DATA%\db.json" (
  for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "STAMP=%%i"
  copy /y "%DATA%\db.json" "%DATA%\db-before-restore-!STAMP!.json" >nul
  echo 已先把当前数据另存为 db-before-restore-!STAMP!.json
)

copy /y "%BACKUPS%\%CHOSEN%" "%DATA%\db.json" >nul
echo.
echo 恢复完成。请重新启动轻仓礼盒（启动系统.bat 或 启动团队访问.bat）。
echo.
pause
