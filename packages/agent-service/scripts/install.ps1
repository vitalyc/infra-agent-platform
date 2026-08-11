#Requires -Version 5.1
# Install or update agent-service + agent-ui under C:\infra-agent (Windows).
$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = "infra-agent-service"
$BaseDir = "C:\infra-agent"
$ReleasesDir = Join-Path $BaseDir "releases"
$SharedDir = Join-Path $BaseDir "shared"
$ServiceDir = "agent-service"
$UiDir = "agent-ui"
$Pm2BinDir = "C:\pm2\npm"
$Pm2Home = "C:\pm2\home"

if (-not $PSScriptRoot) {
  throw "Cannot resolve package root (PSScriptRoot is empty)."
}
$Root = $PSScriptRoot

$ReleaseStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd.HHmmss")
$ReleaseVersion = if ($env:RUN_ID) { "${ReleaseStamp}-$($env:RUN_ID)" } else { $ReleaseStamp }

$NewDir = Join-Path $ReleasesDir $ReleaseVersion
$ServiceSrc = Join-Path $Root $ServiceDir
$ServiceRoot = Join-Path $NewDir $ServiceDir
$UiLauncherDir = Join-Path $NewDir "$UiDir\launcher"

Write-Host "Installing $AppName + $UiDir $ReleaseVersion -> $NewDir"

  New-Item -ItemType Directory -Force -Path $ReleasesDir, (Join-Path $SharedDir "logs"), (Join-Path $SharedDir "jobs"), (Join-Path $SharedDir "service-config"), (Join-Path $SharedDir "config") | Out-Null

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $bundledDefault = Join-Path $Root "shared\.env.default"
  $example = Join-Path $ServiceSrc ".env.example"
  if (Test-Path -LiteralPath $bundledDefault) {
    Copy-Item -LiteralPath $bundledDefault -Destination $envFile
    Write-Host "Created $envFile from bundled shared\.env.default"
  } elseif (Test-Path -LiteralPath $example) {
    Copy-Item -LiteralPath $example -Destination $envFile
    Write-Warning "Created $envFile from .env.example - edit before production use."
  } else {
    throw "Missing $envFile (no bundled shared\.env.default or .env.example)"
  }
}

if (Test-Path -LiteralPath $NewDir) {
  Write-Warning "Release already exists, removing: $NewDir"
  Remove-Item -LiteralPath $NewDir -Recurse -Force -Confirm:$false
}
New-Item -ItemType Directory -Force -Path $NewDir | Out-Null

if (-not (Test-Path -LiteralPath $ServiceSrc)) {
  throw "Missing $ServiceDir\ in package root"
}

robocopy $ServiceSrc $ServiceRoot /E /XD node_modules /XF .env .npmrc *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy $ServiceDir -> release failed: $LASTEXITCODE"
}

$uiSrc = Join-Path $Root $UiDir
if (-not (Test-Path -LiteralPath $uiSrc)) {
  throw "Missing $UiDir\ in package root (required for Windows install)"
}
robocopy $uiSrc (Join-Path $NewDir $UiDir) /E /XD node_modules /XF .env *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy $UiDir -> release failed: $LASTEXITCODE"
}

if (-not (Test-Path -LiteralPath (Join-Path $ServiceRoot "package.json"))) {
  throw "Missing package.json in release ($ServiceRoot)"
}
if (-not (Test-Path -LiteralPath (Join-Path $UiLauncherDir "start-hidden.ps1"))) {
  throw "Missing $UiDir\launcher\start-hidden.ps1 in package root"
}

function Link-SharedFileToService {
  param(
    [Parameter(Mandatory)][string]$Name,
    [switch]$Required
  )
  $sharedPath = Join-Path $SharedDir $Name
  $servicePath = Join-Path $BaseDir "current\$ServiceDir\$Name"
  if (-not (Test-Path -LiteralPath $sharedPath)) {
    if ($Required) { throw "Missing $sharedPath" }
    return
  }
  $serviceDir = Split-Path $servicePath -Parent
  if (-not (Test-Path -LiteralPath $serviceDir)) {
    New-Item -ItemType Directory -Force -Path $serviceDir | Out-Null
  }
  if (Test-Path -LiteralPath $servicePath) {
    Remove-Item -LiteralPath $servicePath -Force -Confirm:$false
  }
  New-Item -ItemType HardLink -Path $servicePath -Target $sharedPath | Out-Null
}

