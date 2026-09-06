@echo off
call "%~dp0install_infra_agent.bat" --silent
exit /b %ERRORLEVEL%
