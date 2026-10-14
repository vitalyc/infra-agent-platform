# Build commands/control-plane-url.zip (switch agent CONTROL_PLANE_BASE_URL lab <-> prod).
$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot
$PackagesRoot = Split-Path $PackageRoot -Parent
$RepoRoot = Split-Path $PackagesRoot -Parent
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$CommandsDir = Join-Path $RepoRoot "commands"
$OutZip = Join-Path $CommandsDir "control-plane-url.zip"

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
  Write-Host "==> Stage control-plane-url package scripts"
  foreach ($name in @(
      "switch-url.ps1",
      "switch-url.sh",
      "switch-url-prod.ps1",
      "switch-url-prod.sh",
      "switch-url-lab.ps1",
      "switch-url-lab.sh",
      "commands.json"
    )) {
    Copy-Item (Join-Path $ScriptsDir $name) $Staging -Force
  }
  foreach ($ps1 in @("switch-url.ps1", "switch-url-prod.ps1", "switch-url-lab.ps1")) {
    Set-WindowsLineEndings -Path (Join-Path $Staging $ps1)
  }
  foreach ($sh in @("switch-url.sh", "switch-url-prod.sh", "switch-url-lab.sh", "commands.json")) {
    Set-UnixLineEndings -Path (Join-Path $Staging $sh)
  }

  Write-Host "==> Create $OutZip"
  if (Test-Path $OutZip) { Remove-Item -Force $OutZip }
  Compress-Archive -Path (Join-Path $Staging "*") -DestinationPath $OutZip -Force

  $hash = Get-FileHash -Path $OutZip -Algorithm SHA256
  $size = (Get-Item $OutZip).Length
  Write-Host ""
  Write-Host "Built: $OutZip"
  Write-Host "SHA256: $($hash.Hash.ToLower())"
  Write-Host "Size:   $size bytes"
  Write-Host "Package commands: control-plane-url/prod-windows, control-plane-url/prod-linux, control-plane-url/lab-windows, control-plane-url/lab-linux"
} finally {
  Clear-PackageBuildTemp
}
