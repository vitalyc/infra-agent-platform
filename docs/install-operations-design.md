# Install / command operations — design and rollout plan

This document describes the **operation/install layer**: how command packages are defined on the server, discovered by operators, delivered to hosts, gated by interactive users on Windows, executed by `agent-service`, and monitored through the control plane.

Scope is limited to **`agent-service`**, **`control-plane`**, and **`agent-ui`** inside this repository.

## Goals

- Treat **a zip archive or a folder** at the catalog root as one **package** (unit of download and integrity).
- Treat **`.bat` / `.cmd` / `.exe`** inside that package as **runnable commands** (unit of execution).
- For a command such as `cudasnik\update_1.3.6.8`, the agent must **materialize the entire `cudasnik` package** locally before starting `update_1.3.6.8.exe`, with **working directory** at the package root so sibling files (`*.data`, `*.bin`, etc.) resolve correctly.
- Stream **stdout and stderr** (and optionally stdin in a later phase) to the control plane for live monitoring and final job summary.
- On Windows, **disruptive or sensitive installs** require **user awareness**: `agent-service` (SYSTEM) exposes pending actions over loopback; **`agent-ui`** (interactive session) shows a warning; the user may **approve** or **reject**; rejection is reflected as a **terminal job status** on the server.

Non-goals for the first iteration:

- Running installers **inside the interactive user session** (some GUI installers may need this later; SYSTEM execution is the default).
- Arbitrary scripting languages beyond bat/cmd unless explicitly added later.

## Concepts

| Term | Meaning |
|------|--------|
| **Package** | One top-level catalog entry: either a `.zip` file or a directory published as a single versioned artifact. |
| **Package key** | Stable directory name / zip stem used in UI, e.g. `simple`, `cudasnik`. |
| **Command** | One executable entry point inside the package: a file ending in `.exe`, `.bat`, or `.cmd`. |
| **Command ref** | API-safe identifier for a command, e.g. `simple/restart`, `cudasnik/update_1.3.6.8`. Typically `package_key` + `/` + basename without extension (exact rules should stay consistent in API and UI). |
| **Materialization** | Download / verify / extract or sync the full package into a host-local cache directory. |
| **Install job** | Control-plane record that assigns a `command_ref` to one or more agents, carries policy (user gate, timeouts), and aggregates status and logs. |

### Example catalog layout (server-side)

Default on disk (override with `CONTROL_PLANE_COMMANDS_DIR`):

```text
commands/                    # repo root, or path from .env
  smoke.zip                  # package_key "smoke"; root-level .bat/.exe/.cmd become commands
  myapp.zip
  optional-folder/           # listed for command discovery if no myapp.zip (same name wins zip)
```

User-visible commands (examples) come from zip roots or folder scan — e.g. `smoke/hello` when `hello.bat` is inside `smoke.zip`.

User-visible commands (examples):

- `simple\restart`
- `simple\update_db`
- `cudasnik\update_1.3.6.8`

## High-level architecture

```mermaid
sequenceDiagram
  participant CP as control-plane
  participant AS as agent-service
  participant UI as agent-ui

  CP->>AS: poll pending jobs / push assignment
  AS->>AS: create pending user action (if policy requires)
  UI->>AS: GET /v1/ui/pending-actions
  AS-->>UI: action summary + id
  UI->>UI: show approve / reject
  alt user approves
    UI->>AS: POST .../approve
    AS->>AS: materialize package
    AS->>AS: spawn command (cwd = package root)
    AS->>CP: stream stdout/stderr chunks + state
    AS->>CP: terminal result (exit code, duration)
  else user rejects
    UI->>AS: POST .../cancel
    AS->>CP: job status user_rejected
  end
```

- **control-plane**: stores packages (or references to object storage), builds command index, creates jobs, receives progress and logs, exposes operator UI/API.
- **agent-service**: pulls work, enforces gating, downloads and unpacks packages, runs processes, uploads streams, reports terminal state. Listens on loopback for `agent-ui`.
- **agent-ui**: polls local agent only; never talks to the control plane directly.

## Job state machine (suggested)

Minimal states for operator visibility:

