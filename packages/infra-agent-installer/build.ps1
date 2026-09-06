# Build a standalone Windows bootstrap bundle containing PM2 and agent-service + agent-ui.
param(
  [switch]$SkipAgentServiceRebuild
)

$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot
$PackagesRoot = Split-Path $PackageRoot -Parent
$RepoRoot = Split-Path $PackagesRoot -Parent
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$AgentPackageJson = Join-Path $RepoRoot "agent-service\package.json"
$CommandsDir = Join-Path $RepoRoot "commands"
$Pm2Zip = Join-Path $CommandsDir "pm2-windows.zip"
$AgentZip = Join-Path $CommandsDir "agent-service.zip"

if (-not (Test-Path -LiteralPath $AgentPackageJson -PathType Leaf)) {
  throw "Missing $AgentPackageJson"
}
$AgentVersion = (Get-Content -LiteralPath $AgentPackageJson -Raw | ConvertFrom-Json).version
if (-not $AgentVersion) {
  throw "agent-service/package.json has no version"
}
$OutZip = Join-Path $DistDir "infra-agent-installer_$AgentVersion.zip"

function Clear-BuildTemp {
  if (Test-Path -LiteralPath $Staging) {
    Remove-Item -LiteralPath $Staging -Recurse -Force
  }
}

Write-Host "==> Build pm2-windows.zip"
& (Join-Path $PackagesRoot "pm2-windows\build.ps1")

if (-not $SkipAgentServiceRebuild) {
  Write-Host "==> Build agent-service.zip (includes agent-ui)"
  & (Join-Path $PackagesRoot "agent-service\build.ps1")
} elseif (-not (Test-Path -LiteralPath $AgentZip -PathType Leaf)) {
  throw "Missing $AgentZip. Run packages\agent-service\build.ps1 first or omit -SkipAgentServiceRebuild."
}

foreach ($requiredFile in @(
  (Join-Path $ScriptsDir "install_infra_agent.ps1"),
  (Join-Path $ScriptsDir "install_infra_agent.bat"),
  (Join-Path $ScriptsDir "start_install_infra_agent.bat"),
  $Pm2Zip,
  $AgentZip
)) {
  if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
    throw "Required installer file not found: $requiredFile"
  }
}

Clear-BuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir | Out-Null

try {
  Copy-Item -LiteralPath (Join-Path $ScriptsDir "install_infra_agent.ps1") -Destination $Staging
  Copy-Item -LiteralPath (Join-Path $ScriptsDir "install_infra_agent.bat") -Destination $Staging
  Copy-Item -LiteralPath (Join-Path $ScriptsDir "start_install_infra_agent.bat") -Destination $Staging
  Copy-Item -LiteralPath $Pm2Zip -Destination (Join-Path $Staging "pm2-windows.zip")
  Copy-Item -LiteralPath $AgentZip -Destination (Join-Path $Staging "agent-service.zip")

  $legacyZip = Join-Path $DistDir "infra-agent-installer.zip"
  if (Test-Path -LiteralPath $legacyZip) { Remove-Item -LiteralPath $legacyZip -Force }
  if (Test-Path -LiteralPath $OutZip) { Remove-Item -LiteralPath $OutZip -Force }
  Compress-Archive -Path (Join-Path $Staging "*") -DestinationPath $OutZip -CompressionLevel Optimal

  $hash = Get-FileHash -LiteralPath $OutZip -Algorithm SHA256
  $size = (Get-Item -LiteralPath $OutZip).Length
  Write-Host ""
  Write-Host "Built:  $OutZip"
  Write-Host "SHA256: $($hash.Hash.ToLower())"
  Write-Host "Size:   $size bytes"
  Write-Host "Includes Node bootstrap, PM2, agent-service, and agent-ui."
} finally {
  Clear-BuildTemp
}
