@echo off
:: Opens LoL Remote as a small app window. Closing the window stops it.
:: For the lightweight console version, use "LoL Remote (console).bat".
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process node -ArgumentList 'server.js','--app' -WorkingDirectory '%~dp0.' -WindowStyle Hidden"
