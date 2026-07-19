# Build commands/restart-host.zip for infra-agent package_command (Windows + Linux reboot).
$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot                      # packages/restart-host
$PackagesRoot = Split-Path $PackageRoot -Parent   # packages
$RepoRoot = Split-Path $PackagesRoot -Parent      # repo root
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$CommandsDir = Join-Path $RepoRoot "commands"
$OutZip = Join-Path $CommandsDir "restart-host.zip"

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
  Write-Host "==> Stage restart-host package scripts"
  Copy-Item (Join-Path $ScriptsDir "restart-host.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "restart-host.sh") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force
  Set-WindowsLineEndings -Path (Join-Path $Staging "restart-host.ps1")
  Set-UnixLineEndings -Path (Join-Path $Staging "restart-host.sh")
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
  Write-Host "Package commands: restart-host/windows, restart-host/linux"
} finally {
  Clear-PackageBuildTemp
}
