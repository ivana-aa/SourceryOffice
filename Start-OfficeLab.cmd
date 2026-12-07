@echo off
setlocal
cd /d "%~dp0"
if not exist "desktop\main.cjs" (
  echo OfficeLab desktop entry is missing. Restore or rebuild this project.
  pause
  exit /b 1
)
if not exist "dist\index.html" (
  echo Build the interface first with: npm run build
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron runtime is missing. See README.md for setup instructions.
  pause
  exit /b 1
)
set ELECTRON_RUN_AS_NODE=
start "OfficeLab" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
