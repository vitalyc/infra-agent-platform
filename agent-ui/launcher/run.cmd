@echo off
REM Startup / manual entry: spawn launcher with NO console, then exit.
REM Named run.cmd (not start.cmd) because CMD's built-in START command shadows start.cmd.
REM Users used to close the visible cmd window and kill the launcher.
REM For a visible debug console: run.cmd --foreground
cd /d "%~dp0"
if /I "%~1"=="--foreground" goto :foreground

if not exist "%~dp0start-hidden.ps1" (
  echo Missing start-hidden.ps1 in %~dp0
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0start-hidden.ps1"
exit /b %ERRORLEVEL%

:foreground
if not defined INFRA_AGENT_UI_BEARER_TOKEN set INFRA_AGENT_UI_BEARER_TOKEN=sample-agent-ui-token-dev
if not defined INFRA_AGENT_SERVICE_URL set INFRA_AGENT_SERVICE_URL=http://127.0.0.1:42873
node poll-open.mjs
