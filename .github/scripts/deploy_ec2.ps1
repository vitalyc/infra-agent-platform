#Requires -Version 5.1
# Windows mirror of deploy_ec2.sh — extract release.tgz under C:\infra-agent and reload PM2.
$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = if ($env:APP_NAME) { $env:APP_NAME } else { "infra-agent-service" }
$InstallRoot = if ($env:INSTALL_ROOT) { $env:INSTALL_ROOT } else { "C:\infra-agent" }
$ServiceDir = if ($env:SERVICE_DIR) { $env:SERVICE_DIR } else { "agent-service" }
$TarballPath = if ($env:TARBALL_PATH) { $env:TARBALL_PATH } else { "$env:TEMP\release.tgz" }
$TarballSha = if ($env:TARBALL_SHA) { $env:TARBALL_SHA } else { "$env:TEMP\release.tgz.sha256" }
$Ecosystem = if ($env:ECOSYSTEM) { $env:ECOSYSTEM } else { "$env:TEMP\ecosystem.windows.config.cjs" }
$ReleaseVersion = $env:RELEASE_VERSION
$KeepReleases = if ($env:KEEP_RELEASES) { [int]$env:KEEP_RELEASES } else { 10 }
$HealthUrl = if ($env:HEALTH_URL) { $env:HEALTH_URL } else { "" }
$Pipeline = if ($env:PIPELINE) { $env:PIPELINE } else { "actions" }
$Pm2BinDir = if ($env:PM2_BIN_DIR) { $env:PM2_BIN_DIR } else { "C:\pm2\npm" }
$Pm2Home = if ($env:PM2_HOME) { $env:PM2_HOME } else { "C:\pm2\home" }

if (-not $ReleaseVersion) { throw "RELEASE_VERSION is required" }

$ReleasesDir = Join-Path $InstallRoot "releases"
$SharedDir = Join-Path $InstallRoot "shared"
$NewDir = Join-Path $ReleasesDir $ReleaseVersion

if (Test-Path -LiteralPath $NewDir) {
  throw "Release already exists: $NewDir"
}

Write-Host "Deploying $AppName $ReleaseVersion -> $NewDir"
New-Item -ItemType Directory -Force -Path $NewDir, (Join-Path $SharedDir "logs"), (Join-Path $SharedDir "service-config") | Out-Null

$Prev = $null
$Current = Join-Path $InstallRoot "current"
if (Test-Path -LiteralPath $Current) {
  $Prev = (Get-Item -LiteralPath $Current).Target
  if ($Prev -is [array]) { $Prev = $Prev[0] }
}
Write-Host "Previous: $(if ($Prev) { $Prev } else { '<none>' })"

if (Test-Path -LiteralPath $TarballSha) {
  $expected = (Get-Content -LiteralPath $TarballSha -Raw).Trim().Split(" ", 2)[0].ToLowerInvariant()
  $actual = (Get-FileHash -LiteralPath $TarballPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw "Checksum mismatch: expected $expected got $actual"
  }
  Write-Host "[OK] Checksum verified"
} else {
  Write-Host "[WARN] No checksum file at $TarballSha"
}

if (-not (Test-Path -LiteralPath $TarballPath)) {
  throw "Missing tarball: $TarballPath"
}
# Windows tar supports gzip tarballs (same artifact as Linux deploy).
& tar -xzf $TarballPath -C $NewDir
if ($LASTEXITCODE -ne 0) { throw "tar extract failed: $LASTEXITCODE" }

$ServiceRoot = Join-Path $NewDir $ServiceDir
if (-not (Test-Path -LiteralPath (Join-Path $ServiceRoot "package.json"))) {
  throw "Missing package.json in $ServiceRoot"
}

$EnvShared = Join-Path $SharedDir ".env"
$EnvLink = Join-Path $ServiceRoot ".env"
if (Test-Path -LiteralPath $EnvShared) {
  if (Test-Path -LiteralPath $EnvLink) {
    Remove-Item -LiteralPath $EnvLink -Force
  }
  New-Item -ItemType HardLink -Path $EnvLink -Target $EnvShared | Out-Null
} else {
  Write-Host "[WARN] Missing $EnvShared — create it before production use"
}

if (-not (Test-Path -LiteralPath $Ecosystem)) {
  throw "Missing ecosystem file: $Ecosystem"
}
Copy-Item -LiteralPath $Ecosystem -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$releaseJson = @{
  product = "infra-agent-platform"
  version = $ReleaseVersion
  deployedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  pipeline = $Pipeline
} | ConvertTo-Json -Compress
Set-Content -LiteralPath (Join-Path $NewDir "release.json") -Value $releaseJson -Encoding UTF8

function Remove-CurrentJunction([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  cmd.exe /c "rmdir `"$Path`""
  if ($LASTEXITCODE -ne 0) { throw "Failed to remove junction: $Path" }
}

Remove-CurrentJunction $Current
New-Item -ItemType Junction -Path $Current -Target $NewDir | Out-Null

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

function Get-Pm2Cmd {
  $cmd = Join-Path $Pm2BinDir "pm2.cmd"
  if (Test-Path -LiteralPath $cmd) { return $cmd }
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  throw "pm2.cmd not found. Run pm2-windows/install first (expect $Pm2BinDir)."
}

function Invoke-Pm2([string[]]$Pm2Args) {
  $pm2Cmd = Get-Pm2Cmd
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $pm2Cmd @Pm2Args 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prev
  }
}

$ecosystemShared = Join-Path $SharedDir "ecosystem.config.cjs"
if ((Invoke-Pm2 @("describe", $AppName)) -eq 0) {
  $null = Invoke-Pm2 @("delete", $AppName)
}
$exitCode = Invoke-Pm2 @("start", $ecosystemShared, "--only", $AppName)
if ($exitCode -ne 0) { throw "pm2 start failed: $exitCode" }
$exitCode = Invoke-Pm2 @("save")
if ($exitCode -ne 0) { throw "pm2 save failed: $exitCode" }

function Test-Health([string]$Url) {
  try {
    $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300)
  } catch {
    return $false
  }
}

if ($HealthUrl) {
  Write-Host "Health check: $HealthUrl"
  $ok = $false
  for ($i = 1; $i -le 20; $i++) {
    if (Test-Health $HealthUrl) { $ok = $true; break }
    Write-Host "[WARN] Attempt $i/20 — not ready, waiting..."
    Start-Sleep -Seconds 1
  }
  if (-not $ok) {
    Write-Host "[ERROR] Health check failed — rolling back"
    if ($Prev -and (Test-Path -LiteralPath $Prev)) {
      Remove-CurrentJunction $Current
      New-Item -ItemType Junction -Path $Current -Target $Prev | Out-Null
      $null = Invoke-Pm2 @("delete", $AppName)
      $null = Invoke-Pm2 @("start", $ecosystemShared, "--only", $AppName)
      $null = Invoke-Pm2 @("save")
      Write-Host "[OK] Rolled back to: $Prev"
    } else {
      Write-Host "[WARN] No previous release to roll back to"
    }
    throw "Health check failed"
  }
  Write-Host "[OK] Health check passed"
}

if ($KeepReleases -gt 0 -and (Test-Path -LiteralPath $ReleasesDir)) {
  Write-Host "Cleanup: keeping last $KeepReleases releases"
  Get-ChildItem -LiteralPath $ReleasesDir -Directory |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $KeepReleases |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
}

Write-Host "[OK] $AppName $ReleaseVersion deployed"
