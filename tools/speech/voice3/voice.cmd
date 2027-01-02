@echo off
setlocal
set "PYTHONIOENCODING=utf-8"
set "HF_HUB_OFFLINE=1"
set "OPENBLAS_NUM_THREADS=1"
"%~dp0..\open-speech\runtime\python\python.exe" -B -X utf8 -u "%~dp0voice.py" %*
exit /b %ERRORLEVEL%
