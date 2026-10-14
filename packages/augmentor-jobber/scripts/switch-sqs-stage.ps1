#Requires -Version 5.1
$ErrorActionPreference = "Stop"
& (Join-Path $PSScriptRoot "switch-sqs.ps1") -Target stage
if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
