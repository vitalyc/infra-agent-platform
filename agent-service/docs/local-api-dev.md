# agent-service: local API (dev)

Loopback HTTP API for applications. System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Heartbeat fields: [`heartbeat-payload.md`](heartbeat-payload.md).

`AGENT_LOCAL_TOKEN` in `.env.example` is **not read** by `src/config.js`; `/v1/app/*` has no bearer check.

## Required environment

- None for local app registration endpoints when bound to loopback (`127.0.0.1` by default).

`agent-service` now loads env from `.env` automatically (or `ENV_FILE` if provided). A ready-to-edit `.env` is included in `agent-service/.env`.

Optional:

- `AGENT_LOCAL_BIND` (default `127.0.0.1`)
- `AGENT_LOCAL_PORT` (default `42873`)
- `LEASE_SECONDS_DEFAULT` (default `120`)
- `NEXT_HEARTBEAT_SECONDS_DEFAULT` (default `30`)
- `INVENTORY_CLEANUP_MS` (default `10000`)
- `CONTROL_PLANE_BASE_URL` (example `http://127.0.0.1:8090`)
- `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` (must match `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` on control-plane for enroll)
- `CONTROL_PLANE_TIMEOUT_MS` (default `3000`)
- `CONTROL_PLANE_PUSH_MS` (default `5000`)
- `WINDOWS_PROBE_MIN_INTERVAL_MS` (default `300000`) — Windows-only. Injecto facts and disk volumes are cached this long.
- `WINDOWS_PROBE_DEBUG` (`1`/`true`) — log every Windows child spawn (`tasklist`, `fsutil`, `reg`, `nvidia-smi`). PowerShell spawns, timeouts, and `powershell.exe` counts are **always** logged as `[win32]` in the agent PM2 out log.
- `AGENT_ID` (default host name)
- `PROCESS_DISCOVERY_ENABLED` (`true/false`, default `false`)
- `PROCESS_DISCOVERY_CONFIG` (path to JSON rules file)
- `PROCESS_DISCOVERY_POLL_MS` (default `5000`)
- `PROCESS_DISCOVERY_DEBUG` (default `off`) — debug level for discovery logs:
  - `off` — no discovery debug logs
  - `basic` / `true` — per-rule candidates/matches/rejects + reject reasons
  - `verbose` — includes full process list on each tick (`pid/name/exe`)

### Log upload to S3 (optional)

When `LOG_UPLOAD_S3_BUCKET` is set, the agent periodically uploads files matched by each service `log_targets` (`file_glob`) to S3. IAM/credentials use the default AWS SDK provider chain (`AWS_ACCESS_KEY_ID` / instance role / etc.).

- `LOG_UPLOAD_S3_BUCKET` — if empty, uploads are disabled
- `LOG_UPLOAD_MODE` (`s3` or `control_plane`, default `s3`)
- `LOG_UPLOAD_S3_REGION` or `AWS_REGION` (default `us-east-1`)
- `LOG_UPLOAD_S3_PREFIX` (default `infra-agent-logs`) — must match `CONTROL_PLANE_LOGS_S3_PREFIX` on the control-plane
- `LOG_UPLOAD_INTERVAL_MS` (default `60000`)
- `LOG_UPLOAD_MAX_BYTES` (default `15728640`) — per file, only the last N bytes are read and uploaded (large logs stay bounded)
- `LOG_UPLOAD_VERBOSE` (`1` or `true`) — extra `console.log` per glob/upload/skip

Startup logs: `[log-upload] configured: ...` and either `started` or `disabled`. If you set `CONTROL_PLANE_LOGS_S3_BUCKET` but not `LOG_UPLOAD_S3_BUCKET`, a warning explains the mistake.

On SIGTERM/SIGINT the agent clears the upload interval, waits for an in-flight tick if any, then runs one extra tick. The wait is capped at 20 seconds (`[log-upload] shutdown flush ok|timeout`) so a hung PutObject cannot block instance terminate forever.

Object key layout is shared with the control-plane via `lib/logs-s3.js`. Nested glob matches keep directories (job UUID folders). Flat files still upload as a single basename.

### On-prem mode (no direct AWS access on agent host)

Set `LOG_UPLOAD_MODE=control_plane` to send log payloads to `control-plane` over agent API (`/api/v1/agents/:agent_id/logs/upload`).  
In this mode:

- agent host does not need AWS credentials
- control-plane must have `CONTROL_PLANE_LOGS_S3_BUCKET` configured and IAM write permissions
- `CONTROL_PLANE_BASE_URL` and `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` are required
- keep `LOG_UPLOAD_MAX_BYTES` reasonably small (base64 payload is larger than raw bytes)

Tip for troubleshooting `http 500` in `control_plane` mode: control-plane now returns `error: "s3_put_failed"` with message details.

## Endpoints

- `POST http://127.0.0.1:42873/v1/app/register`
- `POST http://127.0.0.1:42873/v1/app/heartbeat`
- `POST http://127.0.0.1:42873/v1/app/unregister`
- `GET  http://127.0.0.1:42873/v1/debug/inventory` (dev only)
- `GET  http://127.0.0.1:42873/v1/debug/control-plane` (dev only)
- `GET  http://127.0.0.1:42873/v1/debug/heartbeat-payload` (dev only — full control-plane heartbeat JSON; see [`heartbeat-payload.md`](heartbeat-payload.md))
- `GET  http://127.0.0.1:42873/v1/debug/log-upload` (clear skip cache, run one tick, return status)
- `GET  http://127.0.0.1:42873/health` (includes `config.safe` and `config.trace`)

## Logs

The server prints one line on startup.

With `CONTROL_PLANE_BASE_URL` configured, `agent-service` will:

- enroll to control-plane
- push service inventory snapshots periodically

Log upload to S3 is implemented when `LOG_UPLOAD_S3_BUCKET` is configured. Jobs are in scope: see [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

## Process discovery rules (optional)

When `PROCESS_DISCOVERY_ENABLED=true` and `PROCESS_DISCOVERY_CONFIG` points to a JSON file, `agent-service` scans host processes and auto-registers matching instances into inventory.

- Recommended starter config: `agent-service/config/process-discovery.test-app.json`
- Each discovered instance includes:
  - `group.rule_id` (rule correlation)
  - `counters.instance_count_for_rule` (how many processes matched that rule now)
  - `counters.instance_ordinal_for_rule` (ordinal of this instance in the matched set)
  - `health.status` set to `warn` when rule count is outside `[min_instances,max_instances]`

