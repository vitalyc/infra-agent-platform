# control-plane Agent API (MVP)

This document defines the minimum outbound APIs that `agent-service` uses to communicate with the control plane, plus **operator-only** endpoints needed for the install / package-command layer (catalog and job creation).

Transport:

- agent -> control plane via outbound `HTTPS`
- JSON request/response
- agent authenticates with a control-plane token derived from the `agent_id` enrollment

## URL layout

Set `CONTROL_PLANE_BASE_URL` to the server **origin** without a trailing path (for example `https://ops.example.com`).  
All routes in this document use the prefix **`/api/v1`**, for example:

- `POST {CONTROL_PLANE_BASE_URL}/api/v1/agents/enroll`

In tables below, `{BASE}` means `CONTROL_PLANE_BASE_URL`.

Common headers (agent calls):

- `Authorization: Bearer {TOKEN}`
- `Content-Type: application/json`

Token usage:

- enroll uses bootstrap token: `TOKEN = CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN`
- heartbeat and other agent calls use agent control token: `TOKEN = control_token` returned by enroll/heartbeat

## 1) Enrollment

### `POST {BASE}/api/v1/agents/enroll`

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

### `POST {BASE}/api/v1/agents/{agent_id}/heartbeat`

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

### `POST {BASE}/api/v1/agents/{agent_id}/logs/upload`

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

## 4) Pull Assignments (Jobs + Template Assignments)

### `GET {BASE}/api/v1/agents/{agent_id}/assignments?since={cursor}`

Used by the agent in a polling loop. Returns zero or more jobs the host should execute (subject to lease and idempotency rules defined by the server).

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

### `package_command` job (install operations layer)

When `type` is `package_command`, the agent must **materialize the full package** (download / verify / extract) before spawning the process. The working directory for the child process is the **package root** after extraction. See [install-operations design](../../docs/install-operations-design.md).

Example `pending_jobs` entry:

```json
{
  "job_id": "job-pkg-42",
  "type": "package_command",
  "created_at": "2026-05-14T12:00:00.000Z",
  "command_ref": "cudasnik/update_1.3.6.8",
  "package": {
    "package_key": "cudasnik",
    "package_version": "1.3.6.8",
    "artifact": {
      "kind": "zip",
      "url": "https://signed-or-presigned-url/.../cudasnik-1.3.6.8.zip",
      "sha256": "hex-lowercase",
      "size_bytes": 10485760
    }
  },
  "entry": {
    "relative_path": "update_1.3.6.8.exe",
    "argv_extra": [],
    "kind": "exe"
  },
  "policy": {
    "require_user_approval": true,
    "materialize_before_user_approval": false,
    "user_approval_timeout_seconds": 600,
    "user_approval_auto_accept_on_timeout": true,
    "user_approval_prompt": {
      "title": "Install CUDA update",
      "description": "Optional longer text shown in agent-ui."
    }
  },
  "timeout_seconds": 7200,
  "disruptive": true
}
```

Field notes:

- **`command_ref`**: stable string shown to operators and in UI prompts, e.g. `simple/restart` (forward slash in API; UI may show backslash on Windows).
- **`package.artifact`**: `kind` is `zip` in the first implementation; folder / multi-file artifacts may add `kind: "bundle"` later with a manifest URL list.
- **`entry.relative_path`**: must resolve under the package root after extraction; only `.exe`, `.bat`, `.cmd` are allowed for `kind` `exe` / `bat_cmd`.
- **`policy.materialize_before_user_approval`**: default **`false`** for disruptive installs so bytes are not fetched until the user approves in `agent-ui`.
- **`policy.require_user_approval`**: when `true` on Windows, the agent moves the job to `awaiting_user`, exposes a pending action on the local UI API, and waits for approve/cancel before `downloading`.

Ack / lease (recommended for implementation):

- Optional `POST {BASE}/api/v1/jobs/{job_id}/ack` with body `{ "agent_id": "...", "lease_until": "..." }` so the server knows which host claimed the job; if omitted, idempotent retries rely on `job_id` deduplication on the agent side.

## 5) Job state transitions (agent)

Agents report **non-terminal** states while work is in progress so the control plane UI can show `awaiting_user`, `downloading`, and `running` without inferring them from log traffic alone.

### `POST {BASE}/api/v1/jobs/{job_id}/state`

Request:

```json
{
  "job_id": "job-pkg-42",
  "agent_id": "Host1",
  "state": "awaiting_user",
  "ts": "2026-05-14T12:00:05.000Z",
  "detail": {
    "reason": "pending_user_action",
    "action_id": "ui-act-7"
  }
}
```

Allowed `state` values (non-terminal subset used during execution):

- `queued` (optional; usually set server-side)
- `awaiting_user`
- `downloading`
- `running`

Response `200`:

```json
{ "ok": true }
```

Terminal outcomes must use **Job result upload** (section 7), not this endpoint, so a single place owns `exit_code`, `duration_seconds`, and final `state`.

## 6) Job logs upload (stdout / stderr chunks)

### `POST {BASE}/api/v1/jobs/{job_id}/logs`

Used to stream child **stdout** and **stderr** during package-command (and other) jobs.

Request (base64 chunk; binary-safe):

```json
{
  "job_id": "job-1",
  "agent_id": "Host1",
  "stream": "stdout",
  "seq": 17,
  "encoding": "base64",
  "chunk": "VGhlIGZpcnN0IGxpbmUK",
  "byte_offset": 1024,
  "ts": "2026-04-09T10:13:30.000Z"
}
```

