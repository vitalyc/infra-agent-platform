#Requires -Version 5.1
# Launch poll-open.mjs with no console window (Startup / manual start.cmd).
# Start-Process -WindowStyle Hidden so users cannot close a cmd window and kill the launcher.
$ErrorActionPreference = "Stop"

$launcherDir = $PSScriptRoot
$script = Join-Path $launcherDir "poll-open.mjs"
if (-not (Test-Path -LiteralPath $script)) {
  throw "Missing poll-open.mjs at $script"
}

if (-not $env:INFRA_AGENT_UI_BEARER_TOKEN) {
  $env:INFRA_AGENT_UI_BEARER_TOKEN = "sample-agent-ui-token-dev"
}
if (-not $env:INFRA_AGENT_SERVICE_URL) {
  $env:INFRA_AGENT_SERVICE_URL = "http://127.0.0.1:42873"
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw "node.exe not found on PATH"
}

# Quote script path for spaces; Start-Process inherits env (bearer / service URL).
Start-Process -FilePath $node.Source `
  -ArgumentList ("`"{0}`"" -f $script) `
  -WorkingDirectory $launcherDir `
  -WindowStyle Hidden |
  Out-Null
