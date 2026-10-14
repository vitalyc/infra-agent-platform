# Stat integration API — packages, install, job status

HTTP contract for the **Injecto control server (stat)** that forwards install commands to infra control-plane.

```text
Injecto UI  →  Injecto control (stat)  →  http://vtest.tgirb.com
               holds the token            operator API
```

The Injecto UI talks only to stat. Stat calls infra with `Authorization: Bearer <token>` on every request (no cookies). Infra and stat **may use different Cognito pools**, so an Injecto UI session is not valid on infra — that is why the token is issued for infra and given to stat. See [ADR-015](../../docs/decisions/ADR-015-injecto-stat-separate-idp.md). This is the same operator API the Operations Portal uses. Agent-to-control-plane APIs are in [`agent-api.md`](agent-api.md). System context: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

Stat can:

1. Find an Injecto host without knowing `agent_id`
2. List Injecto zip packages (`audience=injecto` / `tag=injecto`)
3. Queue a `package_command` install on that host
4. Poll job **status** and **log**

There is no separate Injecto zip tree. Injecto catalog rows are packages tagged `injecto` (or `injecto/…`), plus unrebuilt zips whose `package_key` starts with `injecto-`. Today that is `injecto-helpers` (`commands/win/injecto-helpers.zip`). Keys such as `augmentor-jobber` (`jobber`) and `agent-service` (`common`) stay out of `audience=injecto`. Stat should **lookup** a host by machine name / EC2 id / MAC / IP rather than listing the whole fleet.

## Base URL and auth

`{BASE}` is the infra control-plane origin, no trailing slash. Lab: `http://vtest.tgirb.com`. All routes below are under `/api/v1`.

Send JSON. Every route here requires **operator Bearer auth**. Cookies are for the Operations Portal browser session only — stat must not rely on them.

| Who | Header |
|-----|--------|
| Injecto control (stat) → infra | `Authorization: Bearer <CONTROL_PLANE_INTEGRATION_TOKEN>` (required) |

Set `CONTROL_PLANE_INTEGRATION_TOKEN` on infra (lab: `/opt/control-plane/shared/.env`). Unset means this caller is **not** accepted. The token is accepted **even when** `AUTH_SERVICE_BASE_URL` is set (portal humans still use auth-service; stat does not share Cognito with infra).

`CONTROL_PLANE_UI_TOKEN` is the local/no-IdP portal fallback only. When auth-service is enabled it is **not** accepted. Do not reuse the debug token.

You issue the integration token to stat. Failed auth: `401` `{ "error": "unauthorized" }`.

## CORS (browser callers)

Server-side **stat** does not need CORS. A browser (this HTML sample, or Injecto UI if it ever called infra directly) does.

On infra set `CONTROL_PLANE_CORS_ORIGINS`. Default (and lab vtest):

```bash
CONTROL_PLANE_CORS_ORIGINS=localhost,*.virtualott.com
```

- `localhost` — `http://localhost:<any-port>` and `http://127.0.0.1:<any-port>`
- `*.virtualott.com` — `https://virtualott.com` and any subdomain (`https://stat.virtualott.com`, …)

Empty string disables CORS headers. `*` reflects any Origin except `file://` (`null`). Do not open the sample as a `file://` page.

## Sequence

```text
GET  /api/v1/hosts/lookup?hostname=…&ec2_instance_id=…&mac=…&ip=…&host_type=injecto
     → ranked matches; pick agent_id

GET  /api/v1/packages?platform=win&audience=injecto
     → pick package_key (kind=zip, injecto-* only)

GET  /api/v1/packages/{package_key}/commands?agent_id={agent_id}
GET  /api/v1/packages/{package_key}/artifact-meta?agent_id={agent_id}
     → command_ref, entry_relative_path, sha256, artifact URL template

POST /api/v1/jobs
     → job_id

GET  /api/v1/ui/jobs/{job_id}   (poll until terminal)
     → status, log_text
```

