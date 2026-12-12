@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title MORAI - Toggle long-term pairing
node lib\manage-pairing.mjs toggle
set "MORAI_EXIT=%errorlevel%"
pause
exit /b %MORAI_EXIT%
