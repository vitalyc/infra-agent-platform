# Build commands/log-upload.zip for infra-agent package_command (force log-upload tick).
$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot                      # packages/log-upload
$PackagesRoot = Split-Path $PackageRoot -Parent   # packages
$RepoRoot = Split-Path $PackagesRoot -Parent      # repo root
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$CommandsDir = Join-Path $RepoRoot "commands"
$OutZip = Join-Path $CommandsDir "log-upload.zip"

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

function Set-WindowsLineEndings {
  param([Parameter(Mandatory)][string]$Path)
  $text = [System.IO.File]::ReadAllText($Path)
  $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
  $text = $text -replace "`n", "`r`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($Path, $text, $utf8NoBom)
}

if (-not (Test-Path $ScriptsDir)) {
  throw "Package scripts not found at $ScriptsDir"
}

Clear-PackageBuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir, $CommandsDir | Out-Null

try {
  Write-Host "==> Stage log-upload package scripts"
  Copy-Item (Join-Path $ScriptsDir "reinit.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "reinit.sh") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force
  Set-WindowsLineEndings -Path (Join-Path $Staging "reinit.ps1")
  Set-UnixLineEndings -Path (Join-Path $Staging "reinit.sh")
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
  Write-Host "Package commands: log-upload/reinit-windows, log-upload/reinit-linux"
} finally {
  Clear-PackageBuildTemp
}
