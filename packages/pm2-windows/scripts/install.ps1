#Requires -Version 5.1
# Install PM2 under C:\pm2 and register a Windows Service (boot, before login) via NSSM.
$ErrorActionPreference = "Stop"

$Pm2Root = "C:\pm2"
$Pm2Home = Join-Path $Pm2Root "home"
$NpmPrefix = Join-Path $Pm2Root "npm"
$NpmCache = Join-Path $Pm2Root "npm-cache"
$NssmExe = Join-Path $Pm2Root "nssm.exe"
$ServiceScript = Join-Path $Pm2Root "pm2-service.ps1"
$ServiceLauncher = Join-Path $Pm2Root "pm2-service.cmd"
$ServiceName = "PM2"
$Pm2Package = "pm2"

function Test-IsAdministrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Ensure-Administrator {
  if (-not (Test-IsAdministrator)) {
    throw "Administrator privileges are required to install PM2 as a Windows Service. Re-run elevated."
  }
}

function Ensure-NodeOnPath {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) { return $node.Source }
  foreach ($candidate in @(
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
  )) {
    if (Test-Path -LiteralPath $candidate) {
      $nodejsDir = Split-Path $candidate -Parent
      $env:Path = "$nodejsDir;$env:Path"
      $node = Get-Command node -ErrorAction SilentlyContinue
      if ($node) { return $node.Source }
    }
  }
  throw "Node.js not found. Install Node 18+ and ensure node is on PATH."
}

function Ensure-NpmOnPath {
  # Always resolve the Windows CMD shim explicitly. `Get-Command npm` may
  # resolve npm.ps1 first in PowerShell, which can break npm argument parsing.
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($npm) { return $npm.Source }

  $nodeDir = Split-Path (Ensure-NodeOnPath) -Parent
  $npmCmd = Join-Path $nodeDir "npm.cmd"
  if (Test-Path -LiteralPath $npmCmd) {
    $env:Path = "$nodeDir;$env:Path"
    return $npmCmd
  }
  throw "npm.cmd not found. Reinstall Node.js or add the Node.js directory to PATH."
}

function Ensure-Pm2Layout {
  New-Item -ItemType Directory -Force -Path $Pm2Root, $Pm2Home, $NpmPrefix, $NpmCache, (Join-Path $Pm2Root "logs") | Out-Null
}

function Set-Pm2MachineEnvironment {
  [Environment]::SetEnvironmentVariable("PM2_HOME", $Pm2Home, "Machine")
  $env:PM2_HOME = $Pm2Home

  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  if (-not $machinePath) { $machinePath = "" }
  if ($machinePath -notlike "*$NpmPrefix*") {
    $updated = if ($machinePath) { "$NpmPrefix;$machinePath" } else { $NpmPrefix }
    [Environment]::SetEnvironmentVariable("Path", $updated, "Machine")
  }
  if ($env:Path -notlike "*$NpmPrefix*") {
    $env:Path = "$NpmPrefix;$env:Path"
  }
}

function Copy-ServiceScript {
  if (-not $PSScriptRoot) {
    throw "Cannot resolve package root (PSScriptRoot is empty)."
  }
  foreach ($name in @("pm2-service.ps1", "pm2-service.cmd")) {
    $source = Join-Path $PSScriptRoot $name
    if (-not (Test-Path -LiteralPath $source)) {
      throw "Missing $name in package root ($source)"
    }
    $dest = Join-Path $Pm2Root $name
    Copy-Item -LiteralPath $source -Destination $dest -Force
    Write-Host "[OK] Service script -> $dest"
  }
}

function Invoke-Nssm {
  param([Parameter(Mandatory)][string[]]$NssmArgs)
  $output = & $NssmExe @NssmArgs 2>&1
  if ($output) {
    foreach ($line in @($output)) { Write-Host $line }
  }
  if ($LASTEXITCODE -ne 0) {
    throw "NSSM failed: nssm $($NssmArgs -join ' ') (exit $LASTEXITCODE)"
  }
}

function Copy-BundledNssm {
  if (-not $PSScriptRoot) {
    throw "Cannot resolve package root (PSScriptRoot is empty)."
  }
  $source = Join-Path $PSScriptRoot "nssm.exe"
  if (-not (Test-Path -LiteralPath $source)) {
    throw "Missing bundled nssm.exe in package root ($source). Rebuild pm2-windows.zip with tools/nssm.exe."
  }
  Copy-Item -LiteralPath $source -Destination $NssmExe -Force
  Write-Host "[OK] NSSM -> $NssmExe"
  return $NssmExe
}

function Ensure-Nssm {
  if (Test-Path -LiteralPath $NssmExe) {
    Write-Host "[OK] NSSM already present: $NssmExe"
    return $NssmExe
  }
  return Copy-BundledNssm
}

