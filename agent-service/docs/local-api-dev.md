# agent-service: local API (dev)

The `agent-service` exposes a loopback-only HTTP API for applications.

## Required environment

- `AGENT_LOCAL_TOKEN`: shared local bearer token (required)

Optional:

- `AGENT_LOCAL_BIND` (default `127.0.0.1`)
- `AGENT_LOCAL_PORT` (default `42873`)
- `LEASE_SECONDS_DEFAULT` (default `120`)
- `NEXT_HEARTBEAT_SECONDS_DEFAULT` (default `30`)
- `INVENTORY_CLEANUP_MS` (default `10000`)
- `CONTROL_PLANE_BASE_URL` (example `http://127.0.0.1:8090`)
- `CONTROL_PLANE_TIMEOUT_MS` (default `3000`)
- `CONTROL_PLANE_PUSH_MS` (default `5000`)
- `AGENT_ID` (default host name)

## Endpoints

- `POST http://127.0.0.1:42873/v1/app/register`
- `POST http://127.0.0.1:42873/v1/app/heartbeat`
- `POST http://127.0.0.1:42873/v1/app/unregister`
- `GET  http://127.0.0.1:42873/v1/debug/inventory` (dev only; guarded by the same token)
- `GET  http://127.0.0.1:42873/v1/debug/control-plane` (dev only; guarded by the same token)

Auth:

- header `Authorization: Bearer <AGENT_LOCAL_TOKEN>`

## Logs

The server prints one line on startup.

With `CONTROL_PLANE_BASE_URL` configured, `agent-service` will:

- enroll to control-plane
- push service inventory snapshots periodically

Job execution/log collection are not implemented in this MVP scaffold.

