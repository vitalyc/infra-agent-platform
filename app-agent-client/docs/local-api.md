# app-agent-client Local API Contract

## Transport

- URL: `http://127.0.0.1:{PORT}`
- `Content-Type`: `application/json`
- Only loopback traffic.

## Authorization

- Header: `Authorization: Bearer {LOCAL_AGENT_TOKEN}`
- Token is a shared secret between applications and `agent-service` on the same host.
- Do not log the token value.

## Timeouts and Retries

- Request timeout: default `1500ms` (configurable).
- Retries:
  - on connection errors / timeouts: exponential backoff with jitter
  - max backoff cap: `30s`
  - no retries for `400`/`401` errors (config/token error)

## Lease Model

The local `agent-service` returns a `lease_seconds` on register/heartbeat.

- The application should send heartbeats more frequently than lease expiration.
- If `agent-service` responds with `409 unknown_instance`, the application must re-register.

## Endpoints

### 1) Register

- `POST /v1/app/register`

#### Request

```json
{
  "service_type": "RenderBox",
  "instance_key": "C:\\RBJobber",
  "display_name": "RenderBox (prod)",
  "pid": 12345,
  "version": "2.3.17",
  "started_at": "2026-04-09T10:12:30.000Z",
  "install_root": "C:\\RBJobber",
  "config_roots": ["C:\\RBJobber\\config"],
  "config_files": ["C:\\RBJobber\\config\\appsettings.json"],
  "log_targets": [
    { "kind": "file_glob", "value": "C:\\RBJobber\\logs\\*.log" }
  ],
  "health": { "status": "ok", "details": "ready" },
  "counters": { "jobs_in_queue": 12, "errors_1m": 0 },
  "meta": { "port": 5001 }
}
```

#### Response `200`

```json
{
  "instance_id": "RenderBox:9f2c...a1",
  "lease_seconds": 120,
  "next_heartbeat_in_seconds": 30,
  "server_time": "2026-04-09T10:12:31.000Z"
}
```

#### Idempotency

`(service_type, instance_key)` identifies a service instance.

- Repeated register calls with the same pair update metadata and extend lease.

### 2) Heartbeat

- `POST /v1/app/heartbeat`

#### Request

```json
{
  "service_type": "RenderBox",
  "instance_key": "C:\\RBJobber",
  "pid": 12345,
  "version": "2.3.17",
  "status": "ok",
  "counters": { "jobs_in_queue": 12, "errors_1m": 0 }
}
```

#### Response `200`

```json
{
  "instance_id": "RenderBox:9f2c...a1",
  "lease_seconds": 120,
  "next_heartbeat_in_seconds": 30
}
```

#### Response `409 unknown_instance`

If `agent-service` does not recognize the `(service_type, instance_key)` lease state, it should return:

```json
{
  "error": "unknown_instance",
  "message": "No active lease for this service instance"
}
```

The client must re-register immediately, then retry heartbeat.

### 3) Unregister (best-effort)

- `POST /v1/app/unregister`

#### Request

```json
{
  "service_type": "RenderBox",
  "instance_key": "C:\\RBJobber",
  "pid": 12345,
  "reason": "process_exit"
}
```

#### Response `200`

```json
{ "ok": true }
```

## Error Codes

- `401 unauthorized`: invalid local bearer token
- `400 invalid_request`: missing required fields
- `409 unknown_instance`: heartbeat received before register or after lease lost
- `429 rate_limited`: too many requests from the same host

## Required Fields Summary

Register:

- `service_type`
- `instance_key`
- `version`
- `pid`

Heartbeat:

- `service_type`
- `instance_key`
- `pid`
- `version`

