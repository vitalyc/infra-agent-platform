# Copy dist/pm2-windows.zip to infra-agent-platform commands/win/ for control-plane catalog.
param(
  [string]$Destination = "",
  [string]$Source = ""
)

$ErrorActionPreference = "Stop"
$PackageDir = $PSScriptRoot
$Pm2WindowsRoot = Split-Path $PackageDir -Parent  # cmd-src/pm2-windows
$CmdSrcRoot = Split-Path $Pm2WindowsRoot -Parent  # cmd-src
$RepoRoot = Split-Path $CmdSrcRoot -Parent         # repo root
$SrcZip = if ($Source) { $Source } else { Join-Path $Pm2WindowsRoot "dist\pm2-windows.zip" }

if (-not (Test-Path $SrcZip)) {
  throw "Build artifact not found: $SrcZip - run package/build-package.ps1 first"
}

if (-not $Destination) {
  $Destination = Join-Path $RepoRoot "commands\win\pm2-windows.zip"
}

$DestDir = Split-Path $Destination -Parent
if (-not (Test-Path $DestDir)) {
  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
}

Copy-Item $SrcZip $Destination -Force
$hash = Get-FileHash -Path $Destination -Algorithm SHA256
Write-Host "Published: $Destination"
Write-Host "SHA256: $($hash.Hash.ToLower())"
