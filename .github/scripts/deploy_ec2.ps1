#Requires -Version 5.1
# Windows mirror of deploy_ec2.sh -- extract release.tgz under C:\infra-agent and reload PM2.
$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = if ($env:APP_NAME) { $env:APP_NAME } else { "infra-agent-service" }
$InstallRoot = if ($env:INSTALL_ROOT) { $env:INSTALL_ROOT } else { "C:\infra-agent" }
$ServiceDir = if ($env:SERVICE_DIR) { $env:SERVICE_DIR } else { "agent-service" }
$TarballPath = if ($env:TARBALL_PATH) { $env:TARBALL_PATH } else { (Join-Path $env:TEMP "release.tgz") }
$TarballSha = if ($env:TARBALL_SHA) { $env:TARBALL_SHA } else { (Join-Path $env:TEMP "release.tgz.sha256") }
$Ecosystem = if ($env:ECOSYSTEM) { $env:ECOSYSTEM } else { (Join-Path $env:TEMP "ecosystem.windows.config.cjs") }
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
  throw ("Release already exists: {0}" -f $NewDir)
}

Write-Host ("Deploying {0} {1} -> {2}" -f $AppName, $ReleaseVersion, $NewDir)
New-Item -ItemType Directory -Force -Path $NewDir, (Join-Path $SharedDir "logs"), (Join-Path $SharedDir "service-config") | Out-Null

$Prev = $null
$Current = Join-Path $InstallRoot "current"
if (Test-Path -LiteralPath $Current) {
  $Prev = (Get-Item -LiteralPath $Current).Target
  if ($Prev -is [array]) { $Prev = $Prev[0] }
}
if ($Prev) {
  Write-Host ("Previous: {0}" -f $Prev)
} else {
  Write-Host "Previous: <none>"
}

if (Test-Path -LiteralPath $TarballSha) {
  $expected = (Get-Content -LiteralPath $TarballSha -Raw).Trim().Split(" ", 2)[0].ToLowerInvariant()
  $actual = (Get-FileHash -LiteralPath $TarballPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw ("Checksum mismatch: expected {0} got {1}" -f $expected, $actual)
  }
  Write-Host "[OK] Checksum verified"
} else {
  Write-Host ("[WARN] No checksum file at {0}" -f $TarballSha)
}

if (-not (Test-Path -LiteralPath $TarballPath)) {
  throw ("Missing tarball: {0}" -f $TarballPath)
}

# Windows tar supports gzip tarballs (same artifact as Linux deploy).
& tar -xzf $TarballPath -C $NewDir
if ($LASTEXITCODE -ne 0) { throw ("tar extract failed: {0}" -f $LASTEXITCODE) }

$ServiceRoot = Join-Path $NewDir $ServiceDir
if (-not (Test-Path -LiteralPath (Join-Path $ServiceRoot "package.json"))) {
  throw ("Missing package.json in {0}" -f $ServiceRoot)
}

$SharedEnvFile = Join-Path $SharedDir ".env"
$ServiceEnvLink = Join-Path $ServiceRoot ".env"
if (Test-Path -LiteralPath $SharedEnvFile) {
  if (Test-Path -LiteralPath $ServiceEnvLink) {
    Remove-Item -LiteralPath $ServiceEnvLink -Force
  }
  New-Item -ItemType HardLink -Path $ServiceEnvLink -Target $SharedEnvFile | Out-Null
} else {
  Write-Host ("[WARN] Missing {0} - create it before production use" -f $SharedEnvFile)
}

if (-not (Test-Path -LiteralPath $Ecosystem)) {
  throw ("Missing ecosystem file: {0}" -f $Ecosystem)
}
Copy-Item -LiteralPath $Ecosystem -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$releaseJson = @{
  product = "infra-agent-platform"
  version = $ReleaseVersion
  deployedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  pipeline = $Pipeline
} | ConvertTo-Json -Compress
Set-Content -LiteralPath (Join-Path $NewDir "release.json") -Value $releaseJson -Encoding UTF8

function Remove-CurrentJunction {
  param([Parameter(Mandatory)][string]$JunctionPath)
  if (-not (Test-Path -LiteralPath $JunctionPath)) { return }
  cmd.exe /c ("rmdir `"{0}`"" -f $JunctionPath)
  if ($LASTEXITCODE -ne 0) { throw ("Failed to remove junction: {0}" -f $JunctionPath) }
}

Remove-CurrentJunction -JunctionPath $Current
New-Item -ItemType Junction -Path $Current -Target $NewDir | Out-Null

# Avoid putting $env:Path inside double-quoted strings -- PS 5.1 misparses that.
$pathPrefix = "*" + $Pm2BinDir + "*"
if ($env:Path -notlike $pathPrefix) {
  $env:Path = $Pm2BinDir + ";" + $env:Path
}
$env:PM2_HOME = $Pm2Home

function Get-Pm2Cmd {
  $cmd = Join-Path $Pm2BinDir "pm2.cmd"
  if (Test-Path -LiteralPath $cmd) { return $cmd }
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  throw ("pm2.cmd not found. Run pm2-windows/install first (expect {0})." -f $Pm2BinDir)
}

function Invoke-Pm2 {
  param([Parameter(Mandatory)][string[]]$Pm2Args)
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
if ((Invoke-Pm2 -Pm2Args @("describe", $AppName)) -eq 0) {
  $null = Invoke-Pm2 -Pm2Args @("delete", $AppName)
}
$exitCode = Invoke-Pm2 -Pm2Args @("start", $ecosystemShared, "--only", $AppName)
if ($exitCode -ne 0) { throw ("pm2 start failed: {0}" -f $exitCode) }
$exitCode = Invoke-Pm2 -Pm2Args @("save")
if ($exitCode -ne 0) { throw ("pm2 save failed: {0}" -f $exitCode) }

function Test-Health {
  param([Parameter(Mandatory)][string]$Url)
  try {
    $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 300)
  } catch {
    return $false
  }
}

if ($HealthUrl) {
  Write-Host ("Health check: {0}" -f $HealthUrl)
  $ok = $false
  for ($i = 1; $i -le 20; $i++) {
    if (Test-Health -Url $HealthUrl) { $ok = $true; break }
    Write-Host ("[WARN] Attempt {0}/20 - not ready, waiting..." -f $i)
    Start-Sleep -Seconds 1
  }
  if (-not $ok) {
    Write-Host "[ERROR] Health check failed - rolling back"
    if ($Prev -and (Test-Path -LiteralPath $Prev)) {
      Remove-CurrentJunction -JunctionPath $Current
      New-Item -ItemType Junction -Path $Current -Target $Prev | Out-Null
      $null = Invoke-Pm2 -Pm2Args @("delete", $AppName)
      $null = Invoke-Pm2 -Pm2Args @("start", $ecosystemShared, "--only", $AppName)
      $null = Invoke-Pm2 -Pm2Args @("save")
      Write-Host ("[OK] Rolled back to: {0}" -f $Prev)
    } else {
      Write-Host "[WARN] No previous release to roll back to"
    }
    throw "Health check failed"
  }
  Write-Host "[OK] Health check passed"
}

if ($KeepReleases -gt 0 -and (Test-Path -LiteralPath $ReleasesDir)) {
  Write-Host ("Cleanup: keeping last {0} releases" -f $KeepReleases)
  Get-ChildItem -LiteralPath $ReleasesDir -Directory |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $KeepReleases |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
}

Write-Host ("[OK] {0} {1} deployed" -f $AppName, $ReleaseVersion)
