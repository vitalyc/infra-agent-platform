#Requires -Version 5.1
# Install or update agent-service + agent-ui under C:\infra-agent (Windows).
$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = "infra-agent-service"
$BaseDir = "C:\infra-agent"
$ReleasesDir = Join-Path $BaseDir "releases"
$SharedDir = Join-Path $BaseDir "shared"
$ServiceDir = "agent-service"
$UiDir = "agent-ui"
$Pm2BinDir = "C:\pm2\npm"
$Pm2Home = "C:\pm2\home"

if (-not $PSScriptRoot) {
  throw "Cannot resolve package root (PSScriptRoot is empty)."
}
$Root = $PSScriptRoot

$ReleaseStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd.HHmmss")
$ReleaseVersion = if ($env:RUN_ID) { "${ReleaseStamp}-$($env:RUN_ID)" } else { $ReleaseStamp }

$InstallLogDir = Join-Path $SharedDir "logs"
New-Item -ItemType Directory -Force -Path $InstallLogDir | Out-Null
$script:InstallLogPath = Join-Path $InstallLogDir "install-$ReleaseVersion.log"
$script:InstallLogEncoding = New-Object System.Text.UTF8Encoding $false

function Write-InstallLog {
  param([AllowEmptyString()][string]$Message = "")
  $line = [string]$Message
  try {
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
  } catch {
  }
  if ($script:InstallLogPath) {
    try {
      [System.IO.File]::AppendAllText($script:InstallLogPath, ($line + "`r`n"), $script:InstallLogEncoding)
    } catch {
    }
  }
}

# The agent captures this process's stdout. Write-Host / Write-Warning in Windows PowerShell
# go to the host UI and are dropped when that stdout is a pipe (package job, windowsHide).
function Write-Host {
  [CmdletBinding()]
  param(
    [Parameter(Position = 0, ValueFromPipeline = $true, ValueFromRemainingArguments = $true)]
    [object[]]$Object,
    [object]$Separator = " ",
    [switch]$NoNewline,
    [object]$ForegroundColor,
    [object]$BackgroundColor
  )
  begin { $buf = New-Object System.Collections.Generic.List[string] }
  process {
    foreach ($item in @($Object)) {
      if ($null -ne $item) { [void]$buf.Add([string]$item) }
    }
  }
  end {
    $text = [string]::Join([string]$Separator, $buf.ToArray())
    if ($NoNewline) {
      try {
        [Console]::Out.Write($text)
        [Console]::Out.Flush()
      } catch {
      }
      return
    }
    Write-InstallLog $text
  }
}

function Write-Warning {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true, Position = 0, ValueFromPipeline = $true)]
    [string]$Message
  )
  process { Write-InstallLog "WARNING: $Message" }
}

trap {
  Write-InstallLog ("ERROR: " + $_.Exception.Message)
  if ($_.ScriptStackTrace) { Write-InstallLog $_.ScriptStackTrace }
  exit 1
}

function Receive-LoggedProcessLines {
  param($Queue)
  $line = $null
  while ($Queue.TryDequeue([ref]$line)) {
    Write-InstallLog $line
  }
}

