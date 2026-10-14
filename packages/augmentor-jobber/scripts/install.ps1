#Requires -Version 5.1
# Install or update augmentor-jobber under C:\jobber (Windows injecto hosts).
$ErrorActionPreference = "Stop"
$ConfirmPreference = "None"

$AppName = "augmentor-jobber"
$BaseDir = if ($env:JOBBER_INSTALL_ROOT) { $env:JOBBER_INSTALL_ROOT } else { "C:\jobber" }
$ReleasesDir = Join-Path $BaseDir "releases"
$SharedDir = Join-Path $BaseDir "shared"
$KeepReleases = 5
if ($env:KEEP_RELEASES -match "^\d+$") {
  $KeepReleases = [int]$env:KEEP_RELEASES
}
$Pm2BinDir = "C:\pm2\npm"
$Pm2Home = "C:\pm2\home"

if (-not $PSScriptRoot) {
  throw "Cannot resolve package root (PSScriptRoot is empty)."
}
$Root = $PSScriptRoot
$AppSrc = Join-Path $Root "jobber"

$ReleaseStamp = (Get-Date).ToUniversalTime().ToString("yyyyMMdd.HHmmss")
$ReleaseVersion = if ($env:RUN_ID) { "${ReleaseStamp}-$($env:RUN_ID)" } else { $ReleaseStamp }
$NewDir = Join-Path $ReleasesDir $ReleaseVersion
$Current = Join-Path $BaseDir "current"

Write-Host "Installing $AppName $ReleaseVersion -> $NewDir"

New-Item -ItemType Directory -Force -Path `
  $ReleasesDir, `
  (Join-Path $SharedDir "logs"), `
  (Join-Path $SharedDir "download"), `
  (Join-Path $SharedDir "recovery") | Out-Null

function Get-LinkTarget([Parameter(Mandatory)][string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $null }
  $item = Get-Item -LiteralPath $Path
  $target = $item.Target
  if (-not $target) { return $null }
  if ($target -is [array]) { return [string]$target[0] }
  return [string]$target
}

