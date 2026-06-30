#Requires -Version 5.1
# PM2 Windows Service entry — God daemon + optional resurrect; keep service alive via pm2 ping watchdog.
$ErrorActionPreference = "Stop"

$Pm2Root = "C:\pm2"
$Pm2Home = Join-Path $Pm2Root "home"
$NpmPrefix = Join-Path $Pm2Root "npm"
$Pm2Cmd = Join-Path $NpmPrefix "pm2.cmd"
$DumpFile = Join-Path $Pm2Home "dump.pm2"
$WatchdogSec = 10

$env:PM2_HOME = $Pm2Home
if ($env:Path -notlike "*$NpmPrefix*") {
  $env:Path = "$NpmPrefix;$env:Path"
}

function Find-NodeExe {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) { return $node.Source }
  foreach ($candidate in @(
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
  )) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  throw "Node.js not found"
}

function Find-Pm2DaemonScript {
  param([Parameter(Mandatory)][string]$Pm2ModuleRoot)
  foreach ($relative in @("lib\Daemon.js", "lib\God\Daemon.js")) {
    $path = Join-Path $Pm2ModuleRoot $relative
    if (Test-Path -LiteralPath $path) { return $path }
  }
  throw "PM2 daemon script not found under $Pm2ModuleRoot"
}

function Test-Pm2Responding {
  & $Pm2Cmd ping 2>$null | Out-Null
  return ($LASTEXITCODE -eq 0)
}

function Wait-Pm2Ready {
  param([int]$MaxSeconds = 60)
  if (-not (Test-Path -LiteralPath $Pm2Cmd)) {
    throw "Missing $Pm2Cmd"
  }
  for ($i = 0; $i -lt $MaxSeconds; $i++) {
    if (Test-Pm2Responding) { return $true }
    Start-Sleep -Seconds 1
  }
  return $false
}

function Start-Pm2GodDaemon {
  param([Parameter(Mandatory)][string]$NodeExe, [Parameter(Mandatory)][string]$DaemonJs)
  # Daemon.js forks; the node process exits while PM2 keeps running in the background.
  Start-Process -FilePath $NodeExe `
    -ArgumentList "`"$DaemonJs`"" `
    -WorkingDirectory $Pm2Home `
    -WindowStyle Hidden | Out-Null
}

function Invoke-Pm2ResurrectIfNeeded {
  if (-not (Test-Path -LiteralPath $DumpFile)) {
    Write-Host "[pm2-service] No dump.pm2 yet; skipping resurrect"
    return
  }

  Write-Host "[pm2-service] Restoring saved process list from $DumpFile"
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $output = & $Pm2Cmd resurrect 2>&1
    foreach ($line in @($output)) {
      if ($null -ne $line) { Write-Host $line }
    }
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[pm2-service] pm2 resurrect exit $LASTEXITCODE"
    }
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Ensure-Pm2DaemonRunning {
  param([Parameter(Mandatory)][string]$NodeExe, [Parameter(Mandatory)][string]$DaemonJs)

  if (Test-Pm2Responding) {
    Write-Host "[pm2-service] PM2 daemon already responding"
    return
  }

  Write-Host "[pm2-service] Starting God daemon from $DaemonJs"
  Start-Pm2GodDaemon -NodeExe $NodeExe -DaemonJs $DaemonJs
  if (-not (Wait-Pm2Ready)) {
    throw "PM2 daemon did not become ready within 60 seconds"
  }
  Write-Host "[pm2-service] PM2 daemon is ready"
}

New-Item -ItemType Directory -Force -Path $Pm2Home | Out-Null

$nodeExe = Find-NodeExe
$pm2Module = Join-Path $NpmPrefix "node_modules\pm2"
if (-not (Test-Path -LiteralPath (Join-Path $pm2Module "package.json"))) {
  throw "PM2 is not installed under $NpmPrefix. Run pm2-windows/install first."
}

$daemonJs = Find-Pm2DaemonScript -Pm2ModuleRoot $pm2Module

Ensure-Pm2DaemonRunning -NodeExe $nodeExe -DaemonJs $daemonJs
Invoke-Pm2ResurrectIfNeeded

Write-Host "[pm2-service] Watchdog active (ping every ${WatchdogSec}s)"

while ($true) {
  Start-Sleep -Seconds $WatchdogSec
  if (Test-Pm2Responding) { continue }

  Write-Host "[pm2-service] PM2 daemon not responding; restarting..."
  try {
    Ensure-Pm2DaemonRunning -NodeExe $nodeExe -DaemonJs $daemonJs
    Invoke-Pm2ResurrectIfNeeded
  } catch {
    Write-Host "[pm2-service] Restart failed: $($_.Exception.Message)"
  }
}