Copy-Item -LiteralPath (Join-Path $Root "ecosystem.windows.config.cjs") -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$bundledNpmrc = Join-Path $Root "shared\.npmrc"
$npmrc = Join-Path $SharedDir ".npmrc"
if (-not (Test-Path -LiteralPath $npmrc)) {
  if (-not (Test-Path -LiteralPath $bundledNpmrc)) {
    throw "Missing $npmrc and no bundled shared\.npmrc in package."
  }
  Copy-Item -LiteralPath $bundledNpmrc -Destination $npmrc -Force
  Write-Host "Seeded $npmrc from package."
}
if (Test-Path -LiteralPath (Join-Path $ServiceRoot ".npmrc")) {
  Remove-Item -LiteralPath (Join-Path $ServiceRoot ".npmrc") -Force -Confirm:$false
}
New-Item -ItemType HardLink -Path (Join-Path $ServiceRoot ".npmrc") -Target $npmrc | Out-Null

function Get-NpmCmd {
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($npm) { return $npm.Source }
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) {
    $npmCmd = Join-Path (Split-Path $node.Source -Parent) "npm.cmd"
    if (Test-Path -LiteralPath $npmCmd) { return $npmCmd }
  }
  throw "npm.cmd not found. Install Node.js and ensure npm is on PATH."
}

Push-Location $ServiceRoot
try {
  # npm.ps1 breaks argument parsing in PowerShell ("Unknown command: pm"); use npm.cmd.
  $npmCmd = Get-NpmCmd
  & $npmCmd ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    throw "npm ci failed with exit code $LASTEXITCODE"
  }
  if (-not (Test-Path -LiteralPath "node_modules\@tgitech\config\package.json")) {
    throw "@tgitech/config missing after npm ci - check .npmrc and package-lock.json (registry, not file: link)."
  }
} finally {
  Pop-Location
}

function Remove-CurrentJunction {
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return }
  # Remove-Item on a junction with a populated target prompts for confirmation; rmdir removes the link only.
  cmd.exe /c "rmdir `"$Path`""
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to remove current junction: $Path (exit $LASTEXITCODE)"
  }
}

$current = Join-Path $BaseDir "current"
Remove-CurrentJunction -Path $current
New-Item -ItemType Junction -Path $current -Target $NewDir | Out-Null

Link-SharedFileToService -Name ".env"
Link-SharedFileToService -Name ".npmrc" -Required

function Get-Pm2Cmd {
  $cmd = Join-Path $Pm2BinDir "pm2.cmd"
  if (Test-Path -LiteralPath $cmd) { return $cmd }
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  throw "pm2.cmd not found. Run pm2-windows/install first."
}

function Invoke-Pm2 {
  param([Parameter(Mandatory)][string[]]$Pm2Args)
  $pm2Cmd = Get-Pm2Cmd
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $pm2Cmd @Pm2Args 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Test-Pm2AppExists {
  param([Parameter(Mandatory)][string]$Name)
  return (Invoke-Pm2 @("describe", $Name)) -eq 0
}

function Get-SchtasksExe {
  $exe = Join-Path $env:SystemRoot "System32\schtasks.exe"
  if (Test-Path -LiteralPath $exe) { return $exe }
  $resolved = Get-Command schtasks.exe -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  return $null
}

function Invoke-Schtasks {
  param([Parameter(Mandatory)][string[]]$SchtasksArgs)
  $exe = Get-SchtasksExe
  if (-not $exe) {
    Write-Warning "schtasks.exe not found; skipping scheduled task step."
    return $false
  }
  # Native stderr from schtasks (e.g. delete when task missing) must not abort install.ps1.
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $exe @SchtasksArgs 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Install-AgentUiLauncher {
  $launcherDir = Join-Path $BaseDir "current\$UiDir\launcher"
  $startPs1 = Join-Path $launcherDir "start-hidden.ps1"
  if (-not (Test-Path -LiteralPath $startPs1)) {
    throw "Missing UI launcher: $startPs1"
  }

  # Package jobs run as SYSTEM: per-user Startup is wrong/skipped. Common Startup runs at each user logon.
  if ($env:USERNAME -eq "SYSTEM") {
    $startup = [Environment]::GetFolderPath("CommonStartup")
    Write-Host "Registering UI launcher in All Users Startup (install ran as SYSTEM)..."
  } else {
    $startup = [Environment]::GetFolderPath("Startup")
  }

  # Hidden PowerShell starts node with -WindowStyle Hidden (no console for users to close).
  $shortcutPath = Join-Path $startup "InfraAgentUI.lnk"
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $wsh = New-Object -ComObject WScript.Shell
  $lnk = $wsh.CreateShortcut($shortcutPath)
  $lnk.TargetPath = $psExe
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startPs1`""
  $lnk.WorkingDirectory = $launcherDir
  $lnk.WindowStyle = 7
  $lnk.Description = "infra-agent UI launcher (no console)"
  $lnk.Save()
  Write-Host "[OK] UI launcher shortcut -> $shortcutPath"

  Register-AgentUiLogonTask -StartPs1 $startPs1
  Start-AgentUiLauncherNow -StartPs1 $startPs1
}

