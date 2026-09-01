#Requires -Version 5.1
# Launch poll-open.mjs + session-tasks.mjs with no console window (Startup / manual run.cmd).
# Start-Process -WindowStyle Hidden so users cannot close a cmd window and kill the launcher.
$ErrorActionPreference = "Stop"

$launcherDir = $PSScriptRoot
$pollScript = Join-Path $launcherDir "poll-open.mjs"
$sessionScript = Join-Path $launcherDir "session-tasks.mjs"
if (-not (Test-Path -LiteralPath $pollScript)) {
  throw "Missing poll-open.mjs at $pollScript"
}

function Read-DotEnvKey {
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][string]$Key
  )
  if (-not (Test-Path -LiteralPath $Path)) { return "" }
  foreach ($line in Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue) {
    $work = $line
    $hash = $work.IndexOf("#")
    if ($hash -ge 0) { $work = $work.Substring(0, $hash) }
    $work = $work.Trim()
    if (-not $work) { continue }
    $eq = $work.IndexOf("=")
    if ($eq -le 0) { continue }
    $k = $work.Substring(0, $eq).Trim()
    if ($k -ne $Key) { continue }
    $v = $work.Substring($eq + 1).Trim()
    if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    return $v
  }
  return ""
}

function Get-SharedEnvPath {
  if ($env:INFRA_AGENT_ENV_FILE -and (Test-Path -LiteralPath $env:INFRA_AGENT_ENV_FILE)) {
    return $env:INFRA_AGENT_ENV_FILE
  }
  $installShared = "C:\infra-agent\shared\.env"
  if (Test-Path -LiteralPath $installShared) { return $installShared }
  $releaseShared = Join-Path (Split-Path (Split-Path $launcherDir -Parent) -Parent) "shared\.env"
  if (Test-Path -LiteralPath $releaseShared) { return $releaseShared }
  $serviceEnv = Join-Path (Split-Path (Split-Path $launcherDir -Parent) -Parent) "agent-service\.env"
  if (Test-Path -LiteralPath $serviceEnv) { return $serviceEnv }
  return $null
}

$sharedEnv = Get-SharedEnvPath
if ($sharedEnv) {
  if (-not $env:INFRA_AGENT_UI_BEARER_TOKEN) {
    $bearer = Read-DotEnvKey -Path $sharedEnv -Key "AGENT_UI_BEARER_TOKEN"
    if (-not $bearer) {
      $bearer = Read-DotEnvKey -Path $sharedEnv -Key "INFRA_AGENT_UI_BEARER_TOKEN"
    }
    if ($bearer) { $env:INFRA_AGENT_UI_BEARER_TOKEN = $bearer }
  }
  if (-not $env:INFRA_AGENT_SERVICE_URL) {
    $bind = Read-DotEnvKey -Path $sharedEnv -Key "AGENT_LOCAL_BIND"
    if (-not $bind) { $bind = "127.0.0.1" }
    $port = Read-DotEnvKey -Path $sharedEnv -Key "AGENT_LOCAL_PORT"
    if (-not $port) { $port = "42873" }
    if ((Read-DotEnvKey -Path $sharedEnv -Key "AGENT_LOCAL_PORT") -or (Read-DotEnvKey -Path $sharedEnv -Key "AGENT_LOCAL_BIND")) {
      $env:INFRA_AGENT_SERVICE_URL = "http://${bind}:${port}"
    }
  }
}

if (-not $env:INFRA_AGENT_SERVICE_URL) {
  $env:INFRA_AGENT_SERVICE_URL = "http://127.0.0.1:42873"
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw "node.exe not found on PATH"
}

function Stop-StaleLauncherNodes {
  # No CIM/Get-CimInstance here: that hung on Server 2025 and left this powershell.exe
  # in Task Manager after logon. Node helper uses pid files + a timed WMIC listing.
  $stopScript = Join-Path $launcherDir "stop-stale-launchers.mjs"
  if (-not (Test-Path -LiteralPath $stopScript)) { return }
  $p = Start-Process -FilePath $node.Source `
    -ArgumentList ("`"{0}`"" -f $stopScript) `
    -WorkingDirectory $launcherDir `
    -WindowStyle Hidden `
    -PassThru
  if (-not $p.WaitForExit(4000)) {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  }
}

Stop-StaleLauncherNodes

# Quote script path for spaces; Start-Process inherits env (bearer / service URL).
Start-Process -FilePath $node.Source `
  -ArgumentList ("`"{0}`"" -f $pollScript) `
  -WorkingDirectory $launcherDir `
  -WindowStyle Hidden |
  Out-Null

if (Test-Path -LiteralPath $sessionScript) {
  Start-Process -FilePath $node.Source `
    -ArgumentList ("`"{0}`"" -f $sessionScript) `
    -WorkingDirectory $launcherDir `
    -WindowStyle Hidden |
    Out-Null
}
