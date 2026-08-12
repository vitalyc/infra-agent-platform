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

  Write-Host "==> Stage agent-ui (Windows install)"
  robocopy $AgentUiRoot (Join-Path $Staging "agent-ui") /E /XD node_modules /XF .env *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy agent-ui failed: $LASTEXITCODE" }

  $npmrcSrc = Join-Path $PackageRoot ".npmrc"
  if (-not (Test-Path -LiteralPath $npmrcSrc)) {
    $npmrcSrc = Join-Path $SourceDir ".npmrc"
  }
  if (-not (Test-Path -LiteralPath $npmrcSrc)) {
    throw "Missing packages/agent-service/.npmrc (or agent-service/.npmrc) for @tgitech/* GitHub Packages auth."
  }
  New-Item -ItemType Directory -Force -Path (Join-Path $Staging "shared") | Out-Null
  Copy-Item -LiteralPath $npmrcSrc -Destination (Join-Path $Staging "shared\.npmrc") -Force

  if (-not $DefaultEnvFile) {
    $DefaultEnvFile = "C:\tmp\22\.env"
  }
  if (-not (Test-Path -LiteralPath $DefaultEnvFile)) {
    $DefaultEnvFile = Join-Path $PackageRoot ".env.default"
  }
  if (-not (Test-Path -LiteralPath $DefaultEnvFile)) {
    throw "Missing default env file. Pass -DefaultEnvFile or add packages/agent-service/.env.default"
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