function Install-Pm2Package {
  $pm2Pkg = Join-Path $NpmPrefix "node_modules\pm2\package.json"
  if (Test-Path -LiteralPath $pm2Pkg) {
    Write-Host "PM2 already installed under $NpmPrefix; running npm install -g to refresh..."
  } else {
    Write-Host "Installing $Pm2Package under $NpmPrefix ..."
  }

  # npm.cmd is a Windows CMD shim. Run it through cmd.exe explicitly so
  # PowerShell never substitutes npm.ps1 or changes shim argument handling.
  $npmCmd = Ensure-NpmOnPath
  & $env:ComSpec /d /s /c "`"$npmCmd`" install --global `"$Pm2Package`" --prefix `"$NpmPrefix`" --cache `"$NpmCache`" --no-audit --no-fund"
  if ($LASTEXITCODE -ne 0) {
    throw "npm install -g $Pm2Package --prefix $NpmPrefix failed with exit code $LASTEXITCODE"
  }

  $pm2Cmd = Join-Path $NpmPrefix "pm2.cmd"
  if (-not (Test-Path -LiteralPath $pm2Cmd)) {
    throw "pm2.cmd not found at $pm2Cmd after npm install"
  }
}

function Verify-Pm2Cli {
  $pm2Cmd = Join-Path $NpmPrefix "pm2.cmd"
  if (-not (Test-Path -LiteralPath $pm2Cmd)) {
    throw "pm2.cmd not found at $pm2Cmd"
  }

  Write-Host "Testing PM2 CLI: $pm2Cmd"

  # pm2.cmd is a Windows CMD shim. Run it through cmd.exe explicitly.
  # Do not require captured stdout to contain the version: on some Windows/PowerShell
  # combinations the command succeeds but its output is not captured reliably.
  $versionLines = @(& $env:ComSpec /d /s /c "`"$pm2Cmd`" --version" 2>&1)
  $pm2ExitCode = $LASTEXITCODE

  if ($pm2ExitCode -ne 0) {
    throw "PM2 CLI test failed with exit code ${pm2ExitCode}: $($versionLines -join ' ')"
  }

  $version = (($versionLines | Where-Object { $_ -ne $null } | ForEach-Object { $_.ToString().Trim() } | Where-Object { $_ }) | Select-Object -First 1)
  if ($version) {
    Write-Host "[OK] pm2 version: $version ($pm2Cmd)"
  } else {
    Write-Host "[OK] PM2 CLI returned exit code 0 ($pm2Cmd)"
  }
  Write-Host "[OK] PM2_HOME: $Pm2Home"
}

function Remove-LegacyPm2Startup {
  $startup = Get-Command pm2-startup -ErrorAction SilentlyContinue
  if (-not $startup) { return }
  Write-Host "Removing legacy pm2-windows-startup hook..."
  & pm2-startup uninstall 2>$null | Out-Null
}

function Stop-Pm2Service {
  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $svc) { return }
  if ($svc.Status -eq "Running") {
    & $NssmExe stop $ServiceName 2>$null | Out-Null
    Start-Sleep -Seconds 2
  }
}

function Install-Pm2WindowsService {
  if (-not (Test-Path -LiteralPath $ServiceLauncher)) {
    throw "Missing service launcher: $ServiceLauncher"
  }

  $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  Stop-Pm2Service

  if ($existing) {
    Write-Host "Updating existing Windows Service '$ServiceName' ..."
    Invoke-Nssm -NssmArgs @("set", $ServiceName, "Application", $ServiceLauncher)
  } else {
    Write-Host "Registering Windows Service '$ServiceName' ..."
    Invoke-Nssm -NssmArgs @("install", $ServiceName, $ServiceLauncher)
  }

  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppDirectory", $Pm2Root)
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "DisplayName", "PM2 Process Manager")
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "Description", "PM2 daemon for infra-agent; starts at boot before user login.")
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "Start", "SERVICE_AUTO_START")
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppStdout", (Join-Path $Pm2Root "logs\service.stdout.log"))
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppStderr", (Join-Path $Pm2Root "logs\service.stderr.log"))
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppEnvironmentExtra", "PM2_HOME=$Pm2Home")
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppExit", "Default", "Restart")
  Invoke-Nssm -NssmArgs @("set", $ServiceName, "AppRestartDelay", "5000")

  Write-Host "Starting Windows Service '$ServiceName' ..."
  Invoke-Nssm -NssmArgs @("start", $ServiceName)
  Start-Sleep -Seconds 5
}

function Verify-Pm2Service {
  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $svc) {
    throw "Windows Service '$ServiceName' was not registered"
  }
  if ($svc.Status -ne "Running") {
    $status = & $NssmExe status $ServiceName 2>&1
    $stderrLog = Join-Path $Pm2Root "logs\service.stderr.log"
    $stderrTail = ""
    if (Test-Path -LiteralPath $stderrLog) {
      $stderrTail = (Get-Content -LiteralPath $stderrLog -Tail 20 -ErrorAction SilentlyContinue) -join "`n"
    }
    throw "Windows Service '$ServiceName' status is $($svc.Status), expected Running.`nNSSM: $status`n$stderrTail"
  }

  $pm2Cmd = Join-Path $NpmPrefix "pm2.cmd"
  & $pm2Cmd ping 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "pm2 ping failed after service start. Check C:\pm2\logs\service.stderr.log"
  }

  Write-Host "[OK] Windows Service '$ServiceName' is Running"
  Write-Host "[OK] pm2 ping succeeded"
}

Write-Host "==> PM2 Windows install (C:\pm2 + Windows Service)"
Ensure-Administrator
Ensure-NpmOnPath | Out-Null
Ensure-Pm2Layout
Copy-ServiceScript
Ensure-Nssm | Out-Null
Install-Pm2Package
Set-Pm2MachineEnvironment
Verify-Pm2Cli
Remove-LegacyPm2Startup
Install-Pm2WindowsService
Verify-Pm2Service

Write-Host "[OK] PM2 installed under C:\pm2 and registered as Windows Service '$ServiceName'"
