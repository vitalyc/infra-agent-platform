# Build dist/disk-cleanup.zip for infra-agent package_command (Linux disk cleanup).
$ErrorActionPreference = "Stop"

$PackageDir = $PSScriptRoot
$PackageRoot = Split-Path $PackageDir -Parent
$ScriptsDir = Join-Path $PackageDir "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$OutZip = Join-Path $DistDir "disk-cleanup.zip"

function Clear-PackageBuildTemp {
  if (Test-Path $Staging) { Remove-Item -Recurse -Force $Staging }
}

function Set-UnixLineEndings {
  param([Parameter(Mandatory)][string]$Path)
  $text = [System.IO.File]::ReadAllText($Path)
  $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($Path, $text, $utf8NoBom)
}

if (-not (Test-Path $ScriptsDir)) {
  throw "Package scripts not found at $ScriptsDir"
}

Clear-PackageBuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir | Out-Null

try {
  Write-Host "==> Stage disk-cleanup package scripts"
  Copy-Item (Join-Path $ScriptsDir "cleanup-disk.sh") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force
  Set-UnixLineEndings -Path (Join-Path $Staging "cleanup-disk.sh")
  Set-UnixLineEndings -Path (Join-Path $Staging "commands.json")

  Write-Host "==> Create $OutZip"
  if (Test-Path $OutZip) { Remove-Item -Force $OutZip }
  Compress-Archive -Path (Join-Path $Staging "*") -DestinationPath $OutZip -Force

  $hash = Get-FileHash -Path $OutZip -Algorithm SHA256
  $size = (Get-Item $OutZip).Length
  Write-Host ""
  Write-Host "Built: $OutZip"
  Write-Host "SHA256: $($hash.Hash.ToLower())"
  Write-Host "Size:   $size bytes"
  Write-Host ""
  Write-Host "Publish to control plane: package/publish-package.ps1"
  Write-Host "Package command: disk-cleanup/clean"
} finally {
  Clear-PackageBuildTemp
}
