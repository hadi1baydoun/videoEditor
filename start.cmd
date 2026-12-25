@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start.ps1 %*
if errorlevel 1 if not defined AVF_NO_PAUSE pause
exit /b %errorlevel%
