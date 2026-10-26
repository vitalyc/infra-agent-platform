# Architecture

> Canonical source for the CURRENT architecture. Historical changes belong in `docs/history/`. Rationale belongs in ADRs.

## System context

Managed hosts can only make **outbound** HTTP(S) to our domain. Control-plane never initiates connections to hosts.

```mermaid
flowchart TB
  subgraph arenaPc [Host]
    services[Apps_and_services]
    agent[agent-service]
    agentUi[agent-ui]
    services -->|"localhost register/heartbeat"| agent
    agentUi -->|"Approve Defer Reject"| agent
  end

  internet["outbound HTTP(S) only"]

  subgraph ourDomain [Our_AWS]
    cp[control-plane]
    portal[Operations_Portal]
    s3files[s3-files]
    s3[S3 logs and catalogs]
    portal --> cp
    cp --> s3
    cp -->|"proxy /api/v1/files*"| s3files
    s3files --> s3
  end

  agent -->|"enroll heartbeat jobs logs"| internet
  internet --> cp
  cp -->|"jobs in poll/heartbeat response"| internet
  internet --> agent
```

The “agent” is a host daemon (similar role to SSM Agent). It is not an LLM.

See also [job approval flow](diagrams/job-approval.md) and [deploy topology](diagrams/deploy-topology.md).

## Main components

| Component | Runtime | Responsibility |
|-----------|---------|----------------|
| [`agent-service/`](../agent-service/docs/architecture.md) | Node.js, default `127.0.0.1:42873` | One process per host. Local app API, inventory merge, log upload, job execution, loopback UI API. |
| [`agent-ui/`](../agent-ui/docs/architecture.md) | Static UI + Windows launcher | Interactive approve/defer/reject. Talks only to local agent. Not in the Linux deploy tarball. |
| [`control-plane/`](../control-plane/docs/architecture.md) | Node.js, default port `8090` | Registry, jobs, portal, S3 proxy for artifacts/logs. Source of truth for inventory and job history. |
| [`s3-files/`](../s3-files/README.md) | Node.js, default `127.0.0.1:8091` | Operator S3 file browser. List/download for any authenticated user; upload/delete for admin roles. Not used by arena hosts. |
| [`packages/`](../packages/agent-service/README.md) → `commands/` | Zip catalog | Installable command packages (`agent-service`, `pm2-windows`, `disk-cleanup`, `restart-host`, `injecto-helpers`, `augmentor-jobber`, `log-upload`, `control-plane-url`). |
| `@tgitech/app-agent-client` | External (`tgitech-backend-kit`) | Embedded in apps; register/heartbeat to local agent. |

There is no root npm workspace. Each service owns its `package.json`. Shipped versions in tree: control-plane and agent-ui **2.1.3**, agent-service **2.1.6** (`s3-files` is **0.1.0**). Heartbeat `agent_version` is the agent-service package version.

### Control-plane

- In-memory `Store` flushed to `CONTROL_PLANE_STATE_FILE` (default `data/control-plane-state.json`), typically every 5s.
- Serves agent APIs, operator APIs, built portal (`public/portal/`), log-viewer HTML.
- Product plugin bundles: `control-plane/products/hbs-hosts` and portal registry entry for `s3-files` (`vo-s3-files`). The WC is copied into the control-plane tarball at build (`public/products/s3-files`). File bytes stay in the `s3-files` process; control-plane reverse-proxies `/api/v1/files*` (see [ADR-013](decisions/ADR-013-s3-files-service.md)).
- Listen: `server.listen(port)` — **`CONTROL_PLANE_BIND` is loaded and logged but not passed to `listen`**. Lab often uses port **80**; production Node listens on **3000** behind an ALB. Deploy health uses `vars.CONTROL_PLANE_PORT` (workflow default **80** if unset).

### s3-files

