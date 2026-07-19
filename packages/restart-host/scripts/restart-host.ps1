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

$argList = @("/r", "/t", "$DelaySec", "/f", "/c", "infra-agent: restart-host")
$p = Start-Process -FilePath "shutdown.exe" -ArgumentList $argList -Wait -PassThru -NoNewWindow
if ($null -eq $p) {
  throw "Failed to start shutdown.exe"
}
if ($p.ExitCode -ne 0) {
  throw "shutdown.exe exited with code $($p.ExitCode)"
}

Write-Host "[restart-host] Reboot scheduled. Exiting successfully."
exit 0
