# Build commands/win/augmentor-jobber.zip for infra-agent package_command (Windows injecto hosts).
param(
  [string]$JobberRoot = "",
  [string]$DefaultEnvFile = ""
)

$ErrorActionPreference = "Stop"

$PackageRoot = $PSScriptRoot                      # packages/augmentor-jobber
$PackagesRoot = Split-Path $PackageRoot -Parent   # packages
$RepoRoot = Split-Path $PackagesRoot -Parent      # infra-agent-platform
$WorkRoot = Split-Path $RepoRoot -Parent          # sibling checkouts
$ScriptsDir = Join-Path $PackageRoot "scripts"
$DistDir = Join-Path $PackageRoot "dist"
$Staging = Join-Path $DistDir ".package-staging"
$CommandsDir = Join-Path $RepoRoot "commands\win"
$OutZip = Join-Path $CommandsDir "augmentor-jobber.zip"

if (-not $JobberRoot) {
  $JobberRoot = Join-Path $WorkRoot "augmentor-jobber"
}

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

$JobberPackageJson = Join-Path $JobberRoot "package.json"
if (-not (Test-Path $JobberPackageJson)) {
  throw "augmentor-jobber not found at $JobberRoot (expected package.json). Pass -JobberRoot."
}
$JobberVersion = [string]((Get-Content -LiteralPath $JobberPackageJson -Raw | ConvertFrom-Json).version).Trim()
if (-not $JobberVersion) {
  throw "augmentor-jobber/package.json has no version"
}
if (-not (Test-Path (Join-Path $JobberRoot "server.js"))) {
  throw "Missing server.js in $JobberRoot"
}
if (-not (Test-Path (Join-Path $JobberRoot "package-lock.json"))) {
  throw "Missing package-lock.json in $JobberRoot (required for npm ci on the host)."
}
if (-not (Test-Path $ScriptsDir)) {
  throw "Package scripts not found at $ScriptsDir"
}

$npmrcSrc = Join-Path $PackageRoot ".npmrc"
if (-not (Test-Path -LiteralPath $npmrcSrc)) {
  $npmrcSrc = Join-Path $JobberRoot ".npmrc"
}
if (-not (Test-Path -LiteralPath $npmrcSrc)) {
  $npmrcSrc = Join-Path $PackagesRoot "agent-service\.npmrc"
}
if (-not (Test-Path -LiteralPath $npmrcSrc)) {
  $npmrcSrc = Join-Path $RepoRoot "agent-service\.npmrc"
}
if (-not (Test-Path -LiteralPath $npmrcSrc)) {
  throw "Missing .npmrc for @tgitech/* GitHub Packages auth (tried packages/augmentor-jobber, jobber repo, packages/agent-service, agent-service)."
}

if (-not $DefaultEnvFile) {
  foreach ($candidate in @(
    (Join-Path $PackageRoot ".env.default"),
    "C:\Temp\jobber.env",
    (Join-Path $PackageRoot "env.default")
  )) {
    if (Test-Path -LiteralPath $candidate) {
      $DefaultEnvFile = $candidate
      break
    }
  }
  if (-not $DefaultEnvFile) {
    throw "Missing default env file. Pass -DefaultEnvFile, add packages/augmentor-jobber/.env.default, or C:\Temp\jobber.env"
  }
}
if (-not (Test-Path -LiteralPath $DefaultEnvFile)) {
  throw "Missing default env file: $DefaultEnvFile"
}

Clear-PackageBuildTemp
New-Item -ItemType Directory -Force -Path $Staging, $DistDir, $CommandsDir | Out-Null

try {
  Write-Host "==> Stage augmentor-jobber source from $JobberRoot"
  $jobberStaging = Join-Path $Staging "jobber"
  New-Item -ItemType Directory -Force -Path $jobberStaging | Out-Null
  robocopy $JobberRoot $jobberStaging /E /XD node_modules .git .vscode dist docs logs verify_logs /XF .env .env_ .npmrc *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy augmentor-jobber failed: $LASTEXITCODE" }

  New-Item -ItemType Directory -Force -Path (Join-Path $Staging "shared") | Out-Null
  Copy-Item -LiteralPath $npmrcSrc -Destination (Join-Path $Staging "shared\.npmrc") -Force
  Copy-Item -LiteralPath $DefaultEnvFile -Destination (Join-Path $Staging "shared\.env.default") -Force
  Write-Host "==> Bundled default env from $DefaultEnvFile"

  Copy-Item (Join-Path $ScriptsDir "install.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "switch-sqs.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "switch-sqs-stage.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "switch-sqs-prod.ps1") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "ecosystem.config.cjs") $Staging -Force
  Copy-Item (Join-Path $ScriptsDir "commands.json") $Staging -Force

  $commandsPath = Join-Path $Staging "commands.json"
  $commandsText = [System.IO.File]::ReadAllText($commandsPath)
  if ($commandsText -notmatch '"package_version"\s*:\s*"[^"]*"') {
    throw "commands.json missing package_version"
  }
  $commandsText = [regex]::Replace($commandsText, '"package_version"\s*:\s*"[^"]*"', "`"package_version`": `"$JobberVersion`"")
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($commandsPath, $commandsText, $utf8NoBom)
  Write-Host "==> package_version $JobberVersion (from $JobberPackageJson)"

  Set-UnixLineEndings -Path (Join-Path $Staging "commands.json")
  foreach ($ps1Name in @("install.ps1", "switch-sqs.ps1", "switch-sqs-stage.ps1", "switch-sqs-prod.ps1")) {
    Set-WindowsLineEndings -Path (Join-Path $Staging $ps1Name)
  }

  Write-Host "==> Create $OutZip"
  if (Test-Path $OutZip) { Remove-Item -Force $OutZip }
  Compress-Archive -Path (Join-Path $Staging "*") -DestinationPath $OutZip -Force

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($OutZip)
  try {
    $archiveFiles = @($archive.Entries | Where-Object { $_.Name } | ForEach-Object { $_.FullName.Replace("\", "/") })
    $expectedArchiveFiles = @(
      "install.ps1",
      "switch-sqs.ps1",
      "switch-sqs-stage.ps1",
      "switch-sqs-prod.ps1",
      "ecosystem.config.cjs",
      "commands.json",
      "jobber/package.json",
      "jobber/server.js",
      "shared/.env.default",
      "shared/.npmrc"
    )
    $missingArchiveFiles = @($expectedArchiveFiles | Where-Object { $_ -notin $archiveFiles })
    if ($missingArchiveFiles.Count -gt 0) {
      throw "Built archive is missing required file(s): $($missingArchiveFiles -join ', ')"
    }
  } finally {
    $archive.Dispose()
  }

  $hash = Get-FileHash -Path $OutZip -Algorithm SHA256
  $size = (Get-Item $OutZip).Length
  Write-Host ""
  Write-Host "Built: $OutZip"
  Write-Host "SHA256: $($hash.Hash.ToLower())"
  Write-Host "Size:   $size bytes"
  Write-Host "Package commands: augmentor-jobber/install, augmentor-jobber/sqs-stage, augmentor-jobber/sqs-prod"
} finally {
  Clear-PackageBuildTemp
}
