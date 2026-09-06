#Requires -Version 5.1
param(
  [string]$NodeVersion = "24.18.0",
  [switch]$Silent
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$WorkDir = Join-Path $env:TEMP "infra-agent-installer"
$LogFile = Join-Path $Root "install.log"

function Test-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Refresh-ProcessPath {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machinePath;$userPath"
}

function Get-NodeExe {
  Refresh-ProcessPath
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($node) { return $node.Source }
  foreach ($candidate in @("C:\Program Files\nodejs\node.exe", "C:\Program Files (x86)\nodejs\node.exe")) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return $null
}

function Ensure-Node {
  $nodeExe = Get-NodeExe
  if ($nodeExe) {
    Write-Host "[OK] Node.js already installed: $(& $nodeExe --version)"
    return
  }

  $msiName = "node-v$NodeVersion-x64.msi"
  $msiPath = Join-Path $WorkDir $msiName
  $nodeUrl = "https://nodejs.org/dist/v$NodeVersion/$msiName"
  Write-Host "Downloading Node.js $NodeVersion ..."
  Invoke-WebRequest -Uri $nodeUrl -OutFile $msiPath -UseBasicParsing

  Write-Host "Installing Node.js $NodeVersion ..."
  $msiLog = Join-Path $Root "node-install.log"
  $process = Start-Process msiexec.exe -ArgumentList @("/i", $msiPath, "/qn", "/norestart", "/L*v", $msiLog) -Wait -PassThru
  Refresh-ProcessPath
  $nodeExe = Get-NodeExe
  if (-not $nodeExe) {
    throw "Node.js installation failed (MSI exit $($process.ExitCode)). See $msiLog"
  }
  Write-Host "[OK] Node.js ready: $(& $nodeExe --version) (MSI exit $($process.ExitCode))"
}

function Expand-Package {
  param([Parameter(Mandatory)][string]$Name)
  $zip = Join-Path $Root "$Name.zip"
  $destination = Join-Path $WorkDir $Name
  if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) { throw "Package not found: $zip" }
  if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
  Expand-Archive -LiteralPath $zip -DestinationPath $destination -Force
  $installer = Join-Path $destination "install.ps1"
  if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw "install.ps1 not found in $zip" }
  return $installer
}

if (-not (Test-Administrator)) { throw "Administrator privileges are required." }

New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
Start-Transcript -LiteralPath $LogFile -Append | Out-Null
try {
  Write-Host "==> Infra Agent installation"
  Ensure-Node

  Write-Host "==> Install PM2 Windows service"
  $pm2Installer = Expand-Package -Name "pm2-windows"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $pm2Installer
  if ($LASTEXITCODE -ne 0) { throw "PM2 installer failed with exit code $LASTEXITCODE" }
  $pm2Service = Get-Service -Name "PM2" -ErrorAction SilentlyContinue
  if (-not $pm2Service -or $pm2Service.Status -ne "Running") { throw "PM2 Windows service is not running." }

  Write-Host "==> Install agent-service + agent-ui"
  $agentInstaller = Expand-Package -Name "agent-service"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $agentInstaller
  if ($LASTEXITCODE -ne 0) { throw "Agent installer failed with exit code $LASTEXITCODE" }

  $pm2Cmd = "C:\pm2\npm\pm2.cmd"
  & $pm2Cmd describe infra-agent-service *> $null
  if ($LASTEXITCODE -ne 0) { throw "PM2 application infra-agent-service was not registered." }
  if (-not (Test-Path -LiteralPath "C:\infra-agent\current\agent-ui\launcher\start-hidden.ps1")) {
    throw "agent-ui launcher was not installed."
  }

  Write-Host "[OK] Node.js, PM2, agent-service, and agent-ui are installed."
} finally {
  Stop-Transcript | Out-Null
  if (Test-Path -LiteralPath $WorkDir) { Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
}
