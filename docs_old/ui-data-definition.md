# Infra Agent Platform — UI Data Definition (Iteration 1)

This document describes **what the platform does**, **what data exists**, and **what the control-plane UI can display**. It is intended as input for a UI/product definition — not as API documentation (see `control-plane/docs/agent-api.md` for that).

---

## 1. Project idea

### Problem

Operations teams need visibility into **which services run on which hosts**, across AWS and on-prem machines that can only make **outbound** connections. Traditional agentless monitoring is insufficient when apps must self-report install paths, config locations, and log files.

### Solution

**Infra Agent Platform** is a lightweight control plane for:

| Capability | Status |
|------------|--------|
| Host + service inventory (live registry) | **Implemented** |
| Tag-based grouping (environment, product, role, …) | **Implemented** |
| Log file collection and viewing | **Implemented** |
| Operator metadata (groups, links) | **Implemented** |
| Package/command jobs on hosts | **Partial** |
| Config file snapshots | **Planned** |
| Windows user-approval for disruptive jobs | **Partial** |

### Mental model

```
┌─────────────────┐     localhost HTTP      ┌─────────────────┐     outbound HTTPS     ┌─────────────────┐
│  Your app       │ ── register/heartbeat ─▶│  agent-service  │ ── enroll/heartbeat ─▶│  control-plane  │
│  (+ app-agent-  │                         │  (one per host) │                         │  + Web UI       │
│   client)       │                         │                 │                         │                 │
└─────────────────┘                         └─────────────────┘                         └─────────────────┘
                                                      │
                                                      ▼
                                            log upload → S3 or CP proxy
```

- **One host** = one `agent-service` instance with a stable `agent_id`.
- **One service instance** = one running application identified by `(service_type, instance_key)` on that host.
- A host can run **many** service instances (e.g. two `RenderBox` processes + one `Syncer`).
- The control plane is the **source of truth** for inventory, operator tags, and job history.
- Hosts never accept inbound connections from the control plane.

### Primary UI audience

Operators who need to answer:

- Which hosts are alive and what runs on them?
- Which services belong to `prod` vs `staging`?
- Where are configs and logs for a given service?
- Can I trigger a package job or inspect recent log uploads?

---

## 2. Core identifiers

| Identifier | Scope | Definition | Example |
|------------|-------|------------|---------|
| `agent_id` | Host | Stable host identity. From `AGENT_ID` env, EC2 instance-id, or hostname. | `i-0abc123`, `WIN-DEV-01` |
| `service_type` | Service | App-defined type string (enum-like). | `RenderBox`, `api.dtcadserver.com` |
| `instance_key` | Service | App-defined per-host instance id (often install path). | `C:\RBJobber` |
| `instance_id` | Service | Derived hash: `sha256(service_type + NUL + lowercase(instance_key))` → `{type}:{12 hex}`. Agent-local only; **not exposed in main UI APIs today**. | `RenderBox:a1b2c3d4e5f6` |

**Composite service key (server-side):** `(agent_id, service_type, instance_key)` — case-insensitive on `instance_key`.

---

## 3. Data collection — `agent-service`

The agent collects data from two sources and pushes it to the control plane every ~5 seconds.

### 3.1 Application self-registration

Apps embed `@tgitech/app-agent-client` and call the local agent API at `http://127.0.0.1:42873`.

| Endpoint | Purpose |
|----------|---------|
| `POST /v1/app/register` | First registration; starts lease |
| `POST /v1/app/heartbeat` | Refresh lease; update fields |
| `POST /v1/app/unregister` | Remove from local inventory |

