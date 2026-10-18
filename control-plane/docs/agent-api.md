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
  "server_time": "2026-10-14T12:00:00.000Z",
  "sleep": null,
  "control_token": "optional-rotated-token",
  "control_token_expires_at": "optional-iso-time"
}
```

`sleep` is `null` or `{ "window_id", "starts_at", "until" }` (UTC). A Windows agent keeps a normal heartbeat until `starts_at`, then sends `sleeping: true` with CPU, memory, and uptime only. Control-plane does not replace disk, network, host facts, or the service list on that call. Linux agents ignore `sleep`. Optional `sleep_ack`: `{ "window_id", "phase": "deferred", "reason": "in_flight_job" }` while a job is still running and entry into sleep is waiting.

Notes:

- `service_instances` is a snapshot from the agent.
- agent can omit fields in subsequent heartbeats; server uses last known values.
- if `control_token` is returned by heartbeat, the agent must replace its current token before the next call.

### `POST {BASE}/api/v1/agents/{agent_id}/sleep-check`

Confirm a sleep window without inventory or metric episodes. The cheap Windows heartbeat is the steady keepalive; this call is how a restart or a local timer checks the current directive. Same control token as heartbeat.

Request:

```json
{ "window_id": "sleep-1", "phase": "enter" }
```

`phase` is `enter`, `check`, or `deferred`.

Response `200` while the window is open:

```json
{
  "action": "sleep",
  "server_time": "2026-10-14T12:00:00.000Z",
  "window_id": "sleep-1",
  "starts_at": "2026-10-14T12:00:00.000Z",
  "until": "2026-10-14T16:00:00.000Z"
}
```

`action: "wake"` when the window was ended, woken, or `until` has passed. `server_time` is the control-plane clock; the agent schedules the local wake timer from it.

Operator routes (portal session, not the agent token):

- `GET /api/v1/sleep-board` — weekly rules and Windows hosts
- `GET` / `POST /api/v1/sleep-schedules` — `{ name, days, sleep_at, wake_at, agent_ids? }`
- `POST /api/v1/sleep-schedules/{id}` — update, including `{ enabled }`
- `POST /api/v1/sleep-schedules/{id}/agents` — `{ op: "add"|"remove", agent_ids }`
- `POST /api/v1/sleep-schedules/{id}/delete`
- `POST /api/v1/sleep-now` — `{ agent_ids, preset: "30m"|"1h"|"4h"|"tomorrow" }`
- `POST /api/v1/sleep-wake` — `{ agent_ids }`
- `GET /api/v1/sleep-windows`
- `POST /api/v1/sleep-windows` — `{ agent_ids, starts_at, until, timezone? }` (Windows hosts only)
- `POST /api/v1/sleep-windows/wake` — `{ batch_id }` or `{ window_ids }`
- `POST /api/v1/sleep-windows/extend` — same selector plus `until`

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

The live agent call uses query params, not this JSON body. Send `file_rel` for nested paths (`<jobUUID>/General-date.log`); `file_basename` remains the leaf name for older agents. Control-plane prefers `file_rel`.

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
  "cancelled_job_ids": ["job-pkg-40"],
  "active_job_pids": [{ "job_id": "job-pkg-42", "pid": 4821 }],
  "deferred_jobs": [
    {
      "job_id": "job-pkg-43",
      "command_ref": "smoke/install",
      "package_key": "smoke",
      "disruptive": false,
      "retry_after": "2026-07-29T13:05:00.000Z",
      "defer_count": 1
    }
  ],
  "desired_tags_revision": 10
}
```

If there are no jobs, `pending_jobs` is an empty array.

`cancelled_job_ids` lists job IDs, targeted at this agent, that an operator has requested to cancel via `POST /api/v1/jobs/{job_id}/cancel` (see section 6c) **while already in flight** (`downloading` / `running`, or a still-live `awaiting_user` waiter). A still-`queued` job is finalized server-side immediately and never appears here. An `awaiting_user` cancel is also finalized server-side immediately (no process has started), but the id remains in `cancelled_job_ids` for a short grace window so a still-live approval waiter can exit via `cancelSignal` instead of waiting out the auto-accept timer. The normal assignment poll on the agent stops being consulted once a job is in flight (single-in-flight-job-per-agent design), so an agent that wants to honor cancellation mid-run needs a second, lightweight poll of this same endpoint that is *not* gated by "job in flight" — check `cancelled_job_ids` for the job it is currently running/awaiting approval for. A job only leaves `cancelled_job_ids` once it is no longer active (agent confirmed, or the grace window for an immediate `awaiting_user` cancel elapsed).

