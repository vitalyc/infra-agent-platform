@echo off
REM Put a shortcut to this file in shell:startup so the operator gets an automatic popup when DevOps queues a gated job.
cd /d "%~dp0"
if not defined INFRA_AGENT_UI_BEARER_TOKEN set INFRA_AGENT_UI_BEARER_TOKEN=sample-agent-ui-token-dev
if not defined INFRA_AGENT_SERVICE_URL set INFRA_AGENT_SERVICE_URL=http://127.0.0.1:42873
node poll-open.mjs
