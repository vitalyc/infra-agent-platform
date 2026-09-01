@echo off
setlocal EnableExtensions
cd /d "%~dp0"

net session >nul 2>&1
if errorlevel 1 (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs"
  exit /b %ERRORLEVEL%
)

set "PS_ARGS="
echo %* | findstr /i /c:"--silent" >nul
if not errorlevel 1 set "PS_ARGS=-Silent"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_infra_agent.ps1" %PS_ARGS%
set "RESULT=%ERRORLEVEL%"

if not "%RESULT%"=="0" (
  echo Installation failed with exit code %RESULT%. See install.log.
) else (
  echo Installation completed successfully.
)

echo %* | findstr /i /c:"--silent" >nul
if errorlevel 1 pause
exit /b %RESULT%
