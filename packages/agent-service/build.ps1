# Build commands/agent-service.zip for infra-agent package_command (install scripts + agent-service source).
param(
  [string]$DefaultEnvFile = ""
)

$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot                      # packages/agent-service
$PackagesRoot = Split-Path $PackageRoot -Parent   # packages
$RepoRoot = Split-Path $PackagesRoot -Parent      # repo root
$AgentServiceRoot = Join-Path $RepoRoot "agent-service"
$AgentUiRoot = Join-Path $RepoRoot "agent-ui"
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$CommandsDir = Join-Path $RepoRoot "commands"
$OutZip = Join-Path $CommandsDir "agent-service.zip"
$SourceDir = $AgentServiceRoot

function Clear-PackageBuildTemp {
  if (Test-Path $Staging) { Remove-Item -Recurse -Force $Staging }
}

if (-not (Test-Path (Join-Path $SourceDir "package.json"))) {
  throw "agent-service not found at $SourceDir (expected package.json)"
}
if (-not (Test-Path $ScriptsDir)) {
  throw "Package scripts not found at $ScriptsDir"
}
if (-not (Test-Path (Join-Path $AgentUiRoot "package.json"))) {
  throw "agent-ui not found at $AgentUiRoot (expected package.json)"
}

Clear-PackageBuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir, $CommandsDir | Out-Null

try {
  Write-Host "==> Stage agent-service source + package scripts"
  robocopy $SourceDir (Join-Path $Staging "agent-service") /E /XD node_modules dist /XF .env .npmrc *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy agent-service failed: $LASTEXITCODE" }

  # Windows install-windows does not run npm ci. Air-gapped hosts only reach the control plane,
  # so production dependencies are downloaded here, on the build machine, and shipped in the zip.
  $npmrcSrc = Join-Path $PackageRoot ".npmrc"
  if (-not (Test-Path -LiteralPath $npmrcSrc)) {
    $npmrcSrc = Join-Path $SourceDir ".npmrc"
  }
  if (-not (Test-Path -LiteralPath $npmrcSrc)) {
    throw "Missing packages/agent-service/.npmrc (or agent-service/.npmrc) for @tgitech/* GitHub Packages auth."
  }
  $stagedService = Join-Path $Staging "agent-service"
  Copy-Item -LiteralPath $npmrcSrc -Destination (Join-Path $stagedService ".npmrc") -Force
  $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npmCmd) { throw "npm.cmd not found. The Windows package vendors node_modules at build time." }
  Write-Host "==> npm ci --omit=dev into staged agent-service (offline Windows install)"
  Push-Location $stagedService
  try {
    & $npmCmd.Source ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
  Remove-Item -LiteralPath (Join-Path $stagedService ".npmrc") -Force
  $vendoredConfig = Join-Path $stagedService "node_modules\@tgitech\config\package.json"
  if (-not (Test-Path -LiteralPath $vendoredConfig)) {
    throw "npm ci did not install @tgitech/config into the Windows package."
  }

  Write-Host "==> Stage agent-ui (Windows install)"
  robocopy $AgentUiRoot (Join-Path $Staging "agent-ui") /E /XD node_modules /XF .env *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy agent-ui failed: $LASTEXITCODE" }

  New-Item -ItemType Directory -Force -Path (Join-Path $Staging "shared") | Out-Null
  Copy-Item -LiteralPath $npmrcSrc -Destination (Join-Path $Staging "shared\.npmrc") -Force

  if (-not $DefaultEnvFile) {
    $DefaultEnvFile = Join-Path $PackageRoot ".env.default"
  }
  if (-not (Test-Path -LiteralPath $DefaultEnvFile)) {
    throw "Missing default env file: $DefaultEnvFile. Pass -DefaultEnvFile or add packages/agent-service/.env.default"
  }
  Copy-Item -LiteralPath $DefaultEnvFile -Destination (Join-Path $Staging "shared\.env.default") -Force
  Write-Host "==> Bundled default env from $DefaultEnvFile"

  Copy-Item (Join-Path $ScriptsDir "install.sh") (Join-Path $Staging "install.sh") -Force
  Copy-Item (Join-Path $ScriptsDir "install.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "deploy-linux-core.sh") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "ecosystem.config.cjs") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "ecosystem.windows.config.cjs") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force

  function Set-UnixLineEndings {
    param([Parameter(Mandatory)][string]$Path)
    $text = [System.IO.File]::ReadAllText($Path)
    $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($Path, $text, $utf8NoBom)
  }

  foreach ($lfFile in @("install.sh", "deploy-linux-core.sh", "commands.json")) {
    Set-UnixLineEndings -Path (Join-Path $Staging $lfFile)
  }

  function Set-WindowsLineEndings {
    param([Parameter(Mandatory)][string]$Path)
    $text = [System.IO.File]::ReadAllText($Path)
    $text = $text -replace "`r`n", "`n" -replace "`r", "`n"
    $text = $text -replace "`n", "`r`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($Path, $text, $utf8NoBom)
  }

  Set-WindowsLineEndings -Path (Join-Path $Staging "install.ps1")

  Write-Host "==> Create $OutZip"
  if (Test-Path $OutZip) { Remove-Item -Force $OutZip }
  Compress-Archive -Path (Join-Path $Staging "*") -DestinationPath $OutZip -Force

  $hash = Get-FileHash -Path $OutZip -Algorithm SHA256
  $size = (Get-Item $OutZip).Length
  Write-Host ""
  Write-Host "Built: $OutZip"
  Write-Host "SHA256: $($hash.Hash.ToLower())"
  Write-Host "Size:   $size bytes"
  Write-Host "Package commands: agent-service/install-linux | agent-service/install-windows"
} finally {
  Clear-PackageBuildTemp
}
