@echo off
setlocal
cd /d "%~dp0"
call :check_node
if errorlevel 1 (
  where winget.exe >nul 2>&1
  if errorlevel 1 goto missing_node
  echo Installing Node.js LTS and npm...
  winget install --id OpenJS.NodeJS.LTS --exact --source winget
  if errorlevel 1 goto missing_node
  set "PATH=%ProgramFiles%\nodejs;%PATH%"
  call :check_node
  if errorlevel 1 goto missing_node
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
exit /b 0

:check_node
node -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>20||(major===20&&minor>=12)?0:1)" >nul 2>&1
if errorlevel 1 exit /b 1
where npm.cmd >nul 2>&1
exit /b %ERRORLEVEL%

:missing_node
echo Node.js 20.12 or newer with npm is required. Install the official Node.js LTS from https://nodejs.org/ and reopen this launcher.
pause
exit /b 1