- Own process and listen bind (`S3_FILES_BIND` is passed to `listen`).
- Browses the **same S3 buckets/prefixes as control-plane**: commands catalog (UI **Install packages** — the zips from Queue package job), installator-data/versions, tgi-prod-models/models, and logs when configured. Env names match `CONTROL_PLANE_*`. Local dotenv also reads `control-plane/.env` if `s3-files/.env` is missing.
- Also browses `s3://infra-agent-platform-packages/infra-agent/` for versioned `infra-agent-installer` zips (`INFRA_AGENT_INSTALLER_S3_BUCKET` / `_PREFIX`).
- Auth-service BFF (same humans as the portal) or local bearer `S3_FILES_UI_TOKEN`.
- RBAC: `S3_FILES_ADMIN_ROLES` (default `admin`, `infra-admin`) may PUT/DELETE; other sessions list and download.
- UI: Web Component `vo-s3-files` — standalone at `:8091`, and embedded in the Operations Portal (Products → S3 Files; Agent installer is the default root) with `embedded`.
- `/portal/agent-install` is a redirect to `/portal/products/s3-files`.
- Portal embedding: browser talks only to control-plane; `S3_FILES_ORIGIN` (default `http://127.0.0.1:8091`) is the proxy target.
- Production: GitHub Actions **Deploy s3-files** → same host as control-plane (`PLANE_INSTANCE_ID`), layout `/opt/s3-files` (PM2 `infra-s3-files`). First deploy seeds `shared/.env` from `s3-files/env.default`.

### Agent-service

- Inventory is **in-memory** (not a local DB).
- CI/production process manager is **PM2** (`infra-agent-service`), not NSSM wrapping the agent. Optional manual installers exist: Linux systemd (`deploy/linux/install-agent.sh`), Windows NSSM (`deploy/windows/install-agent.ps1`).
- On Windows, PM2 itself is often a Windows Service installed by `packages/pm2-windows` (NSSM wraps **PM2**, home `C:\pm2`).
- Windows host probes on the heartbeat path use Node (`os`, `fs.statfs`, PE file version), `tasklist.exe`, `fsutil`, `nvidia-smi`, and `reg.exe`. **No WMIC, no PowerShell, no CIM on the heartbeat path.** Hung children are killed with `taskkill /T /F`. `[win32]` lines in the agent PM2 log report spawns, timeouts, and live `powershell.exe` counts (always for PowerShell; set `WINDOWS_PROBE_DEBUG=1` for every spawn). agent-ui launcher writes the same events to `C:\infra-agent\shared\logs\agent-ui-launcher.log`.

### Agent-ui

- Served by agent at `http://127.0.0.1:<AGENT_LOCAL_PORT>/v1/ui/`.
- Launcher (`poll-open.mjs` + `session-tasks.mjs`) starts once per interactive logon from All Users Startup. Single-instance pipes prevent a second pair if install also ran `start-hidden.ps1`. Window-raise PowerShell runs only when there is pending UI work (and once more to release TOPMOST); idle 2s polls do not spawn PowerShell. Title-match PowerShell is not repeated while the tracked browser PID is still alive. Logon must not leave extra `powershell.exe` (no CIM in `start-hidden.ps1`).
- `session-tasks.mjs` (started from `start-hidden.ps1`) applies HKCU writes for Injecto `registry_set` steps via `reg.exe`.

## Communication model

**Who initiates:** the agent. Control-plane never connects inbound.

| Flow | Protocol | Auth |
|------|----------|------|
| App → agent | HTTP loopback JSON | **No bearer check in code.** `AGENT_LOCAL_TOKEN` is documented in `.env.example` but not read by `agent-service` config. |
| agent-ui → agent | HTTP loopback | Optional `AGENT_UI_BEARER_TOKEN`; loopback required. |
| Agent → control-plane | HTTP or HTTPS | Enroll: `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN`. After enroll: rotating `control_token` (TTL 900s, rotate 120s before expiry). |
| Operator → control-plane | HTTPS/HTTP | Auth-service (`AUTH_SERVICE_BASE_URL`) **or** Cognito **or** bearer `CONTROL_PLANE_UI_TOKEN`. Debug routes require `CONTROL_PLANE_DEBUG_TOKEN` (no default; unset → 404). |
| Injecto control (stat) → control-plane | HTTP(S) | `CONTROL_PLANE_INTEGRATION_TOKEN` Bearer. Accepted even when auth-service is on. Injecto UI talks to stat only. Stat and infra **may use different Cognito pools** ([ADR-015](decisions/ADR-015-injecto-stat-separate-idp.md)). Lab origin `http://vtest.tgirb.com`; production `https://infra.virtualott.com`. Contract: [`control-plane/docs/stat-integration-api.md`](../control-plane/docs/stat-integration-api.md). |
| Operator → s3-files | HTTPS/HTTP | Direct to `:8091`, or via control-plane proxy of `/api/v1/files*` (`S3_FILES_ORIGIN`). Auth-service cookies **or** bearer `S3_FILES_UI_TOKEN`. Admin roles may upload/delete. |

