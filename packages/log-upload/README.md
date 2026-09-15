# log-upload command package

```bash
curl http://127.0.0.1:42873/v1/debug/log-upload
```

That GET clears the skip cache and runs one upload tick, then prints status JSON.

## Package commands

| command_ref | Entry | Platform |
|-------------|-------|----------|
| `log-upload/reinit-windows` | `reinit.ps1` | Windows |
| `log-upload/reinit-linux` | `reinit.sh` | Linux / AL2023 |

Not disruptive. Needs an agent that runs a tick on this GET (older agents only return status).

## Build

```powershell
cd C:\work\infra-agent-platform\packages\log-upload
.\build.ps1
```