# cmd.exe /c so .cmd shims (npm.cmd) actually run. Both streams are read as they arrive
# and flushed to stdout; otherwise npm's stderr sits in a block buffer until the process exits.
function Invoke-LoggedProcess {
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [string[]]$ArgumentList = @(),
    [string]$WorkingDirectory = ""
  )
  $queue = New-Object "System.Collections.Concurrent.ConcurrentQueue[string]"
  $argText = ($ArgumentList | ForEach-Object {
    if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
  }) -join " "
  $cmdLine = '"{0}" {1}' -f $FilePath, $argText
  $comspec = $env:ComSpec
  if (-not $comspec) { $comspec = Join-Path $env:SystemRoot "System32\cmd.exe" }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $comspec
  $psi.Arguments = "/d /s /c `"$cmdLine`""
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }

  Write-InstallLog ("exec: " + $psi.Arguments)
  if ($WorkingDirectory) { Write-InstallLog "cwd: $WorkingDirectory" }

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  $proc.EnableRaisingEvents = $true
  $onLine = {
    if ($null -ne $EventArgs.Data) {
      [void]$Event.MessageData.Enqueue([string]$EventArgs.Data)
    }
  }
  $outSub = Register-ObjectEvent -InputObject $proc -EventName OutputDataReceived -MessageData $queue -Action $onLine
  $errSub = Register-ObjectEvent -InputObject $proc -EventName ErrorDataReceived -MessageData $queue -Action $onLine
  try {
    [void]$proc.Start()
    $proc.BeginOutputReadLine()
    $proc.BeginErrorReadLine()
    while (-not $proc.WaitForExit(200)) {
      Receive-LoggedProcessLines $queue
    }
    # WaitForExit() with no timeout finishes async redirect readers.
    $proc.WaitForExit()
    Receive-LoggedProcessLines $queue
    Start-Sleep -Milliseconds 200
    Receive-LoggedProcessLines $queue
    Write-InstallLog ("exit_code=" + $proc.ExitCode)
    return $proc.ExitCode
  } finally {
    Unregister-Event -SourceIdentifier $outSub.Name -ErrorAction SilentlyContinue
    Unregister-Event -SourceIdentifier $errSub.Name -ErrorAction SilentlyContinue
    if (-not $proc.HasExited) { try { $proc.Kill() } catch {} }
    $proc.Dispose()
  }
}

$NewDir = Join-Path $ReleasesDir $ReleaseVersion
$ServiceSrc = Join-Path $Root $ServiceDir
$ServiceRoot = Join-Path $NewDir $ServiceDir
$UiLauncherDir = Join-Path $NewDir "$UiDir\launcher"

Write-Host "install log: $script:InstallLogPath"
Write-Host "Installing $AppName + $UiDir $ReleaseVersion -> $NewDir"

  New-Item -ItemType Directory -Force -Path $ReleasesDir, (Join-Path $SharedDir "logs"), (Join-Path $SharedDir "jobs"), (Join-Path $SharedDir "service-config"), (Join-Path $SharedDir "config") | Out-Null

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $bundledDefault = Join-Path $Root "shared\.env.default"
  $example = Join-Path $ServiceSrc ".env.example"
  if (Test-Path -LiteralPath $bundledDefault) {
    Copy-Item -LiteralPath $bundledDefault -Destination $envFile
    Write-Host "Created $envFile from bundled shared\.env.default"
  } elseif (Test-Path -LiteralPath $example) {
    Copy-Item -LiteralPath $example -Destination $envFile
    Write-Warning "Created $envFile from .env.example - edit before production use."
  } else {
    throw "Missing $envFile (no bundled shared\.env.default or .env.example)"
  }
}

if (Test-Path -LiteralPath $NewDir) {
  Write-Warning "Release already exists, removing: $NewDir"
  Remove-Item -LiteralPath $NewDir -Recurse -Force -Confirm:$false
}
New-Item -ItemType Directory -Force -Path $NewDir | Out-Null

if (-not (Test-Path -LiteralPath $ServiceSrc)) {
  throw "Missing $ServiceDir\ in package root"
}

# node_modules is vendored by build.ps1. Copy it; do not reinstall from a registry.
robocopy $ServiceSrc $ServiceRoot /E /XF .env .npmrc *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy $ServiceDir -> release failed: $LASTEXITCODE"
}

$uiSrc = Join-Path $Root $UiDir
if (-not (Test-Path -LiteralPath $uiSrc)) {
  throw "Missing $UiDir\ in package root (required for Windows install)"
}
robocopy $uiSrc (Join-Path $NewDir $UiDir) /E /XD node_modules /XF .env *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy $UiDir -> release failed: $LASTEXITCODE"
}

if (-not (Test-Path -LiteralPath (Join-Path $ServiceRoot "package.json"))) {
  throw "Missing package.json in release ($ServiceRoot)"
}
if (-not (Test-Path -LiteralPath (Join-Path $UiLauncherDir "start-hidden.ps1"))) {
  throw "Missing $UiDir\launcher\start-hidden.ps1 in package root"
}

function Link-SharedFileToService {
  param(
    [Parameter(Mandatory)][string]$Name,
    [switch]$Required
  )
  $sharedPath = Join-Path $SharedDir $Name
  $servicePath = Join-Path $BaseDir "current\$ServiceDir\$Name"
  if (-not (Test-Path -LiteralPath $sharedPath)) {
    if ($Required) { throw "Missing $sharedPath" }
    return
  }
  $serviceDir = Split-Path $servicePath -Parent
  if (-not (Test-Path -LiteralPath $serviceDir)) {
    New-Item -ItemType Directory -Force -Path $serviceDir | Out-Null
  }
  if (Test-Path -LiteralPath $servicePath) {
    Remove-Item -LiteralPath $servicePath -Force -Confirm:$false
  }
  New-Item -ItemType HardLink -Path $servicePath -Target $sharedPath | Out-Null
}

Copy-Item -LiteralPath (Join-Path $Root "ecosystem.windows.config.cjs") -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

$bundledNpmrc = Join-Path $Root "shared\.npmrc"
$npmrc = Join-Path $SharedDir ".npmrc"
if (-not (Test-Path -LiteralPath $npmrc)) {
  if (-not (Test-Path -LiteralPath $bundledNpmrc)) {
    throw "Missing $npmrc and no bundled shared\.npmrc in package."
  }
  Copy-Item -LiteralPath $bundledNpmrc -Destination $npmrc -Force
  Write-Host "Seeded $npmrc from package."
}
if (Test-Path -LiteralPath (Join-Path $ServiceRoot ".npmrc")) {
  Remove-Item -LiteralPath (Join-Path $ServiceRoot ".npmrc") -Force -Confirm:$false
}
New-Item -ItemType HardLink -Path (Join-Path $ServiceRoot ".npmrc") -Target $npmrc | Out-Null

$bundledConfig = Join-Path $ServiceRoot "node_modules\@tgitech\config\package.json"
if (-not (Test-Path -LiteralPath $bundledConfig)) {
  throw "Bundled node_modules\@tgitech\config is missing. Rebuild commands/agent-service.zip on a machine that can reach the npm registry. install-windows does not run npm ci."
}
$bundledVersion = "?"
try {
  $bundledVersion = [string](Get-Content -LiteralPath $bundledConfig -Raw | ConvertFrom-Json).version
} catch {
}
Write-Host "Using bundled node_modules (no npm registry). @tgitech/config $bundledVersion"

$nodeCmd = $null
$nodeOnPath = Get-Command node.exe -ErrorAction SilentlyContinue
if ($nodeOnPath) { $nodeCmd = $nodeOnPath.Source }
if (-not $nodeCmd) {
  throw "node.exe not found. Install Node.js and ensure it is on PATH."
}
Write-Host "node: $nodeCmd"
$loadExit = Invoke-LoggedProcess -FilePath $nodeCmd -ArgumentList @(
  "-e",
  "require('@tgitech/config'); require('@aws-sdk/client-s3'); require('adm-zip'); require('fast-glob'); console.log('bundled modules load ok')"
) -WorkingDirectory $ServiceRoot
if ($loadExit -ne 0) {
  throw "Bundled node_modules failed to load (exit $loadExit)"
}

function Remove-CurrentJunction {
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return }
  # Remove-Item on a junction with a populated target prompts for confirmation; rmdir removes the link only.
  cmd.exe /c "rmdir `"$Path`""
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to remove current junction: $Path (exit $LASTEXITCODE)"
  }
}