### Agent → control-plane

Push:

- `POST /api/v1/agents/enroll`
- `POST /api/v1/agents/{agent_id}/heartbeat` every `CONTROL_PLANE_PUSH_MS` (default 5s) — inventory, host_facts, host_status. The response may include `sleep`. During a Windows sleep the same call continues with `sleeping: true` and only CPU, memory, and uptime.
- `POST /api/v1/agents/{agent_id}/sleep-check` — confirm or extend a window without inventory. Wake also arrives on the next heartbeat.
- Job `state` / `logs` / `progress` / `result`
- Optional `POST .../logs/upload` when `LOG_UPLOAD_MODE=control_plane`

Pull (poll):

- `GET /api/v1/agents/{agent_id}/assignments` every `PACKAGE_COMMAND_JOB_POLL_MS` (default 15s)
- Separate cancel poll `CANCEL_POLL_MS` (default 2s) — not gated by the in-flight job flag
- Artifact downloads (command bundles, installator `s3_tree` objects) with agent control token

Heartbeat responses may include a rotated `control_token` and `sleep`. Assignments include `pending_jobs`, `deferred_jobs`, `cancelled_job_ids`, and `active_job_pids` (orphan reconciliation). During an active sleep window, `pending_jobs` is empty.

Contract details: [`control-plane/docs/agent-api.md`](../control-plane/docs/agent-api.md). Operator install integration (packages, `POST /jobs`, job status/log): [`control-plane/docs/stat-integration-api.md`](../control-plane/docs/stat-integration-api.md). Heartbeat field list: [`agent-service/docs/heartbeat-payload.md`](../agent-service/docs/heartbeat-payload.md).

### Quiet Mode

Quiet Mode is for Windows injectors. The portal page is Quiet Mode: weekly UTC Quiet Hours, Enable Quiet Mode Now, and Disable Quiet Mode. The agent contract field remains `sleep`. The agent process and the loopback app API stay up. During the window it keeps a cheap heartbeat (Node CPU, memory, uptime) and stops log upload, job polls, PM2 `jlist`, process discovery, and Windows disk probes. Control-plane does not replace frozen disk, network, or host facts on that heartbeat. The agent persists `shared/sleep-window.json` and wakes on a local timer aligned to control-plane `server_time` if the control-plane is down. Entry waits if a job is `downloading`, `running`, or `awaiting_user`. After the window, queued jobs are delivered as for any host that came back. Linux agents ignore `sleep`. See [ADR-018](decisions/ADR-018-agent-sleep-windows.md).

## Identity

`agent_id` resolution in `agent-service/src/server.js`:

1. `AGENT_ID` env if set
2. EC2 IMDSv2 instance-id (then public IPv4)
3. `os.hostname()`

`public_key_fingerprint` is sent as `null`. There is **no** locally generated key pair.

Service instance key: `(agent_id, service_type, instance_key)` (instance_key compared case-insensitively on the server). The agent may derive a host-local `instance_id`; it is not a primary UI identifier.

## Data flow

### Inventory

Three writers merge into one local map, then push on heartbeat:

1. **App self-register** — `@tgitech/app-agent-client` → `POST /v1/app/register|heartbeat|unregister`
2. **PM2 discovery** — on by default (`PM2_DISCOVERY_ENABLED`, excludes `infra-agent-service`)
3. **Process-scan rules** — optional `PROCESS_DISCOVERY_ENABLED` + JSON rules (`process_name`, `executable_path_contains`)

