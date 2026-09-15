# agent-service Architecture

Local notes for this service. Current system: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

There is one agent process per host.

## Runtime (production CI)

- Node.js `src/server.js`
- Loopback HTTP: `AGENT_LOCAL_BIND` / `AGENT_LOCAL_PORT` (default `127.0.0.1:42873`)
- Process manager: **PM2** (`infra-agent-service`) under `/opt/infra-agent` or `C:\infra-agent`
- Optional non-CI installers: Linux systemd, Windows NSSM wrapping Node — not what GitHub Actions runs

Dev env and endpoints: [`local-api-dev.md`](local-api-dev.md). Heartbeat JSON: [`heartbeat-payload.md`](heartbeat-payload.md). Injecto FPS sidecar: [`injecto-live-metrics.md`](injecto-live-metrics.md).

## This process owns

- Local app API: `POST /v1/app/register|heartbeat|unregister` (no bearer check in code)
- Inventory merge: app register, PM2 discovery (default on), optional process-scan rules. A placeholder app version (`0.0.0` / `unknown`) does not replace a real version already discovered (e.g. PM2 `package.json`).
- Outbound enroll/heartbeat/job poll/log upload
- Job runners: `package_command`, `injecto_recipe`, `pm2_service_action`, `service_config_update` (one in-flight)
- Loopback `/v1/ui/*` for `agent-ui`
- Loopback `GET /v1/debug/log-upload` (clear skip cache + one tick; package `log-upload`)
- Windows inventory probes without WMIC/PowerShell on the 5s heartbeat (`tasklist` / `fs.statfs` / `reg.exe` / `nvidia-smi` / PE version). Child processes are tree-killed on timeout. `[win32]` logs land in the PM2 agent out file.

## Not implemented here

- Local key-pair identity (`agent_id` is env / EC2 instance-id / hostname)
- OS interactive-session detection (`quser` / WTS)
- Control-plane templates or desired-tag pull
- Persisted local inventory DB (in-memory only)