function Remove-JunctionOrLink {
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  $isReparse = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
  if ($isReparse -or $item.LinkType) {
    cmd.exe /c "rmdir `"$Path`""
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to remove link: $Path (exit $LASTEXITCODE)"
    }
    return
  }
  Remove-Item -LiteralPath $Path -Recurse -Force -Confirm:$false
}

function New-FileSymbolicLink {
  param(
    [Parameter(Mandatory)][string]$LinkPath,
    [Parameter(Mandatory)][string]$TargetPath
  )
  if (-not (Test-Path -LiteralPath $TargetPath)) {
    throw "Missing symlink target: $TargetPath"
  }
  if (Test-Path -LiteralPath $LinkPath) {
    Remove-Item -LiteralPath $LinkPath -Force -Confirm:$false
  }
  New-Item -ItemType SymbolicLink -Path $LinkPath -Target $TargetPath | Out-Null
}

$envFile = Join-Path $SharedDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $bundledDefault = Join-Path $Root "shared\.env.default"
  if (-not (Test-Path -LiteralPath $bundledDefault)) {
    throw "Missing $envFile (no bundled shared\.env.default)"
  }
  Copy-Item -LiteralPath $bundledDefault -Destination $envFile
  Write-Host "Created $envFile from bundled shared\.env.default"
}

$bundledNpmrc = Join-Path $Root "shared\.npmrc"
$npmrc = Join-Path $SharedDir ".npmrc"
if (-not (Test-Path -LiteralPath $npmrc)) {
  if (-not (Test-Path -LiteralPath $bundledNpmrc)) {
    throw "Missing $npmrc and no bundled shared\.npmrc in package."
  }
  Copy-Item -LiteralPath $bundledNpmrc -Destination $npmrc -Force
  Write-Host "Seeded $npmrc from package."
}

if (-not (Test-Path -LiteralPath $AppSrc)) {
  throw "Missing jobber\ in package root"
}

if (Test-Path -LiteralPath $NewDir) {
  Write-Warning "Release already exists, removing: $NewDir"
  Remove-Item -LiteralPath $NewDir -Recurse -Force -Confirm:$false
}
New-Item -ItemType Directory -Force -Path $NewDir | Out-Null

robocopy $AppSrc $NewDir /E /XD node_modules /XF .env .npmrc *.log /NFL /NDL /NJH /NJS /nc /ns /np | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "robocopy jobber -> release failed: $LASTEXITCODE"
}
if (-not (Test-Path -LiteralPath (Join-Path $NewDir "package.json"))) {
  throw "Missing package.json in release ($NewDir)"
}
if (-not (Test-Path -LiteralPath (Join-Path $NewDir "server.js"))) {
  throw "Missing server.js in release ($NewDir)"
}

New-FileSymbolicLink -LinkPath (Join-Path $NewDir ".npmrc") -TargetPath $npmrc
New-FileSymbolicLink -LinkPath (Join-Path $NewDir ".env") -TargetPath $envFile

$releaseLogs = Join-Path $NewDir "logs"
Remove-JunctionOrLink -Path $releaseLogs
New-Item -ItemType Junction -Path $releaseLogs -Target (Join-Path $SharedDir "logs") | Out-Null

function Get-NpmCmd {
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($npm) { return $npm.Source }
  $node = Get-Command node -ErrorAction SilentlyContinue
  if ($node) {
    $npmCmd = Join-Path (Split-Path $node.Source -Parent) "npm.cmd"
    if (Test-Path -LiteralPath $npmCmd) { return $npmCmd }
  }
  throw "npm.cmd not found. Install Node.js and ensure npm is on PATH."
}

Push-Location $NewDir
try {
  $npmCmd = Get-NpmCmd
  & $npmCmd ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    throw "npm ci failed with exit code $LASTEXITCODE"
  }
  if (-not (Test-Path -LiteralPath "node_modules\@tgitech\config\package.json")) {
    throw "@tgitech/config missing after npm ci - check .npmrc and package-lock.json."
  }
} finally {
  Pop-Location
}

Copy-Item -LiteralPath (Join-Path $Root "ecosystem.config.cjs") -Destination (Join-Path $SharedDir "ecosystem.config.cjs") -Force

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

function Test-PathIsUnder {
  param(
    [string]$Path,
    [Parameter(Mandatory)][string]$Root
  )
  if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
  try {
    $fullPath = [IO.Path]::GetFullPath($Path.Trim().Trim('"'))
    $fullRoot = [IO.Path]::GetFullPath($Root.Trim())
  } catch {
    return $false
  }
  if ([string]::Equals($fullPath, $fullRoot, [StringComparison]::OrdinalIgnoreCase)) {
    return $true
  }
  $prefix = $fullRoot.TrimEnd("\") + "\"
  return $fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

function Get-Pm2JlistProcesses {
  $pm2Cmd = Get-Pm2Cmd
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $lines = @(& $pm2Cmd jlist 2>&1 | ForEach-Object { $_.ToString() })
    if ($LASTEXITCODE -ne 0) { return $null }
    $raw = ($lines -join "`n").Trim()
    if (-not $raw) { return @() }
    $start = $raw.IndexOf("[")
    $end = $raw.LastIndexOf("]")
    if ($start -lt 0 -or $end -le $start) { return $null }
    try {
      $parsed = $raw.Substring($start, $end - $start + 1) | ConvertFrom-Json
    } catch {
      return $null
    }
    if ($null -eq $parsed) { return @() }
    return @($parsed)
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Remove-LegacyProgramDataJobberPm2 {
  $legacyRoot = "C:\ProgramData\jobber"
  $legacyName = "jobber-clips"
  Write-Host "Checking PM2 for leftover processes under $legacyRoot"
  $names = New-Object "System.Collections.Generic.HashSet[string]" ([StringComparer]::OrdinalIgnoreCase)

  $procs = Get-Pm2JlistProcesses
  if ($null -eq $procs) {
    Write-Warning "pm2 jlist failed; falling back to known legacy app name $legacyName"
    $null = $names.Add($legacyName)
  } else {
    foreach ($proc in $procs) {
      $name = [string]$proc.name
      if (-not $name) { continue }
      $envObj = $proc.pm2_env
      $cwd = ""
      $exec = ""
      if ($envObj) {
        $cwd = [string]$envObj.pm_cwd
        $exec = [string]$envObj.pm_exec_path
      }
      $fromLegacyDir = (Test-PathIsUnder -Path $cwd -Root $legacyRoot) -or (Test-PathIsUnder -Path $exec -Root $legacyRoot)
      $legacyByName = [string]::Equals($name, $legacyName, [StringComparison]::OrdinalIgnoreCase)
      if ($fromLegacyDir -or $legacyByName) {
        $null = $names.Add($name)
      }
    }
  }

  if ($names.Count -eq 0) {
    Write-Host "No leftover PM2 processes under $legacyRoot"
    return
  }

  foreach ($name in $names) {
    Write-Host "Stopping leftover PM2 app '$name' (legacy $legacyRoot)"
    $null = Invoke-Pm2 @("stop", $name)
    Write-Host "Removing leftover PM2 app '$name'"
    $exitCode = Invoke-Pm2 @("delete", $name)
    if ($exitCode -ne 0) {
      Write-Warning "pm2 delete $name exited $exitCode (continuing)"
    }
  }
}

if ($env:Path -notlike "*$Pm2BinDir*") {
  $env:Path = "$Pm2BinDir;$env:Path"
}
$env:PM2_HOME = $Pm2Home

Remove-LegacyProgramDataJobberPm2

$pm2Describe = Invoke-Pm2 @("describe", $AppName)
if ($pm2Describe -eq 0) {
  $null = Invoke-Pm2 @("delete", $AppName)
}

Remove-JunctionOrLink -Path $Current
New-Item -ItemType Junction -Path $Current -Target $NewDir | Out-Null

# current\.env is the same file as NewDir\.env after the junction switch.
if (-not (Test-Path -LiteralPath (Join-Path $Current ".env"))) {
  New-FileSymbolicLink -LinkPath (Join-Path $Current ".env") -TargetPath $envFile
}

$ecosystem = Join-Path $SharedDir "ecosystem.config.cjs"
$exitCode = Invoke-Pm2 @("start", $ecosystem, "--only", $AppName)
if ($exitCode -ne 0) {
  throw "pm2 start failed with exit code $exitCode"
}
$exitCode = Invoke-Pm2 @("save")
if ($exitCode -ne 0) {
  throw "pm2 save failed with exit code $exitCode"
}

if ($KeepReleases -gt 0 -and (Test-Path -LiteralPath $ReleasesDir)) {
  Write-Host "Cleanup: keeping last $KeepReleases releases"
  $currentTarget = Get-LinkTarget -Path $Current
  Get-ChildItem -LiteralPath $ReleasesDir -Directory |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $KeepReleases |
    ForEach-Object {
      $full = $_.FullName.TrimEnd("\")
      $currentNorm = if ($currentTarget) { $currentTarget.TrimEnd("\") } else { "" }
      if ($currentNorm -and ($full -eq $currentNorm)) {
        Write-Warning "Skipping current release: $full"
        return
      }
      Write-Host "Removing old release $full"
      Remove-Item -LiteralPath $_.FullName -Recurse -Force -Confirm:$false
    }
}

Write-Host "[OK] $AppName $ReleaseVersion deployed at $Current"
Write-Host "[OK] .env symlink: $(Join-Path $Current '.env') -> $envFile"
