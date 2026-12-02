@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 20.12 or later with npm, then reopen this launcher.
  pause
  exit /b 1
)
node tools\launch.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