The agent polls assignments (default 15s), so a queued job is not instant. One in-flight job per host. Several `agent_ids` create one job per host ([ADR-014](../../docs/decisions/ADR-014-one-job-per-host.md)).

## Live sample (one page)

[`samples/stat-integration-sample.html`](samples/stat-integration-sample.html) stands in for **stat**: paste the **infra** token, call `http://vtest.tgirb.com`, list Injecto packages, queue a job, poll `log_text`. Injecto UI must not call infra from the browser — pools can differ ([ADR-015](../../docs/decisions/ADR-015-injecto-stat-separate-idp.md)).

---

## 1. Find a host (`agent_id`)

Do not download the full host list to guess identity. Arena hostnames collide; many boxes are not EC2.

### `GET {BASE}/api/v1/hosts/lookup`

At least one of `hostname`, `ec2_instance_id`, `mac`, `ip` is required. All are optional individually.

| Query | Match |
|-------|--------|
| `hostname` | Case-insensitive exact against `agent_id`, `display_hostname`, `hostname`, EC2 tag `Name`, `network.ec2.local_hostname`, operator tag `name` |
| `ec2_instance_id` | Exact `i-…` (on-prem hosts have none; they simply do not match this field) |
| `mac` | Normalized (`:` `-` `.` stripped). Hosts that have not reported MAC cannot match |
| `ip` | Dotted IPv4 against `internal_ip`, `public_ip`, NIC addresses, EC2 private/public, or the observed heartbeat source address |
| `host_type` | Optional. Stat should send `injecto`. Also accepts `general`. |

Response `200`: `{ "matches": [ ... ], "server_time": "..." }`. Never 404/409. Empty `matches` is a miss.

Each match is a host list item plus:

| Field | Meaning |
|-------|---------|
| `match_score` | Higher first. EC2 exact +100, MAC exact +80, IP exact +70, hostname exact +40, unique hostname +10 |
| `matched_on` | Subset of `ec2_instance_id`, `mac`, `ip`, `hostname` |
| `agent_id` | Job target |
| `macs` | Canonical `aa:bb:…` from heartbeat (empty until the agent reports them) |
| `internal_ip`, `public_ip` | Derived on control-plane from NIC addresses, EC2 private/public, or the observed heartbeat source address on NAT'd arena PCs |

Tie-break: `agent_id` ascending. Stat picks. A single high-score row may be auto-selected.

Errors: `400` `{ "error": "lookup_query_required" \| "invalid_mac" \| "invalid_ip" \| "unknown_host_type" }`.

Example — portal Hosts row **Zeev1** / subtitle **DESKTOP-FC6L8U4** (Windows computer name). `Zeev1` is `agent_id`; `DESKTOP-FC6L8U4` is `display_hostname`. Either value finds the same host. This box is not EC2, so omit `ec2_instance_id`. Add `mac` if stat already has the NIC address.

```http
GET /api/v1/hosts/lookup?hostname=Zeev1&host_type=injecto
```

Same host via Windows machine name:

```http
GET /api/v1/hosts/lookup?hostname=DESKTOP-FC6L8U4&host_type=injecto
```

```json
{
  "matches": [
    {
      "agent_id": "Zeev1",
      "display_hostname": "DESKTOP-FC6L8U4",
      "host_type": "injecto",
      "commands_platform": "win",
      "os_family": "windows",
      "agent_status": "live",
      "ec2_instance_id": null,
      "macs": [],
      "internal_ip": "192.168.1.40",
      "public_ip": null,
      "injecto": {
        "present": true,
        "injecto_version": "Cudasnyk_3.0.7"
      },
      "match_score": 50,
      "matched_on": ["hostname"]
    }
  ]
}
```

`match_score` is 50 when the name is unique in the fleet (40 + 10). If two arenas both used `Zeev1`, both rows return at 40 and stat must pick.

