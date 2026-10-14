@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

rem Upload repo-root commands\*.zip to the control-plane packages bucket.
rem Requires AWS CLI and credentials/permissions on this machine only.

set "COMMANDS_DIR=%~dp0..\commands"
set "S3_URI=s3://infra-agent-platform-packages/commands/"

echo Upload all command packages
echo   Local:  %COMMANDS_DIR%\*.zip and %COMMANDS_DIR%\win\*.zip %COMMANDS_DIR%\AL2023\*.zip
echo   Remote: %S3_URI%
echo.

where aws >nul 2>&1
if errorlevel 1 (
  echo [ERR] AWS CLI not found on PATH. Install AWS CLI and configure credentials.
  exit /b 1
)

if not exist "%COMMANDS_DIR%\" (
  echo [ERR] Commands directory not found: %COMMANDS_DIR%
  echo        Run build-all.bat first.
  exit /b 1
)

set "COUNT=0"
set "FAILED=0"

for %%F in ("%COMMANDS_DIR%\*.zip") do (
  if exist "%%~fF" (
    set /a COUNT+=1
    echo ==^> aws s3 cp "%%~nxF" %S3_URI%
    aws s3 cp "%%~fF" "%S3_URI%%%~nxF"
    if errorlevel 1 (
      echo [ERR] Failed uploading %%~nxF
      set /a FAILED+=1
    ) else (
      echo [OK]  %%~nxF
    )
    echo.
  )
)

for %%P in (win AL2023) do (
  if exist "%COMMANDS_DIR%\%%P\" (
    for %%F in ("%COMMANDS_DIR%\%%P\*.zip") do (
      if exist "%%~fF" (
        set /a COUNT+=1
        echo ==^> aws s3 cp "%%P/%%~nxF" %S3_URI%%%P/
        aws s3 cp "%%~fF" "%S3_URI%%%P/%%~nxF"
        if errorlevel 1 (
          echo [ERR] Failed uploading %%P/%%~nxF
          set /a FAILED+=1
        ) else (
          echo [OK]  %%P/%%~nxF
        )
        echo.
      )
    )
  )
)

if !COUNT!==0 (
  echo [ERR] No zip files found in %COMMANDS_DIR%
  echo       Run build-all.bat first.
  exit /b 1
)

if !FAILED! NEQ 0 (
  echo Finished with !FAILED! failures out of !COUNT! files.
  exit /b 1
)

echo Uploaded !COUNT! files to %S3_URI%
exit /b 0
