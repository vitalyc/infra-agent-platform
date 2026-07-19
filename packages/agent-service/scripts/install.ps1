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

New-Item -ItemType Directory -Force -Path $ReleasesDir, (Join-Path $SharedDir "logs"), (Join-Path $SharedDir "jobs"), (Join-Path $SharedDir "service-config") | Out-Null

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $example = Join-Path $ServiceSrc ".env.example"
  if (Test-Path -LiteralPath $example) {
    Copy-Item -LiteralPath $example -Destination $envFile
    Write-Warning "Created $envFile from .env.example - edit before production use."
  } else {
    throw "Missing $envFile"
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
}

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

$ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"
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

Install-AgentUiLauncher

Write-Host "[OK] $AppName $ReleaseVersion deployed at $current"
Write-Host "[OK] $UiDir launcher step finished"
