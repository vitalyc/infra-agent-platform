@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

echo Building all packages under %CD%
echo Each package opens in its own PowerShell window (-NoExit so you can read errors).
echo.

set "COUNT=0"
for /d %%D in (*) do (
  if exist "%%~fD\build.ps1" (
    set /a COUNT+=1
    echo Starting %%~nxD ...
    start "build %%~nxD" powershell.exe -NoExit -NoProfile -ExecutionPolicy Bypass -File "%%~fD\build.ps1"
  )
)

if !COUNT!==0 (
  echo No subfolders with build.ps1 found.
  exit /b 1
)

echo.
echo Launched !COUNT! build window(s).
exit /b 0