Request (UTF-8 text; acceptable when the payload is known-valid text):

```json
{
  "job_id": "job-1",
  "agent_id": "Host1",
  "stream": "stderr",
  "seq": 18,
  "encoding": "utf8",
  "text": "ERROR: missing vcredist\r\n",
  "ts": "2026-04-09T10:13:31.000Z"
}
```

Field notes:

- **`seq`**: monotonically increasing per `(job_id, stream)` so the server can reorder or detect gaps.
- **`encoding`**: `base64` (use `chunk`) or `utf8` (use `text`).
- **`byte_offset`**: optional; if sent, reflects cumulative raw bytes on that stream for the previous encoding (useful for resume); omit if not tracked.

Response `200`:

```json
{ "ok": true }
```

## 7) Job result upload (terminal)

### `POST {BASE}/api/v1/jobs/{job_id}/result`

Request:

```json
{
  "job_id": "job-1",
  "agent_id": "Host1",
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

Terminal `state` values (extend as needed):

- `succeeded` — process exited successfully (typically `exit_code === 0`).
- `failed` — non-zero exit, spawn error, integrity check failure, timeout, or internal agent error; use `reason` code.
- `cancelled` — operator or system cancelled before completion.
- `user_rejected` — interactive user chose reject in `agent-ui`; agent must not have started the command after rejection (per policy).
- `deferred` (optional) — user deferred; job may re-enter queue per server policy.

Response `200`:

```json
{ "ok": true }
```

## 8) Operator API — package catalog and job creation

These routes are called from the **control plane UI** or automation using **operator session / API credentials**, not the host agent token. Exact auth mechanism is implementation-specific (cookies, API keys, or OIDC).

**Implemented in MVP (alongside section 4 assignments):**

- `GET {BASE}/api/v1/fixtures/package-command-smoke/meta` — returns `sha256`, `entry_relative_path`, and labels for the in-repo smoke zip (Hosts UI “Smoke job” uses this).
- `GET {BASE}/api/v1/packages` — lists packages under `CONTROL_PLANE_COMMANDS_DIR` (default: repo-root `commands/`: `*.zip` stems + directories).
- `GET {BASE}/api/v1/packages/{package_key}/commands` — runnable entries (zip root scan or one-level directory scan).
- `GET {BASE}/api/v1/packages/{package_key}/artifact-meta` — `sha256` + `size_bytes` for zip packages (for building job JSON).
- `GET {BASE}/api/v1/agents/{agent_id}/command-bundles/{package_key}.zip` — agent-authenticated download of `commands/{package_key}.zip`.
- `GET {BASE}/api/v1/ui/jobs?limit=` — recent jobs for operators (same auth as `/api/v1/hosts/summary`).
- `POST {BASE}/api/v1/jobs` — create a `package_command` job (body as in subsection below).

The JSON shapes in the subsections below match the **current** `GET /packages` and `GET /packages/{key}/commands` responses where noted; optional fields like `latest_version` / pagination are not implemented yet.

### `GET {BASE}/api/v1/packages`

Lists packages discovered on disk under `CONTROL_PLANE_COMMANDS_DIR` (each `*.zip` stem and each subdirectory that is not shadowed by a same-named zip).

Response `200` (example):

```json
{
  "commands_dir": "C:\\\\work\\\\infra-agent-platform\\\\commands",
  "packages": [
    { "package_key": "smoke", "kind": "zip" }
  ],
  "server_time": "2026-05-14T10:00:00.000Z"
}
```

### `GET {BASE}/api/v1/packages/{package_key}/commands`

Lists commands for a package (no `version` query yet; zip contents are scanned at request time).

Response `200` (example):

```json
{
  "package_key": "smoke",
  "kind": "zip",
  "commands": [
    {
      "command_ref": "smoke/hello",
      "display_name": "smoke\\\\hello",
      "entry_relative_path": "hello.bat",
      "disruptive": true
    }
  ],
  "server_time": "2026-05-14T10:00:00.000Z"
}
```

Index rules:

- Prefer `commands.json` inside the package (see [commands.manifest.schema.json](../../docs/schemas/commands.manifest.schema.json)).
- Otherwise the server may derive commands by scanning allowlisted extensions (`.exe`, `.bat`, `.cmd`) — policy choice; see design doc open questions.

### `POST {BASE}/api/v1/jobs`

Creates a job targeting one or more hosts (minimal shape; targeting details are implementation-flexible).

Request (single host, package command):

```json
{
  "type": "package_command",
  "targets": {
    "agent_ids": ["Host1"]
  },
  "command_ref": "cudasnik/update_1.3.6.8",
  "package_version": "1.3.6.8",
  "policy": {
    "require_user_approval": true,
    "materialize_before_user_approval": false
  },
  "timeout_seconds": 7200
}
```

Response `201`:

```json
{
  "job_id": "job-pkg-42",
  "per_target": [{ "agent_id": "Host1", "status": "queued" }]
}
```

## 9) Desired tags pull (optional for MVP)

If you implement tags sync as part of assignments, you can skip a separate endpoint.

Else:

- `GET {BASE}/api/v1/agents/{agent_id}/tags?since={revision}`

## Related design

- [Install / command operations](../../docs/install-operations-design.md) — lifecycle, `agent-ui` gating, and rollout phases.
