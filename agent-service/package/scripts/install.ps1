#Requires -Version 5.1
# Install or update agent-service + agent-ui under C:\infra-agent (Windows).
$ErrorActionPreference = "Stop"

$AppName = "infra-agent-service"
$BaseDir = "C:\infra-agent"
$ReleasesDir = Join-Path $BaseDir "releases"
$SharedDir = Join-Path $BaseDir "shared"
$ServiceDir = "agent-service"
$UiDir = "agent-ui"
$Pm2BinDir = "C:\pm2\npm"

if (-not $PSScriptRoot) {
  throw "Cannot resolve package root (PSScriptRoot is empty)."
}
$Root = $PSScriptRoot

$ReleaseStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd.HHmmss")
$ReleaseVersion = if ($env:RUN_ID) { "${ReleaseStamp}-$($env:RUN_ID)" } else { $ReleaseStamp }

$NewDir = Join-Path $ReleasesDir $ReleaseVersion
$ServiceRoot = Join-Path $NewDir $ServiceDir
$UiLauncherDir = Join-Path $NewDir "$UiDir\launcher"

Write-Host "Installing $AppName + $UiDir $ReleaseVersion -> $NewDir"

New-Item -ItemType Directory -Force -Path $ReleasesDir, (Join-Path $SharedDir "logs") | Out-Null

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $example = Join-Path $Root "$ServiceDir\.env.example"
  if (Test-Path -LiteralPath $example) {
    Copy-Item -LiteralPath $example -Destination $envFile
    Write-Warning "Created $envFile from .env.example - edit before production use."
  } else {
    throw "Missing $envFile"
  }
}

if (Test-Path -LiteralPath $NewDir) {
  Write-Warning "Release already exists, removing: $NewDir"
  Remove-Item -LiteralPath $NewDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $NewDir | Out-Null

$excludeNames = @("install.sh", "install.ps1", "commands.json", "ecosystem.config.cjs")
Get-ChildItem -Path $Root -Force | Where-Object {
  $_.Name -notin $excludeNames
} | Copy-Item -Destination $NewDir -Recurse -Force

if (-not (Test-Path -LiteralPath $ServiceRoot)) {
  throw "Missing $ServiceDir\ in package root"
}
if (-not (Test-Path -LiteralPath (Join-Path $NewDir $UiDir))) {
  throw "Missing $UiDir\ in package root (required for Windows install)"
}
if (-not (Test-Path -LiteralPath (Join-Path $UiLauncherDir "start.cmd"))) {
  throw "Missing $UiDir\launcher\start.cmd in package root"
}

Copy-Item -LiteralPath $envFile -Destination (Join-Path $ServiceRoot ".env") -Force
Copy-Item -LiteralPath (Join-Path $Root "ecosystem.config.cjs") -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$npmrc = Join-Path $SharedDir ".npmrc"
if (-not (Test-Path -LiteralPath $npmrc)) {
  throw "Missing $npmrc (GitHub Packages auth for @tgitech/*)."
}
Copy-Item -LiteralPath $npmrc -Destination (Join-Path $ServiceRoot ".npmrc") -Force

Push-Location $ServiceRoot
try {
  & npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    throw "npm ci failed with exit code $LASTEXITCODE"
  }
  if (-not (Test-Path -LiteralPath "node_modules\@tgitech\config\package.json")) {
    throw "@tgitech/config missing after npm ci - check .npmrc and package-lock.json (registry, not file: link)."
  }
} finally {
  Pop-Location
}

$current = Join-Path $BaseDir "current"
if (Test-Path -LiteralPath $current) {
  Remove-Item -LiteralPath $current -Force
}
New-Item -ItemType Junction -Path $current -Target $NewDir | Out-Null

function Ensure-Pm2OnPath {
  if (Get-Command pm2 -ErrorAction SilentlyContinue) { return }
  if (Test-Path -LiteralPath (Join-Path $Pm2BinDir "pm2.cmd")) {
    $env:Path = "$Pm2BinDir;$env:Path"
  }
  if (-not (Get-Command pm2 -ErrorAction SilentlyContinue)) {
    throw "pm2 not found on PATH. Run pm2-windows/install first."
  }
}

function Install-AgentUiLauncher {
  $startCmd = Join-Path $BaseDir "current\$UiDir\launcher\start.cmd"
  if (-not (Test-Path -LiteralPath $startCmd)) {
    throw "Missing UI launcher: $startCmd"
  }

  $startup = [Environment]::GetFolderPath("Startup")
  $shortcutPath = Join-Path $startup "InfraAgentUI.lnk"
  $wsh = New-Object -ComObject WScript.Shell
  $lnk = $wsh.CreateShortcut($shortcutPath)
  $lnk.TargetPath = $startCmd
  $lnk.WorkingDirectory = Split-Path $startCmd -Parent
  $lnk.WindowStyle = 7
  $lnk.Description = "infra-agent UI launcher"
  $lnk.Save()
  Write-Host "[OK] UI launcher shortcut -> $shortcutPath"
}

Ensure-Pm2OnPath
$ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"
& pm2 describe $AppName 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  & pm2 reload $ecosystem --only $AppName
} else {
  & pm2 start $ecosystem --only $AppName
}
if ($LASTEXITCODE -ne 0) {
  throw "pm2 start/reload failed with exit code $LASTEXITCODE"
}
& pm2 save
if ($LASTEXITCODE -ne 0) {
  throw "pm2 save failed with exit code $LASTEXITCODE"
}

Install-AgentUiLauncher

Write-Host "[OK] $AppName $ReleaseVersion deployed at $current"
Write-Host "[OK] $UiDir launcher registered for interactive session startup"
