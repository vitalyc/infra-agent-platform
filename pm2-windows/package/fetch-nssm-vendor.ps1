# Fetch win64 nssm.exe into package/tools/ for pm2-windows.zip (build-time only).
$ErrorActionPreference = "Stop"

$ToolsDir = Join-Path $PSScriptRoot "tools"
$Dest = Join-Path $ToolsDir "nssm.exe"
$ChocoNupkgUrl = "https://community.chocolatey.org/api/v2/package/nssm/2.24.101.20180116"

New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null

if (Test-Path -LiteralPath $Dest) {
  Write-Host "Already present: $Dest"
  exit 0
}

Write-Host "Downloading NSSM vendor binary via Chocolatey package..."
$tmpRoot = Join-Path $env:TEMP "pm2-windows-nssm-vendor"
if (Test-Path $tmpRoot) { Remove-Item -Recurse -Force $tmpRoot }
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null

$nupkgZip = Join-Path $tmpRoot "nssm.nupkg.zip"
Invoke-WebRequest -Uri $ChocoNupkgUrl -OutFile $nupkgZip -UseBasicParsing

$nupkgExtract = Join-Path $tmpRoot "nupkg"
Expand-Archive -Path $nupkgZip -DestinationPath $nupkgExtract -Force

$innerZip = Get-ChildItem -Path (Join-Path $nupkgExtract "tools") -Filter "nssm*.zip" | Select-Object -First 1
if (-not $innerZip) { throw "Inner NSSM zip not found in Chocolatey package" }

$innerExtract = Join-Path $tmpRoot "inner"
Expand-Archive -Path $innerZip.FullName -DestinationPath $innerExtract -Force

$exe = Get-ChildItem -Path $innerExtract -Recurse -Filter "nssm.exe" |
  Where-Object { $_.FullName -match "win64" } |
  Select-Object -First 1
if (-not $exe) { throw "win64 nssm.exe not found in vendor archive" }

Copy-Item -LiteralPath $exe.FullName -Destination $Dest -Force
Remove-Item -Recurse -Force $tmpRoot

Write-Host "Wrote $Dest ($((Get-Item $Dest).Length) bytes)"