$current = Join-Path $BaseDir "current"
Remove-CurrentJunction -Path $current
New-Item -ItemType Junction -Path $current -Target $NewDir | Out-Null

Link-SharedFileToService -Name ".env"
Link-SharedFileToService -Name ".npmrc" -Required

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

function Test-Pm2AppExists {
  param([Parameter(Mandatory)][string]$Name)
  return (Invoke-Pm2 @("describe", $Name)) -eq 0
}

function Get-SchtasksExe {
  $exe = Join-Path $env:SystemRoot "System32\schtasks.exe"
  if (Test-Path -LiteralPath $exe) { return $exe }
  $resolved = Get-Command schtasks.exe -ErrorAction SilentlyContinue
  if ($resolved) { return $resolved.Source }
  return $null
}

function Invoke-Schtasks {
  param([Parameter(Mandatory)][string[]]$SchtasksArgs)
  $exe = Get-SchtasksExe
  if (-not $exe) {
    Write-Warning "schtasks.exe not found; skipping scheduled task step."
    return $false
  }
  # Native stderr from schtasks (e.g. delete when task missing) must not abort install.ps1.
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & $exe @SchtasksArgs 2>&1 | ForEach-Object { Write-Host $_.ToString() }
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Install-AgentUiLauncher {
  $launcherDir = Join-Path $BaseDir "current\$UiDir\launcher"
  $startPs1 = Join-Path $launcherDir "start-hidden.ps1"
  if (-not (Test-Path -LiteralPath $startPs1)) {
    throw "Missing UI launcher: $startPs1"
  }

  # Package jobs run as SYSTEM: per-user Startup is wrong/skipped. Common Startup runs at each user logon.
  if ($env:USERNAME -eq "SYSTEM") {
    $startup = [Environment]::GetFolderPath("CommonStartup")
    Write-Host "Registering UI launcher in All Users Startup (install ran as SYSTEM)..."
  } else {
    $startup = [Environment]::GetFolderPath("Startup")
  }

  # Hidden PowerShell starts node with -WindowStyle Hidden (no console for users to close).
  $shortcutPath = Join-Path $startup "InfraAgentUI.lnk"
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $wsh = New-Object -ComObject WScript.Shell
  $lnk = $wsh.CreateShortcut($shortcutPath)
  $lnk.TargetPath = $psExe
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startPs1`""
  $lnk.WorkingDirectory = $launcherDir
  $lnk.WindowStyle = 7
  $lnk.Description = "infra-agent UI launcher (no console)"
  $lnk.Save()
  Write-Host "[OK] UI launcher shortcut -> $shortcutPath"

  # Do not also register an ONLOGON scheduled task: that used to start a second
  # poll-open + session-tasks pair (6–7 node.exe: PM2 god + agent + 2× launchers).
  $null = Invoke-Schtasks @("/Delete", "/TN", "InfraAgentUILauncher", "/F")
  Start-AgentUiLauncherNow -StartPs1 $startPs1
}

function Start-AgentUiLauncherNow {
  param([Parameter(Mandatory)][string]$StartPs1)
  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"

  if ($env:USERNAME -ne "SYSTEM") {
    Write-Host "Starting agent-ui launcher in current user session..."
    Start-Process -FilePath $psExe `
      -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $StartPs1) `
      -WindowStyle Hidden | Out-Null
    Write-Host "[OK] agent-ui launcher started"
    return
  }

  $loggedOnUser = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).UserName
  if (-not $loggedOnUser) {
    Write-Warning "Install ran as SYSTEM with no interactive user logged on; agent-ui starts at next user logon."
    return
  }

  $onceTask = "InfraAgentUI-StartNow"
  $null = Invoke-Schtasks @("/Delete", "/TN", $onceTask, "/F")
  $tr = "$psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartPs1`""
  if (-not (Invoke-Schtasks @("/Create", "/TN", $onceTask, "/TR", $tr, "/SC", "ONCE", "/ST", "23:59", "/SD", "01/01/2099", "/RU", $loggedOnUser, "/IT", "/F"))) {
    Write-Warning "Could not create one-shot UI launcher task for $loggedOnUser (Startup shortcut still registered)."
    return
  }
  $null = Invoke-Schtasks @("/Run", "/TN", $onceTask)
  Start-Sleep -Seconds 2
  $null = Invoke-Schtasks @("/Delete", "/TN", $onceTask, "/F")
  Write-Host "[OK] agent-ui launcher started for $loggedOnUser"
}

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

