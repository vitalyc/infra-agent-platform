# restart-host command package

Cross-platform host reboot for Windows and Linux (EC2 and standalone). Schedules reboot after a short delay so the agent can report job success before the OS goes down.

## Package commands

| command_ref | Entry | Platform |
|-------------|-------|----------|
| `restart-host/windows` | `restart-host.ps1` | Windows (`commands_platform: win`) |
| `restart-host/linux` | `restart-host.sh` | Linux / AL2023 |

Both are `disruptive`. On Windows, portal queues with `require_user_approval: true` (agent-ui Approve / Defer / Reject). Reject cancels before reboot is scheduled.

## Build

```powershell
cd C:\work\infra-agent-platform\packages\restart-host
.\build.ps1
```

Output: `commands/restart-host.zip`. Upload via `packages\upload_all.bat` or `aws s3 cp`.

## How to run

1. **Host panel** — **Restart Host** button (single host).
2. **Deploy Package** — select `restart-host/*` (supports multi-host when all targets share the same OS platform).

## Delay

Default **60 seconds** after the script schedules reboot. Override with env `RESTART_HOST_DELAY_SECONDS` (5–600) on the agent/job if needed.
