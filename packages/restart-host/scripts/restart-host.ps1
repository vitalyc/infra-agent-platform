# Schedule a host reboot after a short delay so the agent can report job success first.
$ErrorActionPreference = "Stop"

$DelaySec = 60
if ($env:RESTART_HOST_DELAY_SECONDS) {
  $parsed = 0
  if ([int]::TryParse($env:RESTART_HOST_DELAY_SECONDS, [ref]$parsed) -and $parsed -ge 5 -and $parsed -le 600) {
    $DelaySec = $parsed
  }
}

Write-Host "[restart-host] Scheduling Windows reboot in ${DelaySec}s (infra-agent package command)"
Write-Host "[restart-host] Job will exit 0 after schedule so control-plane can record succeeded before shutdown."

# Call shutdown.exe directly. Do NOT wrap via cmd + Start-Process -ArgumentList @("/c", $cmdLine):
# PowerShell re-quotes the whole $cmdLine and cmd fails with "The system cannot find the path specified."
$shutdown = Join-Path $env:SystemRoot "System32\shutdown.exe"
if (-not (Test-Path -LiteralPath $shutdown)) {
  throw "shutdown.exe not found at $shutdown"
}

$comment = "Operator requested restart via infra-agent. Reboot in ${DelaySec}s."
$p = Start-Process -FilePath $shutdown -ArgumentList @(
  "/r",
  "/t", "$DelaySec",
  "/f",
  "/c", $comment
) -Wait -PassThru -NoNewWindow
$exitCode = $p.ExitCode
if ($null -eq $exitCode) { $exitCode = 0 }
if ($exitCode -ne 0) {
  throw "shutdown.exe exited with code $exitCode"
}

Write-Host "[restart-host] Reboot scheduled. Exiting successfully."
exit 0
