@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title MORAI - Regenerate pairing code
node lib\manage-pairing.mjs regenerate
set "MORAI_EXIT=%errorlevel%"
pause
exit /b %MORAI_EXIT%
