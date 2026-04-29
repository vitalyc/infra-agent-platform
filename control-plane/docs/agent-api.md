# control-plane Agent API (MVP)

This document defines the minimum outbound APIs that `agent-service` uses to communicate with the control plane.

Transport:

- agent -> control plane via outbound `HTTPS`
- JSON request/response
- agent authenticates with a control-plane token derived from the `agent_id` enrollment

Base URL (example):

- `https://ops.yourdomain.com/api/v1`

Common Headers:

- `Authorization: Bearer {TOKEN}`
- `Content-Type: application/json`

Token usage:

- enroll uses bootstrap token: `TOKEN = CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN`
- heartbeat uses agent control token: `TOKEN = control_token` returned by enroll/heartbeat

## 1) Enrollment

### `POST /v1/agents/enroll`

Used by a host agent on first start or after losing local state.

Request:

```json
{
  "agent_id": "A1B2...",
  "host_facts": {
    "hostname": "host1",
    "os": "windows",
    "aws": { "instance_id": "i-abc", "region": "eu-west-1" }
  },
  "public_key_fingerprint": "sha256:..."
}
```

Response `200`:

```json
{
  "agent_id": "A1B2...",
  "control_token": "eyJhbGciOi...",
  "control_token_expires_at": "2026-04-24T10:12:31.000Z",
  "lease_seconds": 300,
  "server_time": "2026-04-09T10:12:31.000Z"
}
```

Error `500` (S3 write failed):

```json
{
  "error": "s3_put_failed",
  "message": "detailed provider/S3 error",
  "key": "infra-agent-logs/...",
  "bucket": "my-infra-logs-test"
}
```

## 2) Agent Heartbeat / Inventory Push

### `POST /v1/agents/{agent_id}/heartbeat`

Request:

```json
{
  "agent_id": "A1B2...",
  "host_status": {
    "uptime_seconds": 12345,
    "health": { "status": "ok" }
  },
  "service_instances": [
    {
      "service_type": "RenderBox",
      "instance_key": "C:\\RBJobber",
      "version": "2.3.17",
      "install_root": "C:\\RBJobber",
      "config_roots": ["C:\\RBJobber\\config"],
      "config_files": ["C:\\RBJobber\\config\\appsettings.json"],
      "log_targets": [
        { "kind": "file_glob", "value": "C:\\RBJobber\\logs\\*.log" },
        { "kind": "stdout", "value": "stdout" }
      ],
      "last_started_at": "2026-04-09T10:12:30.000Z",
      "pid": 12345
    }
  ]
}
```

Response `200`:

```json
{
  "lease_seconds": 300,
  "next_heartbeat_in_seconds": 60,
  "control_token": "optional-rotated-token",
  "control_token_expires_at": "optional-iso-time"
}
```

Notes:

- `service_instances` is a snapshot from the agent.
- agent can omit fields in subsequent heartbeats; server uses last known values.
- if `control_token` is returned by heartbeat, the agent must replace its current token before the next call.

## 3) Service Log Upload via Control Plane (on-prem mode)

### `POST /v1/agents/{agent_id}/logs/upload`

Use this endpoint when the agent host does not have direct AWS credentials (on-prem).  
Agent sends log bytes to control-plane; control-plane uploads to S3 using its own IAM.

Request:

```json
{
  "agent_id": "Host1",
  "service_type": "test-app-node",
  "instance_key": "C:\\path\\to\\node.exe",
  "file_basename": "application.log",
  "source_path": "C:\\path\\to\\logs\\application.log",
  "content_base64": "BASE64_BYTES",
  "content_type": "text/plain; charset=utf-8",
  "upload_truncated": false,
  "original_size": 213035,
  "mtime_ms": 1745412345000
}
```

Response `200`:

```json
{
  "ok": true,
  "key": "infra-agent-logs/Host1/test-app-node/abcd1234ef567890/application.log",
  "bucket": "my-infra-logs-test",
  "uploaded_bytes": 213035,
  "control_token": "optional-rotated-token",
  "control_token_expires_at": "optional-iso-time"
}
```

## 3) Pull Assignments (Jobs + Template Assignments)

### `GET /v1/agents/{agent_id}/assignments?since={cursor}`

Used by agent in polling loop.

Response `200`:

```json
{
  "cursor": "abc123",
  "pending_jobs": [
    {
      "job_id": "job-1",
      "type": "install_package",
      "scope": {
        "service_type": "RenderBox",
        "instance_key": "C:\\RBJobber"
      },
      "created_at": "2026-04-09T10:13:00.000Z",
      "run_as": { "type": "default" },
      "command": {
        "kind": "powershell",
        "program": "powershell.exe",
        "args": ["-File", "install.ps1"]
      },
      "artifacts": [
        { "url": "https://bucket/agent/install.ps1", "sha256": "..." }
      ],
      "timeout_seconds": 1800,
      "disruptive": true
    }
  ],
  "desired_tags_revision": 10
}
```

If there are no jobs, `pending_jobs` is an empty array.

## 4) Job Logs Upload

### `POST /v1/jobs/{job_id}/logs`

Request:

```json
{
  "job_id": "job-1",
  "stream": "stdout",
  "offset": 1024,
  "chunk": "base64:....",
  "ts": "2026-04-09T10:13:30.000Z"
}
```

Response `200`:

```json
{ "ok": true }
```

## 5) Job Result Upload

### `POST /v1/jobs/{job_id}/result`

Request:

```json
{
  "job_id": "job-1",
  "state": "succeeded",
  "exit_code": 0,
  "duration_seconds": 120,
  "cancelled": false,
  "reason": null,
  "artifacts": [
    { "name": "install-report.json", "sha256": "..." }
  ]
}
```

Response `200`:

```json
{ "ok": true }
```

## 6) Desired Tags Pull (optional for MVP)

If you implement tags sync as part of assignments, you can skip a separate endpoint.

Else:

- `GET /v1/agents/{agent_id}/tags?since={revision}`