`active_job_pids` lists the last-reported OS process id (see the `pid` field on section 6b's progress payload) for every job of this agent's that is still in an active status (`awaiting_user`/`downloading`/`running`), regardless of cancel state. This exists for one specific failure mode: an agent-service restart mid-job loses all in-memory tracking of that job (no runner instance is running anymore, so nothing will ever post a terminal result for it), while control-plane still shows it as active — potentially "cancelling" forever if an operator had also requested a cancel. On every poll, an agent should check each entry here against the job it currently has an in-memory runner for (by `job_id`); for any entry it doesn't recognize, check whether that `pid` is still alive. If not, post a terminal result for it directly (`state: "failed"` or `"cancelled"`, `reason: "job_pid_not_found"`) to self-heal the stuck job — there is no other way for control-plane to learn the process is gone.

`deferred_jobs` lists jobs targeted at this agent that are `status: "queued"` but withheld from `pending_jobs` because their `retry_after` timestamp (see section 6d) hasn't elapsed yet — i.e. an operator deferred them and the snooze is still running. This exists so a deferred job isn't simply invisible: agent-service surfaces it in its local "Queued on control plane" list (as `deferred_package_jobs`, distinct from `queued_package_jobs`) with a "Run now" button, and the portal shows the same `retry_after`/`defer_count` on the job itself — both answering "how long is this deferred, and how do I get it back" without the operator having to guess or wait it out.

`deferred_package_jobs` is deliberately excluded from `GET /v1/ui/pending-actions`'s `total_package_backlog`/`awaiting_count` **and** its `awaiting_fingerprint`. The latter is what `launcher/poll-open.mjs` treats as "there is pending work" — non-empty means keep popping the browser window open and re-raising it (restore + foreground + topmost) on every poll tick. A merely-deferred job must never keep that fingerprint non-empty on its own, or the popup would reappear on top of whatever the operator is doing every few seconds for the entire length of the snooze, which is exactly backwards: deferring is the operator saying "not now," and the whole point is that nothing should demand their attention again until either new work shows up or the snooze elapses on its own.

### `package_command` job (install operations layer)

When `type` is `package_command`, the agent must **materialize the full package** (download / verify / extract) before spawning the process. The working directory for the child process is the **package root** after extraction. See [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) and [ADR-008](../../docs/decisions/ADR-008-package-command-model.md).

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
- **`policy.require_user_approval`**: when `true` on Windows, the agent moves the job to `awaiting_user`, exposes a pending action on the local UI API, and waits for approve/cancel before `downloading`. On Linux/non-Windows the agent ignores this flag (no interactive `agent-ui`) and proceeds immediately.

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

## 6b) Job transfer progress

### `POST {BASE}/api/v1/jobs/{job_id}/progress`

Live progress for a long transfer. **Last-write-wins on a single `job.progress` field** — this is a
current snapshot, not a timeline, so the agent may post it every few seconds without growing the
store. It does **not** change `job.status` and does **not** count as log activity.

Why it exists: a multi-GB package download produces no log output for many minutes, which made a
healthy transfer indistinguishable from a hung one (and tripped the `no_log_activity` staleness
rule). Agents should post it from the download phase of `package_command` and of every
`injecto_recipe` step — including sub-steps, whose state/result reporting is otherwise suppressed
because the parent recipe owns terminal state.

Request:

```json
{
  "job_id": "job-42",
  "agent_id": "WIN-PROD-01",
  "phase": "downloading",
  "step_id": "installator_download-ms4uuss8-1",
  "step_index": 0,
  "steps_total": 3,
  "files_done": 3,
  "files_total": 17,
  "bytes_done": 812345678,
  "bytes_total": 4123456789,
  "current_file": "InjectoSetup.exe",
  "current_file_bytes": 12345678,
  "current_file_total": 900000000,
  "rate_bytes_per_sec": 11500000,
  "eta_seconds": 287
}
```

Once the entry process is spawned, also send a one-off progress ping carrying its pid — force-sent
(bypassing the usual throttle) so it isn't dropped by a byte-progress-driven send that happens to
land at nearly the same time:

```json
{ "job_id": "job-42", "agent_id": "WIN-PROD-01", "phase": "running", "pid": 20144 }
```

This is displayed in the portal so an operator can find the process in Task Manager, and is also
what a *different* agent-service instance uses to recognize and self-heal a job orphaned by a
restart (see `active_job_pids` in section 4).

Notes:

- All numeric fields are optional; negative and non-numeric values are rejected (stored as `null`).
- **`percent` is derived server-side** from `bytes_done / bytes_total` and ignored if sent.
- `rate_bytes_per_sec` / `eta_seconds` are `null` until a measurable time window has elapsed;
  clients should render "in progress" rather than a fake ETA.
- Posting to a job in a terminal state returns `400 job_already_terminal`.
- Progress is advisory: agents must not fail an install because a progress post did not land.

Response `200`:

```json
{ "ok": true }
```

**Staleness**, exposed as `stale` / `stale_reason` on job snapshots:

| Condition | `stale_reason` |
|---|---|
| Now − `created_at` > `timeout_seconds` + 60s | `exceeded_timeout` |
| Progress reported, but none for 90s | `no_transfer_progress` |
| No progress ever reported, no log for 3 min | `no_log_activity` |

A job whose bytes are still moving is never flagged, however quiet its log is.

## 6c) Operator cancel request

### `POST {BASE}/api/v1/jobs/{job_id}/cancel`

Operator-facing (portal), authorized the same way as the other `/api/v1/ui/*`/`/api/v1/jobs/*`
UI routes — **not** an agent-token endpoint. No request body.

What happens depends on where the job currently is:

- **`queued`** (never dispatched to any agent yet): finalized to `cancelled` immediately. There is
  nobody to wait on, so this is synchronous — the response already reflects the final state, and
  the job disappears from that agent's `pending_jobs` on its very next assignments poll.
- **`awaiting_user`** (delivered, but no install process spawned yet): also finalized to
  `cancelled` immediately. The approval waiter is RAM-only; if the agent restarted (or has no
  `agent-ui`, e.g. Linux), waiting for agent confirmation would wedge the host forever under
  single-in-flight. A still-live waiter is unblocked via `cancelled_job_ids` (grace window after
  terminalization — see section 4).
- **`downloading` / `running`** (process may be live): only `cancel_requested_at` is stamped;
  `status` is left alone. The agent is the only party that can safely kill an in-flight child
  process — see the `cancelled_job_ids` field on the assignments response (section 4) for how it
  learns about this. The job is only truly done once the agent confirms via its normal
  `POST /api/v1/jobs/{job_id}/result` call with `state: "cancelled"`.
- Already terminal: `409 job_already_terminal`.
- Unknown `job_id`: `404 unknown_job`.
- Calling it again on a job that's already mid-cancel is a no-op (`already_requested: true`), not
  an error — the operator may click Cancel more than once while waiting for the agent to catch up.

This mirrors the platform's postpone-not-interrupt policy for **running** installs: an operator can
always *ask* a running job to stop, but the stop itself only happens at a point the agent chooses
(between steps, not mid-syscall) — never a UI lie about an install having actually halted.
Approval waits are different: nothing has started, so cancel is immediate.

Response `200`:

```json
{ "ok": true, "status": "running", "pending_agent_confirmation": true }
```

or, for a job that was still queued:

```json
{ "ok": true, "status": "cancelled", "pending_agent_confirmation": false }
```

## 6d) Defer (postpone) and Run now

"Deferred" used to be a one-way terminal status with no way back — an operator clicking Defer
silently ended the job, with no indication of how long it was snoozed or how to bring it back
(July 2026; see [ADR-006](../../docs/decisions/ADR-006-operator-gate-and-auto-accept.md)). It is now a **requeue**, not a
terminal state.

### `POST {BASE}/api/v1/jobs/{job_id}/defer`

Agent-token authed (same pattern as `/state`/`/result`/`/progress`), called by the job runner
itself in place of a terminal `/result` when the operator picks Defer in agent-ui.

Request body:

```json
{ "job_id": "job-pkg-43", "agent_id": "host-1", "minutes": 45 }
```

`minutes` is optional and clamped to `1..1440` (24h); defaults to 10 if omitted or invalid. Effect:
`status` goes back to `"queued"`, `retry_after` is set to `now + minutes`, and `defer_count`
increments (uncapped — repeatedly deferring during a live broadcast is expected; Cancel is the way
out if a job is being deferred indefinitely, not an escalating penalty here). The assignment poll
(section 4) withholds the job from `pending_jobs` until `retry_after` elapses, but surfaces it in
`deferred_jobs` in the meantime.

Response `200`:

```json
{ "ok": true, "status": "queued", "retry_after": "2026-07-29T13:05:00.000Z", "defer_count": 1 }
```

Errors: `400 job_already_terminal` if the job is no longer active.

### `POST {BASE}/api/v1/jobs/{job_id}/run-now`

Clears `retry_after` immediately so the very next assignment poll re-offers the job, instead of
waiting out (or having to know) the remaining snooze. **Dual-authed** — deliberately usable from
either side of the "who can un-defer a job" question:

- **Portal operator**: same UI auth as `/cancel`. No request body required.
- **The owning agent itself**: agent-token authed via `{ "agent_id": "..." }` in the body (checked
  against the job's `target_agent_ids`, so one host cannot reach into another's queue) — this is
  what agent-ui's own local "Run now" button uses, proxied through agent-service's
  `POST /v1/ui/jobs/{job_id}/run-now` using the agent's own `control_token`. It exists because a
  deferred job doesn't appear in `pending_jobs` at all, so it would otherwise be invisible to the
  very operator who deferred it from that machine.

Response `200`:

```json
{ "ok": true, "status": "queued", "already_due": false }
```

`already_due: true` means the job had no `retry_after` to clear (not an error — calling this on a
job that isn't actually deferred is a no-op). Errors: `404 unknown_job`, `409 job_already_terminal`,
`403 job_agent_mismatch` (agent auth used, but the job doesn't target that agent).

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

Operator-facing install integration (list Windows packages, `POST /api/v1/jobs`, poll status + `log_text`) is documented in [`stat-integration-api.md`](stat-integration-api.md). Do not use this section as the job body contract — the current `package_command` request requires `package.artifact` (`url` + `sha256`) and `entry.relative_path`.

Agent-authenticated downloads (not for integrators):

- `GET {BASE}/api/v1/agents/{agent_id}/command-bundles/{package_key}.zip`
- `GET {BASE}/api/v1/agents/{agent_id}/command-bundles/{platform}/{package_key}.zip`
- `GET {BASE}/api/v1/agents/{agent_id}/script-uploads/{upload_id}.zip`

Smoke fixture (portal Hosts “Smoke job”):

- `GET {BASE}/api/v1/fixtures/package-command-smoke/meta`
- `GET {BASE}/api/v1/agents/{agent_id}/fixtures/package-command-smoke.zip`

Index rules for zip contents: prefer `commands.json` ([commands.manifest.schema.json](../../docs/schemas/commands.manifest.schema.json)); otherwise scan allowlisted extensions (`.exe`, `.bat`, `.cmd`, `.ps1`, `.sh`).

## 9) Desired tags pull (optional for MVP)

If you implement tags sync as part of assignments, you can skip a separate endpoint.

Else:

- `GET {BASE}/api/v1/agents/{agent_id}/tags?since={revision}`

## Related

- [`stat-integration-api.md`](stat-integration-api.md) — stat packages / install job / status+log
- [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) — current system, job lifecycle, Windows gate
- [ADR-008](../../docs/decisions/ADR-008-package-command-model.md) — package/command model
- [`agent-ui/docs/architecture.md`](../../agent-ui/docs/architecture.md) — local approve/defer/prepare