function Register-AgentUiLogonTask {
  param([Parameter(Mandatory)][string]$StartPs1)
  $taskName = "InfraAgentUILauncher"
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $tr = "$psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartPs1`""
  $null = Invoke-Schtasks @("/Delete", "/TN", $taskName, "/F")
  # /RU INTERACTIVE avoids SID resolution at registration time, which fails in remote PS sessions
  # (schtasks with no /RU defaults to the calling account, whose SID can't be mapped over WinRM).
  if (-not (Invoke-Schtasks @("/Create", "/TN", $taskName, "/TR", $tr, "/SC", "ONLOGON", "/RU", "INTERACTIVE", "/RL", "LIMITED", "/F"))) {
    Write-Warning "Could not register logon scheduled task ${taskName} (Startup shortcut still registered)."
    return
  }
  Write-Host "[OK] UI launcher scheduled task -> $taskName (At logon)"
}

function Start-AgentUiLauncherNow {
  param([Parameter(Mandatory)][string]$StartPs1)
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"

  if ($env:USERNAME -ne "SYSTEM") {
    Write-Host "Starting agent-ui launcher in current user session..."
    Start-Process -FilePath $psExe `
      -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $StartPs1) `
      -WindowStyle Hidden | Out-Null
    Write-Host "[OK] agent-ui launcher started"
    return
  }

  $loggedOnUser = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
  if (-not $loggedOnUser) {
    Write-Warning "Install ran as SYSTEM with no interactive user logged on; agent-ui starts at next user logon."
    return
  }

  $onceTask = "InfraAgentUI-StartNow"
  $null = Invoke-Schtasks @("/Delete", "/TN", $onceTask, "/F")
  $tr = "$psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartPs1`""
  if (-not (Invoke-Schtasks @("/Create", "/TN", $onceTask, "/TR", $tr, "/SC", "ONCE", "/ST", "23:59", "/SD", "01/01/2099", "/RU", $loggedOnUser, "/IT", "/F"))) {
    Write-Warning "Could not create one-shot UI launcher task for $loggedOnUser (Startup shortcut still registered)."
    return
  }
  $null = Invoke-Schtasks @("/Run", "/TN", $onceTask)
  Start-Sleep -Seconds 2
  $null = Invoke-Schtasks @("/Delete", "/TN", $onceTask, "/F")
  Write-Host "[OK] agent-ui launcher started for $loggedOnUser"
}

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

Install-AgentUiLauncher

$ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"

function Start-Pm2AppInProcess {
  if (Test-Pm2AppExists -Name $AppName) {
    $null = Invoke-Pm2 @("delete", $AppName)
  }
  $exitCode = Invoke-Pm2 @("start", $ecosystem, "--only", $AppName)
  if ($exitCode -ne 0) {
    throw "pm2 start/reload failed with exit code $exitCode"
  }
  $exitCode = Invoke-Pm2 @("save")
  if ($exitCode -ne 0) {
    throw "pm2 save failed with exit code $exitCode"
  }
}

