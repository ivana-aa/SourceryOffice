@echo off
setlocal
cd /d "%~dp0"
if exist "%~dp0SourceryOffice.exe" (
  start "SourceryOffice" "%~dp0SourceryOffice.exe" %*
) else (
  call "%~dp0Start-OfficeLab.cmd"
)
