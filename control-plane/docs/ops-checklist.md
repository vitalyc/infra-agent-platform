# Ops Checklist (agent-service, control-plane, s3-files)

Use this checklist after each deploy or config change. System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Deploy: [`deploy/README.md`](../../deploy/README.md).

## 1) Control-plane health

- Open `GET /health` on control-plane.
- Ensure process is running and not restarting.
- Confirm memory is stable (no OOM / no `Killed` in system logs).

## 1b) s3-files health (same host)

- `pm2 describe infra-s3-files` (or `pm2 ls`) — process up, not restart-looping.
- `GET http://127.0.0.1:8091/health` (or `S3_FILES_PORT`).
- Portal **Products → S3 Files** lists a bucket. If the WC loads but APIs fail, control-plane `S3_FILES_ORIGIN` is wrong or this process is down.

## 2) UI auth and data visibility

- Login in UI and verify `GET /auth/me` returns `ok: true`.
- Open:
  - `GET /api/v1/hosts/summary`
  - `GET /api/v1/services/list`
- Confirm hosts/services are not empty for active agents.

## 3) Agent enrollment and heartbeat

On agent host:

- `GET http://127.0.0.1:42873/v1/debug/control-plane`
  - `status.enrolled` should be `true`
  - `status.last_push_at` should update
  - `status.last_error` should be `null`
- `GET http://127.0.0.1:42873/v1/debug/inventory`
  - inventory should contain expected service instances.

## 4) Log upload path

Check current upload mode in agent `.env`:

- `LOG_UPLOAD_MODE=s3` -> agent uploads directly to S3.
- `LOG_UPLOAD_MODE=control_plane` -> agent uploads logs via control-plane API.

Expected behavior:

- Agent log shows `uploaded ...` without repeated `timeout` / `http 500`.
- In control-plane UI log viewer, files are visible and readable.

## 5) S3/IAM permissions

### For package catalog (Queue package job)

Role used by control-plane must allow `s3:ListBucket` on `infra-agent-platform-packages` and `s3:GetObject` on `commands/*` (and `win/` / `AL2023/`). Missing ListBucket shows as portal `internal_error` / AccessDenied. Prod role: `virtualott-infra-plane-role`.

### For S3 Files → Models

Role used by s3-files (same instance role) must allow `s3:ListBucket` on `tgi-prod-models` for prefix `models/` and `s3:GetObject` on `tgi-prod-models/models/*`. Lab: inline policy `TGI-OpsPlane-ModelsAccess` on `DTC-Dev-NodeAppServerRole`. Without `ListBucket`, Products → S3 Files returns `internal_error` for Models. The bucket also holds `assets/` and `_orchestration-backups/`; those prefixes stay out of this policy.

### For control-plane log viewer

Role used by control-plane must allow:

- `s3:ListBucket` on bucket (with logs prefix condition)
- `s3:GetObject` on logs prefix objects

### For on-prem upload via control-plane API

Role used by control-plane must also allow:

- `s3:PutObject` on logs prefix objects

## 6) Anti-OOM guardrails (control-plane)

Recommended env:

- `CONTROL_PLANE_LOG_UPLOAD_MAX_PAYLOAD_BYTES=2097152` (2MB)
- `CONTROL_PLANE_LOG_UPLOAD_MAX_INFLIGHT=2`

If server memory is small, keep these conservative.

Job history is the one part of the store that grows with usage rather than with fleet size, so it
is bounded explicitly (terminal jobs only — an active job is never evicted):

- `CONTROL_PLANE_JOB_RETENTION_MAX=500`
- `CONTROL_PLANE_JOB_RETENTION_MS=604800000` (7 days)
- `CONTROL_PLANE_JOB_LOG_MAX_CHARS=600000` per job

The pm2 ecosystem file also sets `max_memory_restart`, `--max-old-space-size` and
`MALLOC_ARENA_MAX=2`. The last one matters more than it looks: without it glibc keeps freed
per-thread arenas, which shows up as RSS far above actual heap usage.

## 6b) Diagnosing high memory (control-plane)

`pm2` reports RSS, which does not distinguish retained objects from allocator behavior. With
`CONTROL_PLANE_DEBUG_TOKEN` set:

```bash
curl -s -H "Authorization: Bearer $CONTROL_PLANE_DEBUG_TOKEN" \
  http://127.0.0.1:8090/api/v1/debug/memory | jq
```

How to read the result:

- `heap_used` climbing over hours, with `jobs` / `job_log_chars` / `service_instances` growing
  alongside it, means something in the store is being retained — check `heaviest_jobs` and the
  `limits` block to see which bound is not doing its job.
- `rss` high while `heap_used` stays flat and modest means the heap is fine and the cost is
  buffers/allocator retention. Look at `external`, at upload traffic, and at `state_file_bytes`
  (the whole state file is re-serialized on every flush, so its size sets the size of that
  recurring allocation).

## 7) Anti-overlap guardrails (agent)

- Agent log upload tick is single-flight by design (no overlapping waves).
- `GET /v1/debug/log-upload` (package `log-upload`) waits for an in-flight tick, then runs one exclusive tick.
- Optionally keep:
  - `LOG_UPLOAD_MAX_BYTES` low enough (for example `1048576`)
  - `LOG_UPLOAD_INTERVAL_MS` higher for slower links (for example `120000` or `300000`)

## 8) Common failure mapping

- `Could not load credentials from any providers`:
  - direct S3 mode on host without AWS credentials.
  - Fix: switch to `LOG_UPLOAD_MODE=control_plane` or provide AWS creds.

- `http 401 unauthorized` on agent push:
  - bootstrap/control token mismatch.

- `http 500` on logs upload:
  - check control-plane logs for `[logs/upload] put failed ...`.

- `s3_put_failed`:
  - IAM/policy/region/path issue on control-plane side.

- process exits with `Killed`:
  - likely OOM; check kernel logs and reduce upload pressure.