1. `queued` — job created, not yet picked up by the agent.
2. `awaiting_user` — agent created a **pending user action**; no download started if policy is “no fetch until approved”.
3. `downloading` — fetching / verifying / extracting the package.
4. `running` — child process started.
5. `succeeded` — process exited with code 0 (or policy-defined success).
6. `failed` — non-zero exit, spawn error, integrity failure, or internal error.
7. `user_rejected` — user explicitly rejected in `agent-ui`.
8. `cancelled` — operator or system cancelled before completion.
9. `deferred` (optional) — user chose defer; job remains eligible for later prompt per policy.

Transitions and **whether download starts before user approval** should be a **per-job or per-package policy** (recommended default for disruptive installs: **no materialization until approve**).

## Control-plane responsibilities

1. **Artifact storage**  
   - Store package blobs (e.g. S3) under a versioned prefix: `…/packages/{package_key}/{version}/…`.  
   - Support both zip uploads and “folder” uploads (implementation can normalize folder to a zip at publish time).

2. **Command index**  
   - Either scan published artifacts for `*.exe`, `*.bat`, `*.cmd`, or require a **`commands.json` manifest** inside the package (manifest is preferable for security and predictable UX).  
   - Expose list API for operators: command ref, display label, package version, size, hash.

3. **Jobs API**  
   - Create job: `agent_id` (or tag target), `command_ref` (or explicit package version + entry path), `policy` (require_user_approval, timeouts).  
   - Agent pull: return assigned jobs and lease/ack semantics (idempotent).  
   - Ingest: log/event chunks (stdout/stderr lines or byte chunks with encoding), heartbeats for long runs, final payload with exit code and timing.

4. **Audit**  
   - Who triggered the job, approve/reject timestamps, full command ref and package version.

## agent-service responsibilities

1. **Job pull loop** (alongside existing heartbeat/inventory), with backoff and single-flight execution per host policy.

2. **Pending user actions**  
   - When policy requires approval, register a pending action (id, title, body, job id, expiry).  
   - Block transition to `downloading` until approve or reject (or timeout → documented behavior).

3. **Materialization**  
   - Resolve package version and download URL (or multi-file manifest) from control plane.  
   - Verify size / hash from manifest.  
   - Extract zip to a dedicated cache path; avoid zip-slip; enforce max size.  
   - Set process `cwd` to the extracted package root; execute only paths that resolve **under** that root.

4. **Process execution**  
   - Spawn with no shell for `.exe`; appropriate shell for `.bat`/`.cmd` on Windows.  
   - Pipe stdout/stderr; buffer and POST chunks to control plane (rate-limited).  
   - Support cancellation (kill process tree) where safe.

5. **Local HTTP for agent-ui** (loopback, bearer token)  
   - Align with `agent-ui/docs/architecture.md`:  
     - `GET /v1/ui/pending-actions`  
     - `POST /v1/ui/postpone-queue` (snooze entire queue in UI; control plane unchanged)  
     - `POST /v1/ui/actions/{id}/approve`  
     - `POST /v1/ui/actions/{id}/cancel`  
     - optional: `defer`, restart-related endpoints when shared with restart jobs  

## agent-ui responsibilities

1. Start at user logon (documented deployment story; implementation follows).  
2. Poll `GET /v1/ui/pending-actions` on a short interval.  
3. Show a concise warning: what will run (`command_ref`), package name/version, and consequences if known.  
4. **Approve** → call approve endpoint. **Reject** → call cancel endpoint; user must see confirmation that the operation will not run.  
5. Optional: show minimal progress (read-only) if agent exposes a small status endpoint later — not required for MVP.

## Edge cases (policy decisions to encode in the design)

| Situation | Recommended default |
|-----------|---------------------|
| No interactive session / `agent-ui` not running | Remain in `awaiting_user` until timeout; then `failed` or `expired` with reason `no_interactive_session` (configurable). |
| User never responds | Timeout → same as above; do not auto-run destructive jobs without explicit policy. |
| Operator cancels while awaiting user | `cancelled`. |
| Network loss mid-download | Retry with backoff; surface partial logs; eventual `failed` if unrecoverable. |

## Security notes

- **Path safety**: reject `..` and absolute paths in command refs; only allowlisted extensions.  
- **Integrity**: package hash in manifest; agent verifies before execute.  
- **Auth**: UI endpoints on loopback with a dedicated secret; separate from app-agent token if that reduces blast radius.  
- **Provenance**: prefer signed packages or org-controlled upload path in a later phase.

## Rollout plan (phased)

### Phase A — Design and contracts (this doc + API sketches)

