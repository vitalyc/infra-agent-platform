# control-plane-url command package

Sets `CONTROL_PLANE_BASE_URL` on a host that already runs **agent-service**, then restarts PM2 `infra-agent-service`.

| Target | URL |
|--------|-----|
| prod | `https://infra.virtualott.com` |
| lab | `http://vtest.tgirb.com` |

Does not change lab bootstrap token. Prod switch also sets `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` to match `virtualott-infra-plane`.

## Package commands

| command_ref | Entry | Platform |
|-------------|-------|----------|
| `control-plane-url/prod-windows` | `switch-url-prod.ps1` | Windows |
| `control-plane-url/prod-linux` | `switch-url-prod.sh` | Linux / AL2023 |
| `control-plane-url/lab-windows` | `switch-url-lab.ps1` | Windows |
| `control-plane-url/lab-linux` | `switch-url-lab.sh` | Linux / AL2023 |

All are `disruptive`. Windows jobs wait for agent-ui Approve / Defer / Reject.

Env file:

| OS | Path |
|----|------|
| Linux | `/opt/infra-agent/shared/.env` |
| Windows | `C:\infra-agent\shared\.env` |

When the job is a package command (`RUN_ID` set), PM2 **delete + start** is **detached** (~8s) so the current plane can record job success before the agent reconnects to the other origin. `pm2 stop` / `start` / `restart` are not used: they keep the previous `process.env`, and dotenv will not override `CONTROL_PLANE_BASE_URL`. Linux jobs ignore inherited `ECOSYSTEM`/`ENV_FILE` from GHA deploy (`/tmp/ecosystem.config.cjs` is gone after install) and always use `/opt/infra-agent/shared/ecosystem.config.cjs` unless `INFRA_AGENT_ECOSYSTEM` / `INFRA_AGENT_ENV_FILE` point at a real file. Before `pm2 start`, the script unsets `CONTROL_PLANE_BASE_URL` and `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` so PM2 does not copy the old plane URL from the package-job shell into the new process (dotenv will not override existing env).

Linux wrappers invoke `switch-url.sh` via `/bin/bash` (zips built on Windows do not keep the execute bit).

## Build

```powershell
cd C:\work\infra-agent-platform\packages\control-plane-url
.\build.ps1
```

Output: `commands/control-plane-url.zip`. Upload with `packages\upload_all.bat` (or `aws s3 cp` to the commands prefix). Then queue **Deploy Package** from lab portal: `control-plane-url/prod-windows` or `control-plane-url/prod-linux`.

## After prod switch

Host disappears from lab (`vtest.tgirb.com`) after heartbeat timeout and shows on [https://infra.virtualott.com](https://infra.virtualott.com). Use `control-plane-url/lab-*` to move it back.
