@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
call npm.cmd run release -- %*
set "result=%errorlevel%"
pause
exit /b %result%
