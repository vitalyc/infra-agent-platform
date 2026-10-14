#Requires -Version 5.1
# Comment/uncomment JOBS_SQS_URL in C:\jobber\shared\.env (stage vs prod). Does not rewrite the URL values.
param(
  [Parameter(Mandatory)]
  [ValidateSet("stage", "prod")]
  [string]$Target,

  [string]$EnvFile = "",
  [switch]$SkipRestart
)

$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = "augmentor-jobber"
$BaseDir = if ($env:JOBBER_INSTALL_ROOT) { $env:JOBBER_INSTALL_ROOT } else { "C:\jobber" }
$SharedDir = Join-Path $BaseDir "shared"
$Pm2BinDir = "C:\pm2\npm"
$Pm2Home = "C:\pm2\home"

$StageUrl = "https://sqs.us-east-1.amazonaws.com/851725602794/augmentorJobs-stage.fifo"
$ProdUrl = "https://sqs.us-east-1.amazonaws.com/851725602794/augmentorJobs.fifo"

function Format-JobsSqsLine {
  param(
    [Parameter(Mandatory)][string]$Url,
    [Parameter(Mandatory)][bool]$Active
  )
  $line = "JOBS_SQS_URL=`"$Url`""
  if ($Active) { return $line }
  return "#$line"
}

function Get-DesiredJobsSqsLines {
  param([Parameter(Mandatory)][string]$QueueTarget)
  $stageActive = $QueueTarget -eq "stage"
  return @(
    (Format-JobsSqsLine -Url $StageUrl -Active $stageActive),
    (Format-JobsSqsLine -Url $ProdUrl -Active (-not $stageActive))
  )
}

function Test-IsJobsSqsLine {
  param([string]$Line)
  return [bool]($Line -match '^\s*#?\s*JOBS_SQS_URL\s*=')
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

function Get-JobsSqsLinesFrom {
  param($Lines)
  return @($Lines | Where-Object { Test-IsJobsSqsLine $_ })
}

if (-not $EnvFile) {
  $EnvFile = Join-Path $SharedDir ".env"
}
if (-not (Test-Path -LiteralPath $EnvFile)) {
  throw "Missing $EnvFile"
}

$desired = Get-DesiredJobsSqsLines -QueueTarget $Target
$file = Read-TextFilePreserving -Path $EnvFile
$lines = @($file.Lines)
$sqsIndices = @()
for ($i = 0; $i -lt $lines.Count; $i++) {
  if (Test-IsJobsSqsLine $lines[$i]) {
    $sqsIndices += $i
  }
}

$currentSqs = Get-JobsSqsLinesFrom -Lines $lines
Write-Host "Target queue: $Target"
Write-Host "Env file: $EnvFile"
if ($currentSqs.Count -eq 0) {
  Write-Host "Current JOBS_SQS_URL lines: (none)"
} else {
  Write-Host "Current JOBS_SQS_URL lines:"
  foreach ($line in $currentSqs) {
    Write-Host "  $line"
  }
}

$alreadyDesired = $false
if ($currentSqs.Count -eq $desired.Count) {
  $alreadyDesired = $true
  for ($i = 0; $i -lt $desired.Count; $i++) {
    if ($currentSqs[$i] -cne $desired[$i]) {
      $alreadyDesired = $false
      break
    }
  }
}

if ($alreadyDesired) {
  Write-Host "JOBS_SQS_URL already set for $Target (no file change)"
} else {
  $newLines = New-Object System.Collections.Generic.List[string]
  if ($sqsIndices.Count -eq 0) {
    foreach ($line in $lines) { $newLines.Add($line) }
    if ($newLines.Count -gt 0 -and $newLines[$newLines.Count - 1] -ne "") {
      $newLines.Add("")
    }
    foreach ($line in $desired) { $newLines.Add($line) }
  } else {
    $remove = @{}
    foreach ($idx in $sqsIndices) { $remove[$idx] = $true }
    $inserted = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
      if ($i -eq $sqsIndices[0] -and -not $inserted) {
        foreach ($line in $desired) { $newLines.Add($line) }
        $inserted = $true
      }
      if ($remove.ContainsKey($i)) { continue }
      $newLines.Add($lines[$i])
    }
  }
  Write-TextFilePreserving -Path $EnvFile -FileInfo $file -Lines @($newLines)
  Write-Host "Updated JOBS_SQS_URL lines:"
  foreach ($line in $desired) {
    Write-Host "  $line"
  }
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

Write-Host "Restarting PM2 app $AppName so it reloads .env"
$exitCode = Invoke-Pm2 @("restart", $AppName)
if ($exitCode -ne 0) {
  throw "pm2 restart $AppName failed with exit code $exitCode"
}

Write-Host "[OK] Jobber SQS target is $Target"
exit 0
