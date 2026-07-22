#Requires -Version 5.1
<#
.SYNOPSIS
  Install or update infra-agent-platform agent-service (+ agent-ui) from an S3 zip.

.PARAMETER S3ArtifactUri
  Full S3 URI, e.g. s3://my-bucket/infra-agent/dev/agent-service/abc123.zip

.PARAMETER InstallRoot
  Base directory on the host (default C:\infra-agent).

.PARAMETER ServiceName
  Windows service name managed by NSSM (default InfraAgentService).

.PARAMETER ControlPlaneBaseUrl
  Written to .env when missing (required for enroll).
#>
param(
  [Parameter(Mandatory = $true)]
  [string] $S3ArtifactUri,

  [string] $InstallRoot = "C:\infra-agent",
  [string] $ServiceName = "InfraAgentService",
  [string] $ControlPlaneBaseUrl = "",
  [string] $AgentBootstrapToken = "",
  [string] $LogsS3Bucket = "",
  [string] $LogsS3Region = "us-east-1"
)

$ErrorActionPreference = "Stop"

function Ensure-Dir([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
}

function Ensure-NodeOnPath {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) { return $node.Source }
  $candidates = @(
    "C:\Program Files\nodejs\node.exe",
    "C:\Program Files (x86)\nodejs\node.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c) { return $c }
  }
  throw "Node.js not found. Install Node 18+ on this host before running the agent."
}

function Ensure-Nssm {
  $nssm = Get-Command nssm -ErrorAction SilentlyContinue
  if ($nssm) { return $nssm.Source }
  $dest = Join-Path $InstallRoot "tools\nssm.exe"
  if (Test-Path -LiteralPath $dest) { return $dest }
  Ensure-Dir (Split-Path $dest -Parent)
  $zipUrl = "https://nssm.cc/release/nssm-2.24.zip"
  $tmpZip = Join-Path $env:TEMP "nssm.zip"
  $tmpDir = Join-Path $env:TEMP "nssm-extract"
  Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing
  if (Test-Path $tmpDir) { Remove-Item -Recurse -Force $tmpDir }
  Expand-Archive -Path $tmpZip -DestinationPath $tmpDir -Force
  $exe = Get-ChildItem -Path $tmpDir -Recurse -Filter "nssm.exe" |
    Where-Object { $_.FullName -match "win64" } |
    Select-Object -First 1
  if (-not $exe) { throw "nssm.exe not found in $tmpZip" }
  Copy-Item -LiteralPath $exe.FullName -Destination $dest -Force
  return $dest
}

function Stop-AgentService([string]$NssmPath) {
  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $svc) { return }
  & $NssmPath stop $ServiceName 2>$null | Out-Null
  Start-Sleep -Seconds 2
}

function Start-AgentService([string]$NssmPath) {
  & $NssmPath start $ServiceName 2>$null | Out-Null
}