**Registration / heartbeat payload (app → agent):**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `service_type` | string | yes | Service type identifier |
| `instance_key` | string | yes | Stable instance id on this host |
| `pid` | number | no | OS process id |
| `version` | string | no | App version |
| `install_root` | string | no | Install directory |
| `config_roots` | string[] | no | Config search roots |
| `config_files` | string[] | no | Explicit config file paths |
| `log_targets` | object[] | no | See [Log target](#log-target) |
| `tags` | object | no | Key/value labels — **environment lives here** |
| `group` | object | no | `{ product?, client? }` or discovery metadata |
| `links` | object[] | no | `{ label, url }` quick links |
| `counters` | object | no | Arbitrary metrics bag |
| `health` | object | no | `{ status, reason?, observed_at? }` |
| `safe_config` | object | no | Redacted config key-values safe to display |
| `started_at` | ISO string | no | Process start time |
| `displayName` | string | no | Human label (kept in agent meta; not in CP UI today) |
| `discovery` | object | no | How instance was found: `{ source, method, by, pm2_name?, executable?, cwd?, … }` |
| `shared_pid` | boolean | no | Same OS PID reported by another live row on this host |

### 3.2 Process discovery (optional)

When `PROCESS_DISCOVERY_ENABLED=true`, the agent scans Windows processes and auto-registers matching rules from a JSON config.

Rule match fields: `process_name`, `executable_path_contains`.

Synthetic fields added by discovery:

| Field | Example value |
|-------|----------------|
| `tags.discovery_mode` | `"process_scan"` |
| `group.rule_id` | rule id from config |
| `group.strategy` | `"process_scan_rule"` |
| `discovery.source` | `"process_scan"` |
| `discovery.by` | `"agent-service"` |
| `discovery.method` | `"win32_process_scan"` |
| `discovery.executable` | full path to matched exe |
| `install_root` | dirname of executable |

### 3.3 Host facts (agent → control plane)

Collected on enroll and every heartbeat push.

| Field | Type | Description |
|-------|------|-------------|
| `commands_platform` | `"win"` \| `"AL2023"` | OS command package family |
| `os_family` | `"windows"` \| `"linux"` | OS family |
| `os` | string | `process.platform` (`win32`, `linux`, …) |
| `arch` | string | `process.arch` |
| `hostname` | string | `os.hostname()` |

> **Note:** Architecture docs mention future `aws: { instance_id, region, asg_name, ami_id }` — not collected today (only `agent_id` may come from EC2 metadata).

### 3.4 Host status (agent → control plane)

Sent inside heartbeat as `host_status`:

| Field | Type | Description |
|-------|------|-------------|
| `health.status` | string | Agent self-health (typically `"ok"`) |
| `uptime_seconds` | number | Agent process uptime |
| `system` | object | CPU / memory / disk (`cpu_percent`, `memory`, `disk`) |
| `log_upload` | object | See [Log upload status](#log-upload-status) |

Control plane derives **lifetime peaks** (`metrics_peaks`) and a **metric episode ring** (`metric_events`, last 50 or 72h) from `host_status.system` plus inventory `process_metrics` / `counters`. Episodes open after 2 consecutive samples above threshold (defaults: CPU ≥90%, memory ≥95%; override with `CONTROL_PLANE_METRIC_CPU_THRESHOLD` / `CONTROL_PLANE_METRIC_MEM_THRESHOLD`) and power `GET /api/v1/alerts` and the portal Alerts page.

### 3.5 Heartbeat inventory push

`POST /api/v1/agents/{agent_id}/heartbeat` — `service_instances[]` per live local record:

| Field | Sent by agent | Stored by control plane |
|-------|---------------|-------------------------|
| `service_type`, `instance_key` | ✓ | ✓ |
| `version`, `pid` | ✓ | ✓ |
| `tags`, `group`, `links` | ✓ | ✓ |
| `install_root`, `config_roots`, `config_files` | ✓ | ✓ |
| `log_targets`, `safe_config` | ✓ | ✓ |
| `discovery`, `shared_pid` | ✓ | ✓ |
| `counters`, `health`, `last_started_at`, `process_metrics` | ✓ | ✓ |

### 3.6 Shared type definitions

#### Log target

```json
{ "kind": "file_glob", "value": "C:/app/logs/*.log" }
```

- String shorthand `"C:/app/logs/*"` is normalized to `file_glob`.
- `kind: "stdout"` is documented but **not collected** by the log uploader today.

#### Log upload status

On `host_status.log_upload`:

| Field | Type | Description |
|-------|------|-------------|
| `mode` | `"s3"` \| `"control_plane"` | Upload path |
| `last_error` | string \| null | Last upload error message |
| `last_run` | object | See below |

`last_run` object:

| Field | Type | Description |
|-------|------|-------------|
| `at` | ISO string | Run timestamp |
| `ms` | number | Duration |
| `uploaded` | number | Files uploaded this run |
| `skipped` | number | Unchanged files skipped |
| `unreadable` | number | Files that could not be read |
| `errors` | array | `{ service_type, instance_key, file?, phase?, message }[]` |

---

## 4. Persistence — control plane store

Not a relational DB. In-memory `Store` flushed to `data/control-plane-state.json`.

### 4.1 Agent record (internal)

| Field | Type | Source | Visible in UI |
|-------|------|--------|---------------|
| `agent_id` | string | enroll | ✓ |
| `host_facts` | object | agent heartbeat | ✓ (derived) |
| `host_status` | object | agent heartbeat | ✓ (partial) |
| `tags` | object | **operator** `PUT /agents/{id}/tags` | ✓ |
| `service_instances` | array | agent heartbeat + operator edits | ✓ |
| `last_seen_at` | ISO string | server | ✓ |
| `log_upload_events` | array | derived from heartbeat | host activity modal |
| `control_token*` | — | server auth | ✗ |

### 4.2 Service instance record (internal)

| Field | Type | Source | In `services/list` |
|-------|------|--------|----------------------|
| `service_type` | string | agent | ✓ (as `service`) |
| `instance_key` | string | agent | ✓ |
| `version` | string | agent | hosts view only |
| `pid` | number \| null | agent | ✓ |
| `tags` | object | agent + operator | ✓ |
| `group` | `{ product?, client? }` | agent + operator | ✓ |
| `links` | `{ label, url }[]` | agent + operator | ✓ |
| `install_root` | string \| null | agent | ✓ (config modal) |
| `config_roots` | string[] | agent | ✓ (config modal) |
| `config_files` | string[] | agent | ✓ (config modal) |
| `log_targets` | object[] | agent | ✓ (config modal) |
| `safe_config` | object | agent | ✓ (config modal) |
| `first_seen_at` | ISO string | server | ✗ |
| `last_seen_at` | ISO string | server | ✓ (as `heartbeat`) |
| `missing_since_at` | ISO string \| null | server | hosts nested view |
| `status` | enum | server-computed | ✓ |

### 4.3 Service status lifecycle

| Status | Meaning |
|--------|---------|
| `live` | Present in latest agent heartbeat |
| `missing` | Absent from heartbeat; within dead timeout (default **90s**) |
| `dead` | Missing longer than dead timeout; eligible for delete |

Agent host status (`agent_status` in UI):

| Value | Rule |
|-------|------|
| `live` / health status | Host heartbeat fresh (< 90s) and `host_status.health.status` if set |
| `dead` | No host heartbeat within dead timeout |

---

## 5. Tag and grouping model

Tags are **flat key/value objects**, not a normalized tag table.

### Common tag keys

| Key | Typical source | Used for |
|-----|----------------|----------|
| `environment` | app, process-discovery rule, or operator host tag | Environment view, filters |
| `product` | app or rule | Product filter |
| `role` | app or rule | Display |
| `name` | app or rule | Display name |
| `client` | app or rule | Often mirrored in `group.client` |
| `discovery_mode` | process discovery / pm2 / heartbeat | `"process_scan"` \| `"pm2"` \| `"app_register"` |
| `integration` | pm2 correlation | `"pm2_only"` \| `"agent_integrated"` \| `"process_scan"` |
| `pm2_name` | pm2 discovery | PM2 process name |

### Resolution rules (UI + server)

**Environment** (service row):

```
environment = host_facts.config_tags.AGENT_TAG_ENVIRONMENT
           OR service.tags.environment
           OR EC2 tag environment (host_facts.network.ec2.tags.environment)
           OR host_facts.config_tags.ENVIRONMENT
           OR "unassigned"
```

`AGENT_TAG_ENVIRONMENT` is the inventory/service label. `ENVIRONMENT` is the general Node/runtime knob and is only a fallback.
**Product** (filter only):

```
product = service.tags.product
       OR host.tags.product
       OR "unassigned"
```

**Groups** (separate from tags):

```
group.product  — business product line
group.client   — customer / tenant
```

Operator can edit `group` and `links` via UI; tags on host and service via API.

---

## 6. UI data delivery — REST APIs

The MVP UI polls every **15 seconds**. Auth: Cognito cookies or `CONTROL_PLANE_UI_TOKEN` bearer.

### 6.1 Primary read endpoints

| Endpoint | Response | Used by tab |
|----------|----------|-------------|
| `GET /api/v1/hosts/summary` | `{ hosts[], server_time }` | **Hosts** |
| `GET /api/v1/services/list` | `{ services[], server_time }` | **Services**, **Environment** |
| `GET /api/v1/environments/list` | `{ services[] with environment, server_time }` | Available but **UI derives env client-side** |

### 6.2 Host summary row — `hosts[]`

What each host object contains for display:

| Field | Type | UI column / usage |
|-------|------|-------------------|
| `agent_id` | string | Host |
| `agent_status` | `"live"` \| `"dead"` \| health string | Agent Status badge |
| `commands_platform` | string | OS column |
| `os_family` | string | OS column |
| `tags` | object | Tags; env/product filter input |
| `host_type` | `"injecto"` \| `"general"` | Host type filter (derived from injecto facts: `present` or `injecto_version` → injecto; else general). Not a product. |
| `injecto` | object \| null | Injecto inventory summary when collected |
| `services` | nested array | Services column (type, key, pid, status, hb, tags) |
| `status_counters` | `{ live, missing, dead }` | Status + Count columns |
| `service_count` | number | Count denominator |
| `log_upload_status` | object | Log Upload column |
| `last_seen_at` | ISO string | Last Seen |
| `host_facts` | object | Not shown directly |
| `summary` | string | Debug / search string |
| `services_short` | string[] | Compact name list |

**Nested service (inside host):**

| Field | Shown in hosts tab |
|-------|-------------------|
| `service_type`, `instance_key`, `pid` | ✓ |
| `version` | available, not in column |
| `tags`, `status`, `last_seen_at` | ✓ |
| `group`, `links` | available, not in column |

### 6.3 Service list row — `services[]`

Flat denormalized row — one per service instance across all hosts:

| Field | Type | UI column |
|-------|------|-----------|
| `host` | string (= `agent_id`) | Host |
| `host_tags` | object | Filter only (not a column) |
| `service` | string (= `service_type`) | Service |
| `instance_key` | string | Part of Service display |
| `pid` | number \| null | PID |
| `tags` | object | Tags |
| `group` | object | Groups (`product=…, client=…`) |
| `links` | array | Links (clickable) |
| `status` | enum | Status badge |
| `heartbeat` | ISO string | Heartbeat |
| `install_root` | string | Config modal |
| `config_roots` | string[] | Config modal |
| `config_files` | string[] | Config modal |
| `log_targets` | object[] | Config modal |
| `safe_config` | object | Config modal |

### 6.4 Environment view row

Same as service list row **plus**:

| Field | Type | Rule |
|-------|------|------|
| `environment` | string | Resolved per [Resolution rules](#resolution-rules-ui--server) |

Built client-side from `services/list` today (equivalent to `environments/list`).

### 6.5 Global filters (UI state)

| Filter | Storage | Behavior |
|--------|---------|----------|
| Environment chips | `localStorage` | Single-click = one env; Ctrl/Cmd+click = multi-select |
| Product chips | `localStorage` | Same pattern |
| Host type chips | Hosts toolbar / view filters | Hosts page only (next to search/status): `injecto` \| `general` from `host_type` |
| "all" | default | Empty selection = show all |

Environment and Product apply on Hosts and Services. Host type lives on the Hosts toolbar only (not the global header).

---

## 7. View definitions (current MVP)

### 7.1 Hosts tab

**Question answered:** What hosts exist, are they alive, what services run on them, is log upload working?

| Column | Data source |
|--------|-------------|
| Host | `agent_id` |
| Agent Status | `agent_status` |
| OS | `commands_platform` + `os_family` |
| Tags | `tags` (host-level) |
| Services | nested `services[]` |
| Status | `status_counters` text |
| Count | `(live+missing) / service_count` |
| Log Upload | `log_upload_status` summary + Details button |
| Last Seen | `last_seen_at` |
| Package job | action (uses `commands_platform`, `os_family`) |
| Invalidate | delete host action |

**Host activity modal** (secondary): jobs list, log upload event history via `GET /api/v1/log-text?type=host_events&agent_id=…`.

### 7.2 Services tab

**Question answered:** Flat inventory of every service instance with metadata and actions.

| Column | Data |
|--------|------|
| Service | `service(instance_key)` |
| Host | `host` |
| PID | `pid` |
| Tags | `tags` |
| Groups | `group.product`, `group.client` |
| Links | `links[]` |
| Status | `status` |
| Heartbeat | `heartbeat` |
| Logs | opens log viewer |
| Config | opens config modal |
| Edit | groups + links modal |
| Delete | only when `status === "dead"` |

**Config modal fields:** `install_root`, `config_roots`, `config_files`, `log_targets`, `safe_config`.

### 7.3 Environment tab

**Question answered:** Same as Services, grouped/filtered by resolved `environment`.

Extra leading column: **Environment**.

Uses identical row actions as Services tab.

---

## 8. Operator mutations (UI → API)

| Action | Method | Body |
|--------|--------|------|
| Set host tags | `PUT /api/v1/agents/{id}/tags` | `{ tags: { environment: "prod", … } }` |
| Set service tags | `PUT /api/v1/agents/{id}/services/tags` | `{ service_type, instance_key, tags }` |
| Set group + links | `PUT /api/v1/agents/{id}/services/metadata` | `{ service_type, instance_key, group, links }` |
| Delete dead service | `DELETE /api/v1/agents/{id}/services?service_type=&instance_key=` | — |
| Delete host | `DELETE /api/v1/agents/{id}` | — |

---

## 9. Related data (secondary UI surfaces)

Not part of the three main inventory tabs but available for richer UI.

### 9.1 Log viewer (`/log-viewer`)

| Endpoint | Purpose |
|----------|---------|
| `GET /api/v1/agents/{id}/services/log-files` | List uploaded log files |
| `GET /api/v1/agents/{id}/services/logs` | Fetch log content from S3 |

Context enriched from `services/list` (host, service, instance_key, install_root).

### 9.2 Jobs

| Endpoint | Purpose |
|----------|---------|
| `GET /api/v1/ui/agents/{id}/jobs` | Job history per host |
| Job creation APIs | Package command queue from Hosts tab |

Job telemetry from agent: states `awaiting_user`, `downloading`, `running`, `succeeded`, `failed`, `user_rejected`, `deferred` + stdout/stderr streams.

### 9.3 Auth

| Endpoint | Purpose |
|----------|---------|
| `GET /auth/me` | Current user display name |

---

## 10. Example data (end-to-end)

### App registers (via app-agent-client)

```json
{
  "service_type": "RenderBox",
  "instance_key": "C:\\RBJobber",
  "pid": 4521,
  "version": "2.3.17",
  "install_root": "C:\\RBJobber",
  "config_roots": ["C:\\RBJobber\\config"],
  "config_files": ["C:\\RBJobber\\config\\appsettings.json"],
  "log_targets": [{ "kind": "file_glob", "value": "C:\\RBJobber\\logs\\*.log" }],
  "tags": { "environment": "prod", "role": "worker", "name": "rb-main" },
  "started_at": "2026-06-24T10:00:00.000Z"
}
```

### Control plane service row (UI)

```json
{
  "host": "WIN-PROD-01",
  "host_tags": { "environment": "prod" },
  "service": "RenderBox",
  "instance_key": "C:\\RBJobber",
  "pid": 4521,
  "tags": { "environment": "prod", "role": "worker", "name": "rb-main" },
  "group": { "product": "renderbox", "client": "acme" },
  "links": [{ "label": "Dashboard", "url": "https://ops.example.com/rb" }],
  "install_root": "C:\\RBJobber",
  "config_roots": ["C:\\RBJobber\\config"],
  "config_files": ["C:\\RBJobber\\config\\appsettings.json"],
  "log_targets": [{ "kind": "file_glob", "value": "C:\\RBJobber\\logs\\*.log" }],
  "safe_config": {},
  "status": "live",
  "heartbeat": "2026-06-24T12:00:05.000Z"
}
```

### Environment row (derived)

```json
{
  "environment": "prod",
  "...": "same fields as service row"
}
```

---

## 11. Gaps and future UI considerations

Items documented in architecture but **not available in inventory APIs today**:

| Data | Agent sends | CP stores | UI can show |
|------|-------------|-----------|-------------|
| `health` per service | ✓ | ✗ | Future health column |
| `counters` per service | ✓ | ✗ | Future metrics panel |
| `last_started_at` | ✓ | ✗ | Future uptime column |
| `version` in services tab | ✓ | ✓ | Only in hosts nested view |
| `instance_id` | agent-local | ✗ | Could add for deep links |
| AWS host facts | planned | ✗ | Future host detail panel |
| Config file content snapshots | planned | ✗ | Future config diff view |
| Tag revision / desired tags | planned | stub | Future drift indicator |
| Templates per service_type | planned | ✗ | Future expected-vs-actual |

**UI rebuild opportunities (iteration 2+):**

- Use `GET /api/v1/environments/list` instead of client-side derivation.
- Surface `version`, `health`, `counters` once control plane persists them.
- Dedicated host detail page (`host_facts`, AWS metadata, all services, log upload history).
- Service detail page with tabs: Overview, Config, Logs, Jobs.
- Environment dashboard: counts by env/product/status.

---

## 12. Entity relationship diagram

```mermaid
erDiagram
  AGENT ||--o{ SERVICE_INSTANCE : reports
  AGENT {
    string agent_id PK
    object host_facts
    object host_status
    object tags
    datetime last_seen_at
  }
  SERVICE_INSTANCE {
    string service_type
    string instance_key
    string version
    number pid
    object tags
    object group
    array links
    string install_root
    array config_roots
    array config_files
    array log_targets
    object safe_config
    string status
    datetime last_seen_at
  }
```

---

## 13. Source file index

| Area | Path |
|------|------|
| Agent inventory store | `agent-service/src/store.js` |
| Agent heartbeat push | `agent-service/src/server.js` |
| Process discovery | `agent-service/src/processDiscovery.js` |
| Log upload | `agent-service/src/logUploader.js` |
| CP store + API builders | `control-plane/src/server.js` |
| MVP UI | `control-plane/public/js/ui.js`, `public/index.html` |
| Log viewer UI | `control-plane/public/js/log-viewer.js` |
| Conceptual model | `control-plane/docs/data-model.md` |
| Agent API contract | `control-plane/docs/agent-api.md` |
| Platform vision | `architecture.md` |
| Example app payload | `test-app/src/index.js` |

---

*Iteration 1 — generated from codebase analysis, June 2026.*