Control-plane stores the latest snapshot on the agent record. Portal host list items include derived `internal_ip` / `public_ip` (from heartbeat `network.interfaces` / `network.ec2`, and for NAT'd arena hosts from the heartbeat source address). Those fields are optional Hosts columns (Public IP / Internal IP), not shown in the Host column.

Service lifecycle:

| Status | Meaning |
|--------|---------|
| `live` | Present in latest heartbeat |
| `missing` | Absent; within `CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS` (default 90s) |
| `dead` | Missing longer than dead timeout; later cleaned up (`CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS`, default 10 min) |

Host `agent_status` is `live` vs `dead` by heartbeat freshness (same 90s default). During an acknowledged Windows sleep with a fresh keepalive it is `sleeping`, and the service snapshot is frozen. If those heartbeats stop, the host is `dead`.

Tags are flat key/value objects (not a tag table). Environment/product can arrive from app tags, `AGENT_TAG_*`, EC2 tags, operator PUTs — precedence is implemented in more than one place and is **not fully consistent**. See [ADR-004](decisions/ADR-004-json-state-store.md) for store shape; tag-resolver cleanup is a roadmap item.

### Logs

Agent tails `log_targets` of kind `file_glob`. `kind: stdout` is not collected.

- `LOG_UPLOAD_MODE=s3` — agent PutObject (needs AWS creds / instance role)
- `LOG_UPLOAD_MODE=control_plane` — agent posts to CP; CP writes S3 (on-prem hosts with no AWS)

On SIGTERM/SIGINT the agent stops the upload interval, waits for an in-flight tick if any, then runs one extra tick (capped at ~20s) so ASG scale-in can still push the last file snapshots.

Operators can force a tick via package `log-upload`: `curl http://127.0.0.1:42873/v1/debug/log-upload`. That GET clears the skip cache and runs one exclusive tick, then returns status JSON. Does not re-read `.env` (a process restart is still required for `LOG_UPLOAD_*` changes).

Object key layout: `lib/logs-s3.js` → `{prefix}/{agentId}/{serviceType}/{instanceKeyHash}/{relativePath}`. Nested glob matches keep folder segments (e.g. `log/<jobUUID>/General-date.log`). Flat files stay a single basename, same as before.

Portal log viewer reads the same bucket (`CONTROL_PLANE_LOGS_S3_*`).

### Jobs

Types implemented:

- `package_command` — download zip (or equivalent), extract, spawn `.exe`/`.bat`/`.cmd`/scripts with cwd = package root
- `injecto_recipe` — ordered `steps[]` (`package_command`, `registry_set`, `s3_tree` downloads); one Windows approval for the recipe
- `pm2_service_action`
- `service_config_update`

**One in-flight job per agent process.** See [ADR-009](decisions/ADR-009-single-in-flight-job.md). `POST /api/v1/jobs` with several `agent_ids` creates **one job document per host** (shared `batch_id` for display). Status, logs, and assignments are not shared across hosts. See [ADR-014](decisions/ADR-014-one-job-per-host.md).

Windows: if `policy.require_user_approval`, wait on agent-ui (`awaiting_user`). Linux skips the UI gate. `user_approval_auto_accept_on_timeout` defaults **true** (`!== false` in code). Portal Jobs and Host → Job History show a live countdown on the `AWAITING_USER` badge (API `approval_wait`, or client-side from `policy` + first `awaiting_user` event). See [ADR-006](decisions/ADR-006-operator-gate-and-auto-accept.md).

Defer: agent POSTs `/api/v1/jobs/{id}/defer` → status stays `queued` with `retry_after` (not a terminal `deferred`). `POST .../run-now` clears the snooze (portal operator or owning agent).

Cancel: `POST /api/v1/jobs/{id}/cancel`

- `queued` / `awaiting_user` → terminal `cancelled` immediately
- `downloading` / `running` → `cancel_requested_at`; agent must kill the process and POST result

Approval waiters are **RAM-only** in `localUiBridge.js`. Agent restart during `awaiting_user` can leave the job off the assignment queue with no waiter — and single-in-flight then blocks later jobs. Operator cancel of `awaiting_user` was added to unwedge that case from the portal.

Package catalog: disk `commands/` (`CONTROL_PLANE_COMMANDS_DIR`) or S3 (`CONTROL_PLANE_COMMANDS_S3_*`), platform trees `win/` and `AL2023/` only (not product folders). Optional `commands.json` schema: [`docs/schemas/commands.manifest.schema.json`](schemas/commands.manifest.schema.json). Package-level `display_name`, `description`, and `tags` are virtual UI folders (a zip may list several tags, including nested paths such as `jobber/utils`). Portal Queue package job is folder → package card → command; it does not hide packages by `host_type`. Operator lookup: `GET /api/v1/hosts/lookup` (hostname / EC2 id / MAC / IP). Injecto zip filter: `GET /api/v1/packages?audience=injecto` (alias of `tag=injecto` prefix, plus `package_key` prefix `injecto-`). Integrator contract: [`control-plane/docs/stat-integration-api.md`](../control-plane/docs/stat-integration-api.md). See [ADR-017](decisions/ADR-017-catalog-tags-virtual-folders.md).

Injecto versions/models: live S3 listed and proxied by control-plane (`installator-data/versions/`, `tgi-prod-models/models/`). Agent uses `s3_tree` (manifest + per-file GET). Zip packages are sha256-checked; the `s3_tree` path checks size (etag on the manifest is not used as an integrity check today).

Script Maker Download can also pick one file or one folder from the operator catalog locations (Agent installer, Install packages, installator, Models — not Logs). The portal lists them through the s3-files proxy. The host still fetches bytes from control-plane: `GET /api/v1/agents/{id}/catalog/manifest` and `.../catalog/objects` with the agent control token (`s3_tree`, nested relative paths allowed). A commands zip that is already an install package is delivered as that package zip instead, so Run can start a catalog entry. The location root itself is not a valid pick. Nested folders need agent-service **2.1.6**; a flat file still lands on 2.1.5.

## Deployment topology

| Piece | Where | How |
|-------|--------|-----|
| Control-plane | Dedicated Linux EC2 (`PLANE_INSTANCE_ID`), `/opt/control-plane` | Manual GHA **Deploy control-plane** → S3 → SSM → PM2 `infra-control-plane`. Deploy upserts `S3_FILES_ORIGIN=http://127.0.0.1:8091` in `shared/.env`. Production public origin: **ALB** `infra-virtualott-alb` → instance HTTP **:3000**; `https://infra.virtualott.com` ([ADR-016](decisions/ADR-016-prod-alb-https.md)). Lab remains `http://vtest.tgirb.com`. |
| s3-files | Same EC2 as control-plane, `/opt/s3-files` | Manual GHA **Deploy s3-files** → S3 → SSM → PM2 `infra-s3-files`. Own tarball; first deploy seeds `shared/.env` from `s3-files/env.default`. Local PM2: `s3-files/ecosystem.config.cjs`. |
| Agent | Linux `/opt/infra-agent` and Windows `C:\infra-agent` | Push `deploy-*` or workflow_dispatch → S3 → SSM split by `PlatformDetails` → PM2 `infra-agent-service` |
| Artifacts | `s3://deployment-storage-988025273188-us-east-1-an` | Prefixes `infra-agent-platform/<env>/<version>/`, `control-plane/<env>/<version>/`, `control-plane/<env>/s3-files/<version>/` |
| Region / account | `us-east-1`, account `988025273188` | OIDC role `AWS_ROLE_TO_ASSUME` |

Agent CI tarball is **agent-service only** (not agent-ui, not control-plane). s3-files has its own tarball (`s3-files/` only). Windows agent-ui is installed via `commands/agent-service.zip` (`install-windows`) or manually from `agent-ui/launcher/`. That Windows zip vendors production `node_modules` (built by `packages/agent-service/build.ps1`); `install-windows` does not run `npm ci`. Linux `install-linux` still runs `npm ci` on the host. Augmentor Jobber on injecto hosts is `commands/win/augmentor-jobber.zip` (`augmentor-jobber/install`, `augmentor-jobber/sqs-stage`, `augmentor-jobber/sqs-prod`) → `C:\jobber` (`current` / `releases` / `shared`; `current\.env` symlink to `shared\.env`; last 5 releases). Install also stops/deletes leftover PM2 apps from the previous `C:\ProgramData\jobber` layout (typically `jobber-clips`). SQS switch commands comment/uncomment `JOBS_SQS_URL` in `shared\.env` (stage vs prod queue) and restart PM2 `augmentor-jobber`. Package `control-plane-url` flips agent `CONTROL_PLANE_BASE_URL` between lab `http://vtest.tgirb.com` and prod `https://infra.virtualott.com` (detached PM2 restart). When agents can reach the plane only through a proxy, set `CONTROL_PLANE_AGENT_API_BASE_URL` on the plane (for example `https://www.virtualott.com/infra`). Assignment artifact URLs are rewritten onto that base before the agent polls them; the portal may still be opened at `https://infra.virtualott.com`. Unset leaves the portal origin in the job.

Operational runbook: [`deploy/README.md`](../deploy/README.md).

Alternate non-CI installers (systemd / NSSM) are not the production path.

## Security boundaries

- Hosts trust control-plane via shared bootstrap secret, then rotating opaque control tokens scoped to `agent_id`.
- Control-plane trusts agents only with a valid control token for that `agent_id`.
- Portal: auth-service product RBAC, or Cognito group `COGNITO_ADMIN_GROUP` (code default **`control-plane`**, not `ADMIN`), or legacy bearer.
- `s3-files`: same auth-service users; mutating verbs require admin roles. Object keys must stay under the selected root prefix (Agent installer / commands / installator / models / logs). Bytes are proxied by the service (no pre-signed URLs). This does not change ADR-003 (arena hosts still never get pre-signed artifact URLs).
- Agent local API is intended loopback-only (`AGENT_LOCAL_BIND` default `127.0.0.1`). App endpoints are unauthenticated on that bind.
- Debug APIs disabled unless `CONTROL_PLANE_DEBUG_TOKEN` is set.
- Browser CORS for operator APIs. Default allowlist `localhost,*.virtualott.com` (`CONTROL_PLANE_CORS_ORIGINS`). Empty disables CORS. No `Access-Control-Allow-Credentials`. `file://` (`Origin: null`) is not allowed unless listed as `null`.
- Package path safety: reject `..` / absolute entry paths; zip-slip protection on extract.
- IAM: instance profiles need `AmazonSSMManagedInstanceCore` + S3 read on the deploy bucket. The control-plane host also needs List/Get (and Put for Script Maker) on `infra-agent-platform-packages` plus installator/models/logs as in [`control-plane/docs/ops-checklist.md`](../control-plane/docs/ops-checklist.md) and [`deploy/README.md`](../deploy/README.md).
- Production TLS terminates on ALB (`*.virtualott.com` ACM). Instance port 3000 is allowed from the ALB security group, not from the internet.

## Observability

- `GET /health` on agent, control-plane, and s3-files.
- Agent loopback debug: `/v1/debug/inventory`, `/control-plane`, `/log-upload` (GET/POST: force tick + status), `/heartbeat-payload`.
- Control-plane debug (token): `/api/v1/debug/jobs`, `/hosts`, `/memory`.
- Portal: Hosts / Services / Jobs / Logs / Alerts / Quiet Mode.
- Metric episodes from host CPU/memory (defaults 90% / 95%, two consecutive samples). **No external notify.**
- PM2 logs under install-root `shared/logs/`. Optional upload of agent console as a synthetic service.
- Request log: `CONTROL_PLANE_API_LOG` (heartbeats off by default).

## Failure modes and recovery

| Failure | Behavior |
|---------|----------|
| Agent offline | Host goes `dead` after heartbeat timeout; jobs stay `queued` until the agent returns (or operator cancels). |
| Host sleep window | Windows agent stays up and sends a cheap keepalive. Portal shows `sleeping` while that heartbeat is fresh, otherwise `dead`. Queued jobs wait until the window ends or an operator wakes the host, then run. Control-plane down during the window: the agent keeps the local `until`. |
| Control-plane offline | Agent retries enroll/heartbeat/job posts; local apps keep talking to the agent (must not block the host app if CP is down). |
| Network blip mid-download | `PACKAGE_DOWNLOAD_MAX_ATTEMPTS` (default 5) with backoff. No Range/resume on zip catalog path today. |
| Operator defer | Requeue with `retry_after`; not terminal. |
| Operator cancel before spawn | Immediate `cancelled`. |
| Cancel after download/run started | Agent poll sees `cancelled_job_ids` and kills the process tree when it can. |
| Agent restart during approval | Waiter is lost (RAM). Portal cancel of `awaiting_user` can unwedge. Durable CP-side approval is not built. |
| User rejects | Terminal `user_rejected`. |
| Half-applied recipe | Stop on first failed step; no automatic re-run. |
| Two control-plane processes | Whole-file JSON store: last writer wins. Single-process only. |

## Known architectural constraints

- JSON store + synchronous pretty-printed flush will not scale to the 50–200 host target without a different persistence model (SQLite is planned, not implemented).
- `server.js` is a large hand-rolled router; Express is already a dependency (auth integration) but is not the main API router.
- Injecto facts and portal columns are hardcoded in a “generic” host model.
- Seven-ish artifact delivery paths (disk catalog, platform subdirs, S3 catalog, installator versions, models, `s3_tree`, fixtures) have not been unified.
- Desired tags / templates / config snapshots described in older design docs are **stubs or absent**. `desired_tags_revision` is hardcoded `0`.
- No OS interactive-session detection (`quser` / WTS) despite older architecture text.

## Related ADRs

See [`docs/decisions/README.md`](decisions/README.md).