`GET /api/v1/hosts` still lists every host (portal). Integrators should prefer lookup.

---

## 2. List Injecto packages (Windows)

Convention: Injecto zips are those tagged `injecto` (or a nested path under it) in `commands.json`. Untagged zips whose `package_key` starts with `injecto-` (case-insensitive) still match. Version-named ML zips (`1.7.0.51`) and Installator `s3_tree` versions are **not** this catalog until republished with an `injecto` tag or an `injecto-*` key. `restart-host` / `pm2-windows` stay `common`. `augmentor-jobber` is tagged `jobber`, not injecto.

`audience=injecto` is an alias for `tag=injecto` (prefix: `injecto` and `injecto/…`). Optional `?tag=jobber` selects that shelf the same way. Unknown `audience` → `400` `{ "error": "unknown_audience" }`. If both `audience` and `tag` are set they must be the same prefix or `400` `{ "error": "audience_tag_mismatch" }`. Invalid `tag` → `400` `{ "error": "invalid_tag" }`.

### `GET {BASE}/api/v1/packages?platform=win&audience=injecto`

Or `?agent_id={agent_id}&audience=injecto`. Same filter: `?tag=injecto`. Omit both for the full OS catalog (portal).

### `GET {BASE}/api/v1/packages?agent_id={agent_id}`

Platform is taken from that host’s facts (`win` on Windows).

### `GET {BASE}/api/v1/packages?platform=win`

Same catalog without a host: cross-platform `commands/*.zip` plus `commands/win/*.zip`.

Response `200` (shape):

```json
{
  "platform": "win",
  "audience": "injecto",
  "tag": "injecto",
  "packages": [
    {
      "package_key": "injecto-helpers",
      "kind": "zip",
      "platform": "win",
      "catalog_scope": "platform",
      "package_version": "2.0.0",
      "install_entries": ["rename-current.ps1", "smoke.cmd"],
      "display_name": "Injecto helpers",
      "description": "Rename or smoke-test the Injecto install folder on Windows.",
      "tags": ["injecto"]
    }
  ],
  "server_time": "2026-09-08T12:00:00.000Z"
}
```

Use packages with `"kind": "zip"`. Ignore directory-only listings (they cannot be downloaded by the agent).

`catalog_scope`:

- `cross_platform` — zip at catalog root
- `platform` — zip under `commands/win/`

### `GET {BASE}/api/v1/packages/{package_key}/commands?agent_id={agent_id}`

```json
{
  "package_key": "injecto-helpers",
  "platform": "win",
  "catalog_scope": "platform",
  "kind": "zip",
  "package_version": "2.0.0",
  "display_name": "Injecto helpers",
  "description": "Rename or smoke-test the Injecto install folder on Windows.",
  "tags": ["injecto"],
  "commands": [
    {
      "command_ref": "injecto-helpers/rename-current",
      "display_name": "Rename current Injecto install folder",
      "entry_relative_path": "rename-current.ps1",
      "disruptive": true,
      "approval_title": "Rename C:\\Injecto ?",
      "approval_description": "Stops Injecto processes and renames C:\\Injecto to a versioned backup folder."
    },
    {
      "command_ref": "injecto-helpers/smoke",
      "display_name": "Injecto helpers smoke (echo)",
      "entry_relative_path": "smoke.cmd",
      "disruptive": false,
      "approval_title": null,
      "approval_description": null
    }
  ]
}
```

Unknown package: `404` `{ "error": "unknown_package" }`. Copy `command_ref` and `entry_relative_path` from this response — do not invent them.

### `GET {BASE}/api/v1/packages/{package_key}/artifact-meta?agent_id={agent_id}`

```json
{
  "package_key": "injecto-helpers",
  "platform": "win",
  "catalog_scope": "platform",
  "kind": "zip",
  "package_version": "2.0.0",
  "sha256": "abc...",
  "size_bytes": 12345,
  "artifact_path_suffix_template": "/api/v1/agents/{agent_id}/command-bundles/win/injecto-helpers.zip"
}
```

