@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
if not exist ".venv\Scripts\python.exe" (
  echo Run the application once to create the Python environment.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -X utf8 -m fishing.email_config
set "mail_setup_status=%errorlevel%"
pause
exit /b %mail_setup_status%
