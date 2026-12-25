@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 24 is needed. Install it from https://nodejs.org
  echo or run:  winget install OpenJS.NodeJS.LTS
  echo Then open this file again.
  pause
  exit /b 1
)
node scripts\setup.mjs %*
set "result=%errorlevel%"
if not defined AVF_NO_PAUSE pause
exit /b %result%