# Exceptional self-update: package jobs run as a child of this same PM2 app.
# In-process pm2 delete would kill the job mid-flight and Plane would mark failure.
# When RUN_ID is set, stage is done - detach PM2 restart so the agent can report success first.
$SelfUpdateFromAgent = [bool]$env:RUN_ID
if ($SelfUpdateFromAgent) {
  $jobsDir = Join-Path $SharedDir "jobs"
  New-Item -ItemType Directory -Force -Path $jobsDir | Out-Null
  $restartLog = Join-Path $jobsDir "self-restart-$ReleaseVersion.log"
  $restartPs1 = Join-Path $jobsDir "self-restart-$ReleaseVersion.ps1"
  $delaySec = 8
  $pm2CmdPath = Join-Path $Pm2BinDir "pm2.cmd"

  # Literal here-string + placeholders (avoids expandable @"..."@ quote/encoding pitfalls).
  $restartBody = @'
#Requires -Version 5.1
$ErrorActionPreference = "Continue"
$log = "__RESTART_LOG__"
function Log($m) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("o"), $m
  Add-Content -LiteralPath $log -Value $line
  Write-Host $line
}
Log "self-restart begin for __APP_NAME__ (release __RELEASE_VERSION__)"
Start-Sleep -Seconds __DELAY_SEC__
$env:Path = "__PM2_BIN_DIR__;" + $env:Path
$env:PM2_HOME = "__PM2_HOME__"
$pm2 = "__PM2_CMD__"
if (-not (Test-Path -LiteralPath $pm2)) {
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { $pm2 = $resolved.Source } else { Log "ERROR: pm2.cmd not found"; exit 1 }
}
& $pm2 describe "__APP_NAME__" 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
  Log "pm2 delete __APP_NAME__"
  & $pm2 delete "__APP_NAME__" 2>&1 | ForEach-Object { Log $_.ToString() }
}
Log "pm2 start __ECOSYSTEM__ --only __APP_NAME__"
& $pm2 start "__ECOSYSTEM__" --only "__APP_NAME__" 2>&1 | ForEach-Object { Log $_.ToString() }
if ($LASTEXITCODE -ne 0) { Log "ERROR: pm2 start exit $LASTEXITCODE"; exit $LASTEXITCODE }
& $pm2 save 2>&1 | ForEach-Object { Log $_.ToString() }
Log "self-restart done - host should return GREEN if agent heartbeats again"
exit 0
'@
  $restartBody = $restartBody.
    Replace("__RESTART_LOG__", $restartLog).
    Replace("__APP_NAME__", $AppName).
    Replace("__RELEASE_VERSION__", $ReleaseVersion).
    Replace("__DELAY_SEC__", [string]$delaySec).
    Replace("__PM2_BIN_DIR__", $Pm2BinDir).
    Replace("__PM2_HOME__", $Pm2Home).
    Replace("__PM2_CMD__", $pm2CmdPath).
    Replace("__ECOSYSTEM__", $ecosystem)

  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($restartPs1, $restartBody, $utf8NoBom)

  Write-Host ""
  Write-Host "[SELF-UPDATE] This package job updates $AppName while that same PM2 process is running the job."
  Write-Host "[SELF-UPDATE] Calling 'pm2 delete $AppName' in-process would kill this install mid-flight;"
  Write-Host "[SELF-UPDATE] Plane would then show failure even though staging already succeeded."
  Write-Host "[SELF-UPDATE] Release is staged at $current ($ReleaseVersion)."
  Write-Host "[SELF-UPDATE] Detaching PM2 restart in ~${delaySec}s so this job can exit 0 and report success first."
  Write-Host "[SELF-UPDATE] Success signal: host returns GREEN (agent heartbeats again)."
  Write-Host "[SELF-UPDATE] Restart script: $restartPs1"
  Write-Host "[SELF-UPDATE] Restart log:    $restartLog"
  Write-Host ""

  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  Start-Process -FilePath $psExe -ArgumentList @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", $restartPs1
  ) -WindowStyle Hidden | Out-Null

  Write-Host "[OK] $AppName $ReleaseVersion staged at $current (PM2 restart detached)"
  Write-Host "[OK] $UiDir launcher step finished"
  Write-Host "[OK] Self-update: job exiting 0 - watch host go GREEN after restart"
  exit 0
}

Start-Pm2AppInProcess

Write-Host "[OK] $AppName $ReleaseVersion deployed at $current"
Write-Host "[OK] $UiDir launcher step finished"
