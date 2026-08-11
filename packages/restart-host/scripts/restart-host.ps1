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

# Use the call operator (&), not Start-Process -ArgumentList:
# Start-Process splits "/c" comment text on spaces, so shutdown.exe sees extra tokens, prints
# Usage, and exits 1. & keeps the comment as one argv element.
$shutdown = Join-Path $env:SystemRoot "System32\shutdown.exe"
if (-not (Test-Path -LiteralPath $shutdown)) {
  throw "shutdown.exe not found at $shutdown"
}

$comment = "Operator requested restart via infra-agent. Reboot in ${DelaySec}s."
# Native stderr (e.g. from a failed schedule) must not abort before we read $LASTEXITCODE.
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
  & $shutdown /r /t $DelaySec /f /c $comment
  $exitCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $prevEap
}
if ($null -eq $exitCode) { $exitCode = 0 }
if ($exitCode -ne 0) {
  throw "shutdown.exe exited with code $exitCode"
}

Write-Host "[restart-host] Reboot scheduled. Exiting successfully."
exit 0
