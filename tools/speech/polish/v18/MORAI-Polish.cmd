@echo off
setlocal
set "PYTHON=%~dp0..\open-speech\runtime\python\python.exe"
if not exist "%PYTHON%" (
  echo Missing local Python runtime. See model\README.md
  exit /b 1
)
"%PYTHON%" -B -X utf8 "%~dp0local.py" %*
exit /b %errorlevel%
