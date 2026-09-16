#Requires -Version 5.1
$ErrorActionPreference = "Stop"
& (Join-Path $PSScriptRoot "switch-url.ps1") -Target prod
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
