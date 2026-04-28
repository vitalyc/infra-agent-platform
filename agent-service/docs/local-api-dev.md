# agent-service: local API (dev)

The `agent-service` exposes a loopback-only HTTP API for applications.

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
- `AGENT_ID` (default host name)

### Log upload to S3 (optional)

When `LOG_UPLOAD_S3_BUCKET` is set, the agent periodically uploads files matched by each service `log_targets` (`file_glob`) to S3. IAM/credentials use the default AWS SDK provider chain (`AWS_ACCESS_KEY_ID` / instance role / etc.).

- `LOG_UPLOAD_S3_BUCKET` — if empty, uploads are disabled
- `LOG_UPLOAD_S3_REGION` or `AWS_REGION` (default `us-east-1`)
- `LOG_UPLOAD_S3_PREFIX` (default `infra-agent-logs`) — must match `CONTROL_PLANE_LOGS_S3_PREFIX` on the control-plane
- `LOG_UPLOAD_INTERVAL_MS` (default `60000`)
- `LOG_UPLOAD_MAX_BYTES` (default `15728640`) — per file, only the last N bytes are read and uploaded (large logs stay bounded)
- `LOG_UPLOAD_VERBOSE` (`1` or `true`) — extra `console.log` per glob/upload/skip

Startup logs: `[log-upload] configured: ...` and either `started` or `disabled`. If you set `CONTROL_PLANE_LOGS_S3_BUCKET` but not `LOG_UPLOAD_S3_BUCKET`, a warning explains the mistake.

Object key layout is shared with the control-plane via `lib/logs-s3.js`.

## Endpoints

- `POST http://127.0.0.1:42873/v1/app/register`
- `POST http://127.0.0.1:42873/v1/app/heartbeat`
- `POST http://127.0.0.1:42873/v1/app/unregister`
- `GET  http://127.0.0.1:42873/v1/debug/inventory` (dev only)
- `GET  http://127.0.0.1:42873/v1/debug/control-plane` (dev only)
- `GET  http://127.0.0.1:42873/v1/debug/log-upload` (last S3 upload tick summary)
- `GET  http://127.0.0.1:42873/health` (includes `config.safe` and `config.trace`)

## Logs

The server prints one line on startup.

With `CONTROL_PLANE_BASE_URL` configured, `agent-service` will:

- enroll to control-plane
- push service inventory snapshots periodically

Log upload to S3 is implemented when `LOG_UPLOAD_S3_BUCKET` is configured. Job execution remains out of scope for this MVP.

