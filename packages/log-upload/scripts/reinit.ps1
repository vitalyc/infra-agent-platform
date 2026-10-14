# Force one log-upload tick on the local agent.
curl.exe -sS --max-time 600 http://127.0.0.1:42873/v1/debug/log-upload
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
exit 0
