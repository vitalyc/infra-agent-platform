#Requires -Version 5.1
# Set CONTROL_PLANE_BASE_URL in C:\infra-agent\shared\.env and restart PM2 infra-agent-service.
# Target: lab (http://vtest.tgirb.com) or prod (https://infra.virtualott.com).
param(
  [Parameter(Mandatory)]
  [ValidateSet("lab", "prod")]
  [string]$Target,

  [string]$EnvFile = "",
  [switch]$SkipRestart
)

$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$LabUrl = "http://vtest.tgirb.com"
$ProdUrl = "https://infra.virtualott.com"
$ProdBootstrap = "r2hk35Krn_UKO2SiRx-slzcx22GP2SOiIpv59OKrk8w"
$DesiredUrl = if ($Target -eq "prod") { $ProdUrl } else { $LabUrl }
$DesiredBootstrap = if ($Target -eq "prod") { $ProdBootstrap } else { "" }

$AppName = "infra-agent-service"
$BaseDir = if ($env:INFRA_AGENT_INSTALL_ROOT) { $env:INFRA_AGENT_INSTALL_ROOT } else { "C:\infra-agent" }
$SharedDir = Join-Path $BaseDir "shared"
$Ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"
$Pm2BinDir = "C:\pm2\npm"
$Pm2Home = "C:\pm2\home"
$DelaySec = 8
if ($env:RESTART_DELAY_SECONDS -match '^\d+$') {
  $DelaySec = [int]$env:RESTART_DELAY_SECONDS
}

function Normalize-PlaneUrl {
  param([string]$Raw)
  if ($null -eq $Raw) { return "" }
  $u = $Raw.Trim()
  if (($u.StartsWith('"') -and $u.EndsWith('"')) -or ($u.StartsWith("'") -and $u.EndsWith("'"))) {
    $u = $u.Substring(1, $u.Length - 2)
  }
  return $u.TrimEnd('/')
}

function Test-IsEnvKeyLine {
  param([string]$Line, [string]$Key)
  return [bool]($Line -match ("^\s*" + [regex]::Escape($Key) + "\s*="))
}

function Set-EnvKeyLines {
  param(
    [string[]]$Lines,
    [string]$Key,
    [string]$Value
  )
  $desiredLine = "$Key=$Value"
  $newLines = New-Object System.Collections.Generic.List[string]
  $inserted = $false
  foreach ($line in $Lines) {
    if (Test-IsEnvKeyLine -Line $line -Key $Key) {
      if (-not $inserted) {
        $newLines.Add($desiredLine)
        $inserted = $true
      }
      continue
    }
    $newLines.Add($line)
  }
  if (-not $inserted) {
    if ($newLines.Count -gt 0 -and $newLines[$newLines.Count - 1] -ne "") {
      $newLines.Add("")
    }
    $newLines.Add($desiredLine)
  }
  return @($newLines)
}

function Read-TextFilePreserving {
  param([Parameter(Mandatory)][string]$Path)
  $bytes = [IO.File]::ReadAllBytes($Path)
  $utf8Bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
  $encoding = New-Object System.Text.UTF8Encoding $utf8Bom
  $raw = $encoding.GetString($bytes)
  $newline = "`r`n"
  if ($raw -match "`r`n") {
    $newline = "`r`n"
  } elseif ($raw.Contains("`n")) {
    $newline = "`n"
  } elseif ($raw.Contains("`r")) {
    $newline = "`r"
  }
  $hadTrailingNewline = $raw.EndsWith("`n") -or $raw.EndsWith("`r")
  $lines = [regex]::Split($raw, "`r`n|`n|`r")
  if ($hadTrailingNewline -and $lines.Count -gt 1 -and $lines[$lines.Count - 1] -eq "") {
    $lines = @($lines[0..($lines.Count - 2)])
  } elseif ($hadTrailingNewline -and $lines.Count -eq 1 -and $lines[0] -eq "") {
    $lines = @()
  }
  return @{
    Lines              = @($lines)
    Newline            = $newline
    HadTrailingNewline = $hadTrailingNewline
    Encoding           = $encoding
  }
}

function Write-TextFilePreserving {
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)]$FileInfo,
    $Lines
  )
  $Lines = @($Lines)
  $text = [string]::Join($FileInfo.Newline, $Lines)
  if ($FileInfo.HadTrailingNewline -or $Lines.Count -eq 0) {
    $text += $FileInfo.Newline
  }
  [IO.File]::WriteAllText($Path, $text, $FileInfo.Encoding)
}

if (-not $EnvFile) {
  $EnvFile = Join-Path $SharedDir ".env"
}
if (-not (Test-Path -LiteralPath $EnvFile)) {
  throw "Missing $EnvFile"
}

$file = Read-TextFilePreserving -Path $EnvFile
$lines = @($file.Lines)
$currentRaw = ""
foreach ($line in $lines) {
  if (Test-IsEnvKeyLine -Line $line -Key "CONTROL_PLANE_BASE_URL") {
    $currentRaw = ($line -split "=", 2)[1]
    break
  }
}
$currentNorm = Normalize-PlaneUrl $currentRaw
$desiredNorm = Normalize-PlaneUrl $DesiredUrl

Write-Host "Target plane: $Target ($DesiredUrl)"
Write-Host "Env file: $EnvFile"
if ($currentRaw) {
  Write-Host "Current CONTROL_PLANE_BASE_URL: $currentRaw"
} else {
  Write-Host "Current CONTROL_PLANE_BASE_URL: <missing>"
}

$lines = Set-EnvKeyLines -Lines $lines -Key "CONTROL_PLANE_BASE_URL" -Value $DesiredUrl
if ($DesiredBootstrap) {
  $lines = Set-EnvKeyLines -Lines $lines -Key "CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN" -Value $DesiredBootstrap
}