- Freeze `command_ref` format and job states.  
- Extend `control-plane/docs/agent-api.md` with job pull, log chunk upload, job state transitions, operator catalog/job-creation sketches, and `package_command` assignment shape (OpenAPI-style examples).  
- Package manifest JSON Schema: [`docs/schemas/commands.manifest.schema.json`](schemas/commands.manifest.schema.json) (`commands.json` at package root).

### Phase B — control-plane MVP

- Persist jobs and events (storage choice aligned with existing control-plane patterns). **Implemented (MVP slice):** jobs stored in the same JSON state file as agents; `GET /api/v1/agents/{agent_id}/assignments`, `POST /api/v1/jobs` (operator auth), `POST /api/v1/jobs/{id}/state|logs|result`, `GET /api/v1/debug/jobs`, `GET /api/v1/ui/jobs`, authenticated `GET /api/v1/agents/{agent_id}/fixtures/package-command-smoke.zip` for local smoke.
- Package catalog on disk: **default** repo-root **`commands/`** (`CONTROL_PLANE_COMMANDS_DIR`), `GET /api/v1/packages`, `GET /api/v1/packages/{key}/commands`, `GET /api/v1/packages/{key}/artifact-meta`, agent download `GET /api/v1/agents/{agent_id}/command-bundles/{key}.zip`. Optional **`commands.json`** in packages still recommended but not required for root-level exes/bats.
- Package upload + index generation (or manifest parse). **Partial (POC):** Script Maker **Custom User File** uploads land in tmp staging (`CONTROL_PLANE_SCRIPT_UPLOADS_*`), then **Publish** copies into `commands/win/{package_key}.zip` (disk or S3 catalog). Agent downloads tmp via `GET /api/v1/agents/{id}/script-uploads/{upload_id}.zip`. Abandoned tmp cleanup is external (lifecycle / ops script).
- Minimal operator UI: list commands, assign job to `agent_id`, view stream and final status. **Partially** — use `debug/jobs` and state file inspection until UI exists.

### Phase C — agent-service MVP

- Job pull + execute without user gate (Linux and Windows) for **non-gated** policy — validates end-to-end pipeline. **Implemented (MVP slice):** `PACKAGE_COMMAND_JOB_POLL_MS` polling, `packageCommandJobRunner` (zip download with bearer auth, sha256 check, `adm-zip` extract, spawn `.bat`/`.exe` with package root as cwd, log + result upload).
- stdout/stderr upload.
- Materialization + cwd rules.

### Phase D — Windows user gate

- Implement pending actions in `agent-service` and wire **approve/cancel**.  
- Implement `agent-ui` client (minimal window or tray) using documented local API.  
- E2E: reject → `user_rejected` visible on server; approve → run + logs.

### Phase E — Hardening

- Rate limits, chunk sizes, cancellation, timeouts, metrics, and documentation for deployment (NSSM + logon startup for UI).

## Try it locally (smoke)

Prerequisites: Node.js, two terminals, `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` and `CONTROL_PLANE_DEBUG_TOKEN` set in control-plane `.env`. `CONTROL_PLANE_DEBUG_TOKEN` has **no default** — while it is unset, `/api/v1/debug/*` returns `404 debug_routes_disabled`. Startup logs which mode is active.

**From the UI (signed in):** open **Hosts**, use **Smoke job** on a row, then **Queue job** in the dialog. The page calls `GET /api/v1/fixtures/package-command-smoke/meta` and `POST /api/v1/jobs` with your session (Cognito cookies or debug bearer if you use that mode).

1. **Start control-plane** from `control-plane/` (`npm start`). It serves the smoke zip at  
   `GET /api/v1/agents/{agent_id}/fixtures/package-command-smoke.zip` when the agent presents its **control token** (same as other agent APIs).

2. **Start agent-service** from `agent-service/` with `CONTROL_PLANE_BASE_URL` pointing at the control plane (e.g. `http://127.0.0.1:8090`) and matching `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN`. Note the enrolled **`agent_id`** (hostname unless `AGENT_ID` is set).

3. **Create a job** (operator auth: without Cognito, use `Authorization: Bearer` with `CONTROL_PLANE_DEBUG_TOKEN` or `CONTROL_PLANE_UI_TOKEN`). Replace `YOUR_AGENT_ID` in both `targets` and in the artifact `url` path. Replace `YOUR_DEBUG_TOKEN`.

PowerShell example:

```powershell
$body = @{
  type = "package_command"
  targets = @{ agent_ids = @("YOUR_AGENT_ID") }
  command_ref = "smoke/hello"
  package_version = "1.0.0"
  package = @{
    package_key = "smoke"
    artifact = @{
      kind = "zip"
      url = "http://127.0.0.1:8090/api/v1/agents/YOUR_AGENT_ID/fixtures/package-command-smoke.zip"
      sha256 = "e09bb32b2dd5968712a5ceaaad120a609841b78b41026d48bd3da2dc703ae370"
    }
  }
  entry = @{ relative_path = "hello.bat"; kind = "bat_cmd" }
  policy = @{ require_user_approval = $false }
  timeout_seconds = 300
  disruptive = $false
} | ConvertTo-Json -Depth 6

Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8090/api/v1/jobs" `
  -Headers @{ Authorization = "Bearer YOUR_DEBUG_TOKEN" } `
  -ContentType "application/json; charset=utf-8" `
  -Body $body
```

4. Within **`PACKAGE_COMMAND_JOB_POLL_MS`** (default 15s), the agent should pick the job, download the zip, run `hello.bat`, push stdout/stderr lines, and post a terminal result.

5. **Inspect jobs** (debug):  
   `GET http://127.0.0.1:8090/api/v1/debug/jobs?limit=20` with `Authorization: Bearer YOUR_DEBUG_TOKEN`.

6. **Catalog (optional):** with the same operator session, `GET http://127.0.0.1:8090/api/v1/packages` lists zips/folders under repo-root **`commands/`** (or `CONTROL_PLANE_COMMANDS_DIR`). Use `GET .../packages/smoke/commands` and `GET .../packages/smoke/artifact-meta` to build a `POST /api/v1/jobs` body with artifact URL `http://127.0.0.1:8090/api/v1/agents/YOUR_AGENT_ID/command-bundles/smoke.zip`.

**Where stdout/stderr go:** child output is stored on the control plane in each job’s `log_events` (see `GET /api/v1/ui/jobs`). The control-plane and agent-service **terminal** also prints bracketed lines such as `[jobs] …` and `[package-jobs] …` so you can tail the two `node` processes without opening the API.

If the committed zip changes, recompute **SHA256** of `fixtures/package-command-smoke.zip` and update the curl example. Jobs with **`require_user_approval: true`** only move to `awaiting_user` until `agent-ui` exists (no execution yet).

## Injecto recipe jobs (`injecto_recipe`)

Replaces the legacy Installator multi-step package builder.

- **Builder:** control-plane portal `/injecto/install` (not agent-ui).
- **Job type:** `injecto_recipe` with ordered `steps[]`.
- **Step ops:**
  - `package_command` — materialize catalog zip and run entry (same runner internals as single package jobs).
  - `registry_set` — enqueue HKCU write for the interactive **session-tasks** helper (`agent-ui/launcher/session-tasks.mjs`).
- **Approval:** one agent-ui gate for the whole recipe (`require_user_approval`).
- **Failure:** stop on first failed step; remaining steps skipped.
- **Host inventory:** `host_facts.injecto` from `agent-service` collector (GPU, versions, Bluefish mode).
- **Artifact origins (legacy S3):** versions `s3://installator-data/versions/` (live-listed by control-plane for Download/Install + Patch), models `s3://tgi-prod-models/models/`, other installer assets under `s3://installator-data/` — see `docs/injecto-cutover.md`.

See `docs/injecto-cutover.md` for fleet migration off InstallatorService.

## Related documents

- Repository overview: `architecture.md` (Jobs and Windows user-aware behavior).  
- `agent-service/docs/architecture.md` — job runner and session awareness.  
- `agent-ui/docs/architecture.md` — local endpoints and UX principles.  
- `control-plane/docs/agent-api.md` — agent + operator contracts; on-disk **`commands/`** catalog and bundle download are implemented for MVP.
- `docs/injecto-cutover.md` — Installator replacement cutover.
- `docs/injecto-live-metrics.md` — Injecto app heartbeat for FPS/temps.

## Open questions

1. **Manifest vs scan**: require `commands.json` in every package from day one, or allow scan-only for internal packages?  
2. **Linux**: same package model with `.sh` only, or Windows-only for phase 1?  
3. **Concurrency**: one install job at a time per host vs parallel; recommendation is **one at a time** for installs.  
4. **Session elevation**: some installers need elevation or user session — track as a follow-up feature set.
