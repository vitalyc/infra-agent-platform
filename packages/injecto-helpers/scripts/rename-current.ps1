# Injecto helpers — rename current C:\Injecto to C:\Injecto_<ProductVersion>
$ErrorActionPreference = "Stop"

function Kill-MatchingProcesses([string]$namePart) {
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -like "*$namePart*" } |
    ForEach-Object {
      Write-Host "Killing $($_.ProcessName) pid=$($_.Id)"
      try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { Write-Host $_ }
    }
}

@(
  "InOut",
  "InjectoSysTray",
  "InjectoLauncher",
  "InjectoClientLauncher",
  "InjectoServerLauncher",
  "InjectoClient",
  "InjectoServer",
  "Injecto"
) | ForEach-Object { Kill-MatchingProcesses $_ }

$candidates = @(
  "C:\Dev\pack\3D\InjectoClient_3D.exe",
  "C:\Injecto\3D\InjectoClient_3D.exe",
  "C:\Injecto\InjectoClient.exe"
)
$productVersion = "unknown"
foreach ($c in $candidates) {
  if (Test-Path -LiteralPath $c) {
    $productVersion = (Get-Item -LiteralPath $c).VersionInfo.ProductVersion
    if (-not $productVersion) { $productVersion = "unknown" }
    break
  }
}

if (-not (Test-Path -LiteralPath "C:\Injecto")) {
  Write-Host "C:\Injecto not found — nothing to rename"
  exit 0
}

$target = "C:\Injecto_$productVersion"
$n = 0
while (Test-Path -LiteralPath $target) {
  $n++
  $target = "C:\Injecto_${productVersion}_$n"
}

Write-Host "Renaming C:\Injecto -> $target"
Rename-Item -LiteralPath "C:\Injecto" -NewName (Split-Path $target -Leaf)
Write-Host "Done"