`sha256` is required when creating the job. Use `artifact_path_suffix_template` as returned: platform-scoped zips (`catalog_scope: "platform"`, here `commands/win/`) include `/{platform}/` in the path; cross-platform zips omit it.

Substitute `{agent_id}` in the URL template with the target host, or keep the placeholder — control-plane fills it on each fanned-out job. Prefix with `{BASE}`.

Directory-only catalog rows (no zip): `400` `{ "error": "artifact_zip_required" }`. Skip those; they cannot be installed.

The zip is fetched by the **agent** with its control token. Integrators do not download the bundle.

---

## 3. Queue package install

### `POST {BASE}/api/v1/jobs`

`Content-Type: application/json`

```json
{
  "type": "package_command",
  "targets": { "agent_ids": ["Zeev1"] },
  "command_ref": "injecto-helpers/rename-current",
  "package_version": "2.0.0",
  "package": {
    "package_key": "injecto-helpers",
    "package_version": "2.0.0",
    "artifact": {
      "kind": "zip",
      "url": "https://vtest.tgirb.com/api/v1/agents/Zeev1/command-bundles/win/injecto-helpers.zip",
      "sha256": "abc...",
      "size_bytes": 12345
    }
  },
  "entry": {
    "relative_path": "rename-current.ps1",
    "kind": "powershell"
  },
  "policy": {
    "require_user_approval": true,
    "user_approval_timeout_seconds": 600,
    "user_approval_auto_accept_on_timeout": true,
    "user_approval_prompt": {
      "title": "Rename C:\\Injecto ?",
      "description": "Stops Injecto processes and renames C:\\Injecto to a versioned backup folder."
    }
  },
  "timeout_seconds": 3600,
  "disruptive": true
}
```

`entry.kind` from the file extension:

| Extension | `kind` |
|-----------|--------|
| `.ps1` | `powershell` |
| `.bat` / `.cmd` | `bat_cmd` |
| `.exe` | `exe` |
| `.sh` / `.bash` | `shell` |

Windows Injecto hosts have agent-ui. Set `require_user_approval: true`. If nobody answers, the default is **proceed** after `user_approval_timeout_seconds` (portal uses 600). See [ADR-006](../../docs/decisions/ADR-006-operator-gate-and-auto-accept.md).

`timeout_seconds` is download + run only (approval wait is separate). Omit it and control-plane defaults to **7200**. Portal uses **3600**.

Response `201`:

```json
{
  "job_id": "job-42",
  "job_ids": ["job-42"],
  "per_target": [{ "agent_id": "Zeev1", "job_id": "job-42", "status": "queued" }]
}
```

Several `agent_ids` (same OS) create one job per host. `job_id` is the first created job; use `job_ids` / `per_target` for the rest. Those jobs share a `batch_id` (for example `batch-12`) for display only. Each host still runs at most one job at a time.

Validation errors: `400` `{ "error": "<code>" }` (`agent_ids_required`, `command_ref_required`, `package_artifact_required`, `entry_relative_path_required`, …).

---

## 4. Job status and log

### `GET {BASE}/api/v1/ui/jobs/{job_id}`

Response `200`: `{ "job": { ... }, "server_time": "..." }`

Unknown id: `404` `{ "error": "unknown_job", "job_id": "..." }`.

Read these fields:

| Field | Meaning |
|-------|---------|
| `status` | Lifecycle (below) |
| `target_agent_ids` | The one host this job runs on |
| `batch_id` | Present when this job was created as part of a multi-host POST (display only) |
| `log_text` | Concatenated stdout/stderr. Stderr lines are prefixed `[stderr] ` |
| `progress` | Live snapshot (`percent`, `phase`, `pid`, …) while downloading/running |
| `approval_wait` | Present while `awaiting_user` (deadline / remaining seconds) |
| `retry_after` | Snooze ISO time; status stays `queued` after operator defer |
| `cancel_requested_at` | Operator asked to cancel; in-flight jobs stay non-terminal until the agent confirms |
| `stale` | Agent stopped reporting while the job was still active |

