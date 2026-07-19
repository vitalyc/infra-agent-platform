# Build dist/pm2-windows.zip for infra-agent package_command (PM2 bootstrap on Windows).
$ErrorActionPreference = "Stop"

$PackageDir = $PSScriptRoot
$Pm2WindowsRoot = Split-Path $PackageDir -Parent
$ScriptsDir = Join-Path $PackageDir "scripts"
$ToolsDir = Join-Path $PackageDir "tools"
$NssmVendor = Join-Path $ToolsDir "nssm.exe"
$DistDir = Join-Path $Pm2WindowsRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$OutZip = Join-Path $DistDir "pm2-windows.zip"

function Clear-PackageBuildTemp {
  if (Test-Path $Staging) { Remove-Item -Recurse -Force $Staging }
}

if (-not (Test-Path $ScriptsDir)) {
  throw "Package scripts not found at $ScriptsDir"
}
if (-not (Test-Path -LiteralPath $NssmVendor)) {
  Write-Host "Missing $NssmVendor - run package/fetch-nssm-vendor.ps1"
  throw "Vendor nssm.exe is required to build pm2-windows.zip"
}

Clear-PackageBuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir | Out-Null

try {
  Write-Host "==> Stage pm2-windows package scripts"
  Copy-Item (Join-Path $ScriptsDir "install.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "pm2-service.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "pm2-service.cmd") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force
  Copy-Item $NssmVendor (Join-Path $Staging "nssm.exe") -Force

  function Set-UnixLineEndings {
    param([Parameter(Mandatory)][string]$Path)
    $text = [System.IO.File]::ReadAllText($Path)
    $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($Path, $text, $utf8NoBom)
  }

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
  Write-Host "Package command: pm2-windows/install"
} finally {
  Clear-PackageBuildTemp
}