Write-TextFilePreserving -Path $EnvFile -FileInfo $file -Lines @($lines)
if ($currentNorm -eq $desiredNorm) {
  Write-Host "CONTROL_PLANE_BASE_URL already $DesiredUrl (file normalized)"
} else {
  Write-Host "Updated CONTROL_PLANE_BASE_URL=$DesiredUrl"
}
if ($DesiredBootstrap) {
  Write-Host "Updated CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN (prod)"
}

if ($SkipRestart) {
  Write-Host "SkipRestart set; PM2 $AppName was not restarted"
  exit 0
}

function Get-Pm2Cmd {
  $cmd = Join-Path $Pm2BinDir "pm2.cmd"
  if (Test-Path -LiteralPath $cmd) { return $cmd }
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  throw "pm2.cmd not found. Run pm2-windows/install first."
}

function Invoke-Pm2 {
  param([Parameter(Mandatory)][string[]]$Pm2Args)
  $pm2Cmd = Get-Pm2Cmd
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $pm2Cmd @Pm2Args 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    return $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

$describe = Invoke-Pm2 @("describe", $AppName)
if ($describe -ne 0) {
  Write-Warning "PM2 app $AppName is not running; $EnvFile updated but process was not restarted"
  exit 0
}

# Package jobs run as a child of this same PM2 app.
if ($env:RUN_ID) {
  $jobsDir = Join-Path $SharedDir "jobs"
  New-Item -ItemType Directory -Force -Path $jobsDir | Out-Null
  $restartLog = Join-Path $jobsDir "plane-url-restart-$($env:RUN_ID).log"
  $restartPs1 = Join-Path $jobsDir "plane-url-restart-$($env:RUN_ID).ps1"
  $pm2CmdPath = Get-Pm2Cmd
  $restartBody = @'
#Requires -Version 5.1
$ErrorActionPreference = "Continue"
$log = "__RESTART_LOG__"
function Log($m) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("o"), $m
  Add-Content -LiteralPath $log -Value $line
  Write-Host $line
}
Log "plane-url restart begin for __APP_NAME__ (target __TARGET__)"
Start-Sleep -Seconds __DELAY_SEC__
$env:Path = "__PM2_BIN_DIR__;" + $env:Path
$env:PM2_HOME = "__PM2_HOME__"
$pm2 = "__PM2_CMD__"
if (-not (Test-Path -LiteralPath $pm2)) {
  $resolved = Get-Command pm2.cmd -ErrorAction SilentlyContinue
  if ($resolved) { $pm2 = $resolved.Source } else { Log "ERROR: pm2.cmd not found"; exit 1 }
}
& $pm2 describe "__APP_NAME__" 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
  Log "pm2 delete __APP_NAME__"
  & $pm2 delete "__APP_NAME__" 2>&1 | ForEach-Object { Log $_.ToString() }
}
$eco = "__ECOSYSTEM__"
if (-not (Test-Path -LiteralPath $eco)) { Log "ERROR: missing $eco"; exit 1 }
# Package jobs inherit the old plane URL in this process. PM2 copies it into the
# new app; dotenv will not override CONTROL_PLANE_BASE_URL.
Remove-Item Env:CONTROL_PLANE_BASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN -ErrorAction SilentlyContinue
Log "pm2 start $eco --only __APP_NAME__ (cleared inherited plane URL)"
& $pm2 start $eco --only "__APP_NAME__" 2>&1 | ForEach-Object { Log $_.ToString() }
& $pm2 save 2>&1 | ForEach-Object { Log $_.ToString() }
Log "plane-url restart done - host should enroll on __DESIRED_URL__"
exit 0
'@
  $restartBody = $restartBody.
    Replace("__RESTART_LOG__", $restartLog).
    Replace("__APP_NAME__", $AppName).
    Replace("__TARGET__", $Target).
    Replace("__DELAY_SEC__", [string]$DelaySec).
    Replace("__PM2_BIN_DIR__", $Pm2BinDir).
    Replace("__PM2_HOME__", $Pm2Home).
    Replace("__PM2_CMD__", $pm2CmdPath).
    Replace("__DESIRED_URL__", $DesiredUrl).
    Replace("__ECOSYSTEM__", $Ecosystem)
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($restartPs1, $restartBody, $utf8NoBom)

  Write-Host "[SELF-UPDATE] Detaching PM2 restart in ~${DelaySec}s so this job can exit 0 on the current plane."
  Write-Host "[SELF-UPDATE] After restart the agent will enroll at $DesiredUrl"
  Write-Host "[SELF-UPDATE] Restart log: $restartLog"
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  Start-Process -FilePath $psExe -ArgumentList @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", $restartPs1
  ) -WindowStyle Hidden | Out-Null
  Write-Host "[OK] CONTROL_PLANE_BASE_URL=$DesiredUrl (PM2 restart detached)"
  exit 0
}

Write-Host "Reloading PM2 app $AppName from $Ecosystem so dotenv re-reads .env"
if (-not (Test-Path -LiteralPath $Ecosystem)) {
  throw "Missing $Ecosystem"
}
$describe = Invoke-Pm2 @("describe", $AppName)
if ($describe -eq 0) {
  $null = Invoke-Pm2 @("delete", $AppName)
}
Remove-Item Env:CONTROL_PLANE_BASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN -ErrorAction SilentlyContinue
$exitCode = Invoke-Pm2 @("start", $Ecosystem, "--only", $AppName)
if ($exitCode -ne 0) {
  throw "pm2 start $AppName failed with exit code $exitCode"
}
$null = Invoke-Pm2 @("save")
Write-Host "[OK] agent-service CONTROL_PLANE_BASE_URL is $Target ($DesiredUrl)"
exit 0