function Install-AgentService([string]$NssmPath, [string]$NodeExe, [string]$AppDir) {
  $serverJs = Join-Path $AppDir "agent-service\src\server.js"
  if (-not (Test-Path -LiteralPath $serverJs)) {
    throw "Missing $serverJs in deployed artifact"
  }

  $existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if ($existing) {
    Stop-AgentService $NssmPath
    & $NssmPath set $ServiceName Application $NodeExe | Out-Null
    & $NssmPath set $ServiceName AppDirectory $AppDir | Out-Null
    & $NssmPath set $ServiceName AppParameters "`"$serverJs`"" | Out-Null
    return
  }

  & $NssmPath install $ServiceName $NodeExe "`"$serverJs`"" | Out-Null
  & $NssmPath set $ServiceName AppDirectory $AppDir | Out-Null
  & $NssmPath set $ServiceName DisplayName "Infra Agent Service" | Out-Null
  & $NssmPath set $ServiceName Description "infra-agent-platform host agent" | Out-Null
  & $NssmPath set $ServiceName Start SERVICE_AUTO_START | Out-Null
  & $NssmPath set $ServiceName AppStdout (Join-Path $InstallRoot "logs\agent-service.stdout.log") | Out-Null
  & $NssmPath set $ServiceName AppStderr (Join-Path $InstallRoot "logs\agent-service.stderr.log") | Out-Null
}

function Ensure-AgentEnv([string]$AppDir) {
  $envPath = Join-Path $AppDir "agent-service\.env"
  $example = Join-Path $AppDir "agent-service\.env.example"
  if (-not (Test-Path -LiteralPath $envPath)) {
    if (-not (Test-Path -LiteralPath $example)) {
      throw "Missing agent-service\.env and .env.example"
    }
    Copy-Item -LiteralPath $example -Destination $envPath
  }

  $lines = Get-Content -LiteralPath $envPath
  $map = @{
    "CONTROL_PLANE_BASE_URL"           = $ControlPlaneBaseUrl
    "CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN" = $AgentBootstrapToken
    "LOG_UPLOAD_S3_BUCKET"             = $LogsS3Bucket
    "LOG_UPLOAD_S3_REGION"             = $LogsS3Region
    "LOG_UPLOAD_MODE"                  = "s3"
    "PROCESS_DISCOVERY_ENABLED"        = "true"
  }
  $out = New-Object System.Collections.Generic.List[string]
  $seen = @{}
  foreach ($line in $lines) {
    $updated = $line
    foreach ($key in $map.Keys) {
      if ($line -match "^\s*$key\s*=" -and $map[$key]) {
        $updated = "$key=$($map[$key])"
        $seen[$key] = $true
      }
    }
    $out.Add($updated)
  }
  foreach ($key in $map.Keys) {
    if (-not $seen[$key] -and $map[$key]) {
      $out.Add("$key=$($map[$key])")
    }
  }
  Set-Content -LiteralPath $envPath -Value $out -Encoding UTF8
}

function Install-UiLauncherShortcut([string]$AppDir) {
  $startup = [Environment]::GetFolderPath("Startup")
  $shortcutPath = Join-Path $startup "InfraAgentUI.lnk"
  $launcherDir = Join-Path $AppDir "agent-ui\launcher"
  $startPs1 = Join-Path $launcherDir "start-hidden.ps1"
  if (-not (Test-Path -LiteralPath $startPs1)) { return }

  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $wsh = New-Object -ComObject WScript.Shell
  $lnk = $wsh.CreateShortcut($shortcutPath)
  $lnk.TargetPath = $psExe
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startPs1`""
  $lnk.WorkingDirectory = $launcherDir
  $lnk.WindowStyle = 7
  $lnk.Description = "infra-agent UI launcher (no console)"
  $lnk.Save()
}

Write-Host "Installing from $S3ArtifactUri"

$aws = Get-Command aws -ErrorAction SilentlyContinue
if (-not $aws) { throw "AWS CLI not found. Instance profile must be able to read the artifact bucket." }

Ensure-Dir $InstallRoot
Ensure-Dir (Join-Path $InstallRoot "releases")
Ensure-Dir (Join-Path $InstallRoot "logs")

$stamp = Get-Date -Format "yyyyMMddHHmmss"
$releaseDir = Join-Path $InstallRoot "releases\$stamp"
$zipPath = Join-Path $InstallRoot "staging.zip"

& aws s3 cp $S3ArtifactUri $zipPath
if ($LASTEXITCODE -ne 0) { throw "aws s3 cp failed ($LASTEXITCODE)" }

Ensure-Dir $releaseDir
Expand-Archive -Path $zipPath -DestinationPath $releaseDir -Force
Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue

$currentLink = Join-Path $InstallRoot "current"
if (Test-Path -LiteralPath $currentLink) {
  Remove-Item -LiteralPath $currentLink -Recurse -Force
}
New-Item -ItemType Junction -Path $currentLink -Target $releaseDir | Out-Null

$nodeExe = Ensure-NodeOnPath
$nssmExe = Ensure-Nssm
Ensure-AgentEnv $releaseDir
Install-AgentService $nssmExe $nodeExe $releaseDir
Install-UiLauncherShortcut $releaseDir
Start-AgentService $nssmExe

Write-Host "Deploy complete. Current release: $releaseDir"
Write-Host "Health: http://127.0.0.1:42873/health"
