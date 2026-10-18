# control-plane data model (current)

This is what the JSON store and portal APIs actually hold. Not a future relational schema.

Canonical behavior: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Agent payload fields: [`agent-service/docs/heartbeat-payload.md`](../../agent-service/docs/heartbeat-payload.md). HTTP: [`agent-api.md`](agent-api.md).

## Persistence

- In-memory `Store` in `src/server.js`
- Flushed to `CONTROL_PLANE_STATE_FILE` (default `data/control-plane-state.json`)
- Schema version written as `3`; treat the file as opaque JSON maps (`agents`, `jobs`, `ui_views`, `sleep_windows`, `sleep_schedules`, `sleep_holds`, `sleep_acks`, tokens)
- Single process only. Job history capped by `CONTROL_PLANE_JOB_RETENTION_*` and `CONTROL_PLANE_JOB_LOG_MAX_CHARS`

There is no SQL database. There is no `Template` table. `desired_tags_revision` is hardcoded `0`.

## Identifiers

| Id | Scope | How it is assigned |
|----|--------|-------------------|
| `agent_id` | Host | Agent: `AGENT_ID` else EC2 instance-id else hostname |
| `service_type` | Service | App or discovery rule |
| `instance_key` | Service | App-defined; composite uniqueness `(agent_id, service_type, instance_key)` case-insensitive on key |
| `instance_id` | Agent-local | Derived hash on the agent; **not** a primary portal key |
| `job_id` | Job | Control-plane generated (`job-N`). One stored job per host for package/recipe fan-out |
| `batch_id` | Job group (display) | Control-plane generated (`batch-N`) when a POST targets more than one host |

## Agent record

Stored per `agent_id`:

- `host_facts` — os, hostname, `display_hostname`, `commands_platform` (`win` \| `AL2023`), network (`interfaces`, `macs`, optional `network.ec2`), optional `host_facts.injecto`, `config_tags`, `agent_version`
- `observed_client_ip` — IPv4 of the enroll/heartbeat HTTP client when parseable; used as public IP fallback for NAT'd hosts
- `host_status` — health, uptime, system CPU/mem/disk, log_upload
- `tags` — operator `PUT /api/v1/agents/{id}/tags`
- `service_instances[]` — last heartbeat snapshot plus operator metadata overlays
- `last_seen_at`, control-token hash/expiry
- derived: `metrics_peaks`, `metric_events` (episode ring)

## Service instance record

From heartbeat, persisted on the agent document:

- Identity: `service_type`, `instance_key`, `pid`, `version`
- `tags`, `group` (`product`/`client`), `links`
- `install_root`, `config_roots`, `config_files`, `log_targets`, `safe_config`
- `discovery`, `shared_pid`, `counters`, `health`, `last_started_at`, `process_metrics`
- Server: `first_seen_at`, `last_seen_at`, `missing_since_at`, `status` (`live` \| `missing` \| `dead`)

Operator can `PUT` service tags and metadata (`group` + `links`).

## Jobs

One job document per `job_id` (not a separate JobRun table). Types: `package_command`, `injecto_recipe`, `pm2_service_action`, `service_config_update`.

`package_command` and `injecto_recipe` fan out: one stored job per host (`target_agent_ids` length 1). A multi-host POST stamps the same `batch_id` on those jobs for grouping in the portal. See [ADR-014](../../docs/decisions/ADR-014-one-job-per-host.md).

States used in code: `queued`, `awaiting_user`, `downloading`, `running`, `succeeded`, `failed`, `user_rejected`, `cancelled`. Defer keeps `queued` plus `retry_after` / `defer_count`.

Also: `log_events`, `state_events`, `progress`, `cancel_requested_at`, `target_agent_ids`, `batch_id`, policy (`require_user_approval`, `user_approval_auto_accept_on_timeout`).

## Sleep windows

`sleep_windows` is the one-time Sleep now record per host (`window_id` `sleep-N`, shared `batch_id` `sleep-batch-N`). Status: `scheduled`, `sleeping`, `ended`, `woken`. `starts_at` / `until` are UTC.

`sleep_schedules` is the weekly rule (`sched-N`): `days` 1–7 Monday–Sunday UTC, `sleep_at` / `wake_at` as `HH:mm`, `enabled`, `agent_ids`. One host is in one rule. `sleep_holds` keeps a host that was woken by hand out of the current occurrence. `sleep_acks` records that the agent entered or deferred. The agent is sent one resolved window. While that window has started, assignment polls omit `pending_jobs`. See [ADR-018](../../docs/decisions/ADR-018-agent-sleep-windows.md).

## UI views

Saved portal views in the same JSON file (`ui_views`), per user. Seed presets are code, not rows. Contract: [`portal-phase1-contract.md`](portal-phase1-contract.md).

## Tags

Flat `object` maps, not normalized tag entities. Environment/product can come from app tags, `AGENT_TAG_*`, EC2 tags, or operator PUTs — resolvers are duplicated and not fully consistent.

Typical environment resolution for a service row (server `portalModel.js`; client may differ):

```
AGENT_TAG_ENVIRONMENT OR service.tags.environment OR EC2 tag environment
OR host_facts.config_tags.ENVIRONMENT OR "unassigned"
```

`host_type` is derived: injecto facts `present` or `injecto_version` → `injecto`, else `general`. Not a product tag.

## Inventory APIs used by the portal

Poll interval is about 15s. Auth: auth-service / Cognito cookies / UI bearer.

| Endpoint | Role |
|----------|------|
| `GET /api/v1/hosts/summary` | Hosts page (`hosts[]`, `server_time`) |
| `GET /api/v1/services/list` | Services (and Environment, which derives env client-side) |
| `GET /api/v1/environments/list` | Exists; UI typically does not use it |

Host summary fields: `agent_id`, `agent_status`, `commands_platform`, `os_family`, `tags`, `host_type`, `injecto`, nested `services[]`, `status_counters`, `service_count`, `log_upload_status`, `last_seen_at`, `host_facts`, `summary`, `services_short`.

Service list fields: `host` (= agent_id), `host_tags`, `service` (= service_type), `instance_key`, `pid`, `tags`, `group`, `links`, `status`, `heartbeat`, config/log/`safe_config` for the config modal, plus `counters` / `health` (persisted now; June 2026 “not stored” note is obsolete).

### Operator mutations

| Action | Method |
|--------|--------|
| Set host tags | `PUT /api/v1/agents/{id}/tags` |
| Set service tags | `PUT /api/v1/agents/{id}/services/tags` |
| Set group + links | `PUT /api/v1/agents/{id}/services/metadata` |
| Delete dead service | `DELETE /api/v1/agents/{id}/services?service_type=&instance_key=` |
| Delete host | `DELETE /api/v1/agents/{id}` |

Logs: `GET /api/v1/agents/{id}/services/log-files` and `.../logs` (query `file`, `mode`, `lines`, `max_bytes`). See [`../README.md`](../README.md).

The portal also has Jobs, Alerts, Injecto Script Maker, and saved views — see [`portal-phase1-contract.md`](portal-phase1-contract.md) and [`agent-api.md`](agent-api.md). Column sets in the React app have grown past the June 2026 three-tab MVP.
