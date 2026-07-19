# Copy dist/disk-cleanup.zip to infra-agent-platform commands/AL2023/ for control-plane catalog.
param(
  [string]$Destination = "",
  [string]$Source = ""
)

$ErrorActionPreference = "Stop"
$PackageDir = $PSScriptRoot
$PackageRoot = Split-Path $PackageDir -Parent   # cmd-src/disk-cleanup
$CmdSrcRoot = Split-Path $PackageRoot -Parent   # cmd-src
$RepoRoot = Split-Path $CmdSrcRoot -Parent      # repo root
$SrcZip = if ($Source) { $Source } else { Join-Path $PackageRoot "dist\disk-cleanup.zip" }

if (-not (Test-Path $SrcZip)) {
  throw "Build artifact not found: $SrcZip - run package/build-package.ps1 first"
}

if (-not $Destination) {
  $Destination = Join-Path $RepoRoot "commands\AL2023\disk-cleanup.zip"
}

$DestDir = Split-Path $Destination -Parent
if (-not (Test-Path $DestDir)) {
  New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
}

Copy-Item $SrcZip $Destination -Force
$hash = Get-FileHash -Path $Destination -Algorithm SHA256
Write-Host "Published: $Destination"
Write-Host "SHA256: $($hash.Hash.ToLower())"
