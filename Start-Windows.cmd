@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 20.12 or later with npm, then reopen this launcher.
  pause
  exit /b 1
)
if not exist "node_modules\tsx\package.json" goto setup
node --import tsx tools\launch.ts
if "%ERRORLEVEL%"=="75" goto setup
goto finish

:setup
call npm.cmd ci --include=optional
if errorlevel 1 goto finish
node --import tsx tools\launch.ts --dependencies-installed

:finish
if errorlevel 1 (
  pause
  exit /b 1
)