Install-AgentUiLauncher

$ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"

function Start-Pm2AppInProcess {
  if (Test-Pm2AppExists -Name $AppName) {
    $null = Invoke-Pm2 @("delete", $AppName)
  }
  $exitCode = Invoke-Pm2 @("start", $ecosystem, "--only", $AppName)
  if ($exitCode -ne 0) {
    throw "pm2 start/reload failed with exit code $exitCode"
  }
  $exitCode = Invoke-Pm2 @("save")
  if ($exitCode -ne 0) {
    throw "pm2 save failed with exit code $exitCode"
  }
}

# Exceptional self-update: package jobs run as a child of this same PM2 app.
# In-process pm2 delete would kill the job mid-flight and Plane would mark failure.
# When RUN_ID is set, stage is done - detach PM2 restart so the agent can report success first.
$SelfUpdateFromAgent = [bool]$env:RUN_ID
if ($SelfUpdateFromAgent) {
  $jobsDir = Join-Path $SharedDir "jobs"
  New-Item -ItemType Directory -Force -Path $jobsDir | Out-Null
  $restartLog = Join-Path $jobsDir "self-restart-$ReleaseVersion.log"
  $restartPs1 = Join-Path $jobsDir "self-restart-$ReleaseVersion.ps1"
  $delaySec = 8
  $pm2CmdPath = Join-Path $Pm2BinDir "pm2.cmd"

  # Literal here-string + placeholders (avoids expandable @"..."@ quote/encoding pitfalls).
  $restartBody = @'
#Requires -Version 5.1
$ErrorActionPreference = "Continue"
$log = "__RESTART_LOG__"
function Log($m) {
  $line = "{0} {1}" -f (Get-Date).ToUniversalTime().ToString("o"), $m
  Add-Content -LiteralPath $log -Value $line
  Write-Host $line
}
Log "self-restart begin for __APP_NAME__ (release __RELEASE_VERSION__)"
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
Log "pm2 start __ECOSYSTEM__ --only __APP_NAME__"
& $pm2 start "__ECOSYSTEM__" --only "__APP_NAME__" 2>&1 | ForEach-Object { Log $_.ToString() }
if ($LASTEXITCODE -ne 0) { Log "ERROR: pm2 start exit $LASTEXITCODE"; exit $LASTEXITCODE }
& $pm2 save 2>&1 | ForEach-Object { Log $_.ToString() }
Log "self-restart done - host should return GREEN if agent heartbeats again"
exit 0
'@
  $restartBody = $restartBody.
    Replace("__RESTART_LOG__", $restartLog).
    Replace("__APP_NAME__", $AppName).
    Replace("__RELEASE_VERSION__", $ReleaseVersion).
    Replace("__DELAY_SEC__", [string]$delaySec).
    Replace("__PM2_BIN_DIR__", $Pm2BinDir).
    Replace("__PM2_HOME__", $Pm2Home).
    Replace("__PM2_CMD__", $pm2CmdPath).
    Replace("__ECOSYSTEM__", $ecosystem)

  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($restartPs1, $restartBody, $utf8NoBom)

  Write-Host ""
  Write-Host "[SELF-UPDATE] This package job updates $AppName while that same PM2 process is running the job."
  Write-Host "[SELF-UPDATE] Calling 'pm2 delete $AppName' in-process would kill this install mid-flight;"
  Write-Host "[SELF-UPDATE] Plane would then show failure even though staging already succeeded."
  Write-Host "[SELF-UPDATE] Release is staged at $current ($ReleaseVersion)."
  Write-Host "[SELF-UPDATE] Detaching PM2 restart in ~${delaySec}s so this job can exit 0 and report success first."
  Write-Host "[SELF-UPDATE] Success signal: host returns GREEN (agent heartbeats again)."
  Write-Host "[SELF-UPDATE] Restart script: $restartPs1"
  Write-Host "[SELF-UPDATE] Restart log:    $restartLog"
  Write-Host ""

  $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  Start-Process -FilePath $psExe -ArgumentList @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", $restartPs1
  ) -WindowStyle Hidden | Out-Null

  Write-Host "[OK] $AppName $ReleaseVersion staged at $current (PM2 restart detached)"
  Write-Host "[OK] $UiDir launcher step finished"
  Write-Host "[OK] Self-update: job exiting 0 - watch host go GREEN after restart"
  exit 0
}

Start-Pm2AppInProcess

Write-Host "[OK] $AppName $ReleaseVersion deployed at $current"
Write-Host "[OK] $UiDir launcher step finished"