Active: `queued`, `awaiting_user`, `downloading`, `running`.

Terminal: `succeeded`, `failed`, `user_rejected`, `cancelled`. (`deferred` is not used as a stored status; defer requeues with `retry_after`.)

Poll every 2–5s until `status` is terminal. `log_text` grows during the run.

### `GET {BASE}/api/v1/ui/jobs?limit=50`

Recent jobs (newest first). Same job objects.

### `GET {BASE}/api/v1/ui/agents/{agent_id}/jobs?limit=50`

Jobs for one host. Add `full=1` for the same snapshot as the detail route (including `log_text`).

---

## curl (4 calls)

Set `BASE` to `http://vtest.tgirb.com`. Auth is `Authorization: Bearer` with `CONTROL_PLANE_INTEGRATION_TOKEN`.

```bash
BASE=http://vtest.tgirb.com
TOKEN=the-integration-token-set-on-infra
```

### 1. Query host

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/hosts/lookup?hostname=Zeev1&host_type=injecto"
```

Optional params: `ec2_instance_id=i-…`, `mac=AA-BB-CC-DD-EE-FF`, `ip=10.1.2.3`. Windows computer name also works: `hostname=DESKTOP-FC6L8U4`. Use `agent_id` from `matches[0]`.

### 2. Query Injecto packages

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/packages?platform=win&audience=injecto"
```

Then, for the chosen zip (example `injecto-helpers`), get `command_ref` and `sha256`:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/packages/injecto-helpers/commands?agent_id=Zeev1"

curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/packages/injecto-helpers/artifact-meta?agent_id=Zeev1"
```

### 3. Start job on host

Copy `sha256`, `entry_relative_path`, `command_ref`, and `artifact_path_suffix_template` from step 2. Prefix the template with `$BASE` and replace `{agent_id}`.

Safe first run: `injecto-helpers/smoke` (`smoke.cmd`, `kind: bat_cmd`, `disruptive: false`). Disruptive rename:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "package_command",
    "targets": { "agent_ids": ["Zeev1"] },
    "command_ref": "injecto-helpers/rename-current",
    "package_version": "2.0.0",
    "package": {
      "package_key": "injecto-helpers",
      "package_version": "2.0.0",
      "artifact": {
        "kind": "zip",
        "url": "https://vtest.tgirb.com/api/v1/agents/Zeev1/command-bundles/win/injecto-helpers.zip",
        "sha256": "abc...",
        "size_bytes": 12345
      }
    },
    "entry": { "relative_path": "rename-current.ps1", "kind": "powershell" },
    "policy": {
      "require_user_approval": true,
      "user_approval_timeout_seconds": 600,
      "user_approval_auto_accept_on_timeout": true,
      "user_approval_prompt": { "title": "Rename C:\\Injecto ?" }
    },
    "timeout_seconds": 3600,
    "disruptive": true
  }' \
  "$BASE/api/v1/jobs"
```

Response `201` includes `job_id` (for example `job-42`).

### 4. Get job status

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/ui/jobs/job-42"
```

Read `status` and `log_text`. Poll until `succeeded`, `failed`, `user_rejected`, or `cancelled`.

---

## Out of scope for this contract

- Multi-step Injecto Script Maker (`type: injecto_recipe`, Installator `s3_tree` versions, registry steps)
- Cancel / run-now / defer (portal operators; not required to install and watch a job)
- Service logs in S3 (this `log_text` is **job stdout**, not service log files)

Related: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) (job lifecycle), [ADR-008](../../docs/decisions/ADR-008-package-command-model.md) (package = zip, command = entry).
