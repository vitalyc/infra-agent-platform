# Install or update agent-service under C:\infra-agent and register PM2 service "infra-agent-service".
$ErrorActionPreference = "Stop"

$AppName = "infra-agent-service"
$BaseDir = "C:\infra-agent"
$ReleasesDir = Join-Path $BaseDir "releases"
$SharedDir = Join-Path $BaseDir "shared"
$ServiceDir = "agent-service"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ReleaseStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd.HHmmss")
$ReleaseVersion = if ($env:RUN_ID) { "$ReleaseStamp-$($env:RUN_ID)" } else { $ReleaseStamp }

$NewDir = Join-Path $ReleasesDir $ReleaseVersion
$ServiceRoot = Join-Path $NewDir $ServiceDir
Write-Host "Installing $AppName $ReleaseVersion -> $NewDir"

New-Item -ItemType Directory -Force -Path $ReleasesDir, (Join-Path $SharedDir "logs") | Out-Null

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path $envFile)) {
  $example = Join-Path $Root "$ServiceDir\.env.example"
  if (Test-Path $example) {
    Copy-Item $example $envFile
    Write-Warning "Created $envFile from .env.example — edit before production use."
  } else {
    throw "Missing $envFile"
  }
}

if (Test-Path $NewDir) {
  Write-Warning "Release already exists, removing: $NewDir"
  Remove-Item -Recurse -Force $NewDir
}
New-Item -ItemType Directory -Force -Path $NewDir | Out-Null

Get-ChildItem -Path $Root -Force | Where-Object {
  $_.Name -notin @("install.sh", "install.ps1", "commands.json", "ecosystem.config.cjs")
} | Copy-Item -Destination $NewDir -Recurse -Force

if (-not (Test-Path $ServiceRoot)) {
  throw "Missing $ServiceDir\ in package root"
}

Copy-Item $envFile (Join-Path $ServiceRoot ".env") -Force
Copy-Item (Join-Path $Root "ecosystem.config.cjs") (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$npmrc = Join-Path $SharedDir ".npmrc"
if (-not (Test-Path $npmrc)) {
  throw "Missing $npmrc (GitHub Packages auth for @tgitech/*)."
}
Copy-Item $npmrc (Join-Path $ServiceRoot ".npmrc") -Force

Push-Location $ServiceRoot
npm ci --omit=dev --no-audit --no-fund
if (-not (Test-Path "node_modules\@tgitech\config\package.json")) {
  throw "@tgitech/config missing after npm ci — check .npmrc and package-lock.json (registry, not file: link)."
}
Pop-Location

$current = Join-Path $BaseDir "current"
if (Test-Path $current) { Remove-Item $current -Force }
New-Item -ItemType Junction -Path $current -Target $NewDir | Out-Null

$pm2 = Get-Command pm2 -ErrorAction SilentlyContinue
if (-not $pm2) { throw "pm2 not found on PATH" }
& pm2 describe $AppName 2>$null | Out-Null
if ($LASTEXITCODE -eq 0) {
  & pm2 reload (Join-Path $SharedDir "ecosystem.config.cjs") --only $AppName
} else {
  & pm2 start (Join-Path $SharedDir "ecosystem.config.cjs") --only $AppName
}
& pm2 save

Write-Host "[OK] $AppName $ReleaseVersion deployed at $current"
