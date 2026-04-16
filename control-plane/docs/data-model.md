# control-plane Data Model (MVP)

This is a conceptual model for storing inventory, tags, templates, and jobs.

## Identifiers

- `agent_id`: stable per host agent (example: derived from agent public key hash)
- `service_type`: string enum-like value (example: `RenderBox`, `Syncer`)
- `instance_key`: app-defined identifier per host-local instance (example: `C:\RBJobber`)
- `instance_id`: canonical string derived from `(service_type, instance_key)` and stored by agent

Unique constraints:

- `unique(agent_id)`
- `unique(agent_id, service_type, instance_key)` for service instances

## Entities

### 1) Agent

Stores host identity and lifecycle.

Fields:

- `agent_id` (PK)
- `created_at`, `updated_at`
- `host_facts` (JSON blob)
  - hostname
  - os
  - aws { instance_id, region, asg_name, ami_id }
- `control_token_hash` (server stores hash, not plain token)
- `last_seen_at`
- `status` (active, unreachable, decommissioned)

### 2) ServiceInstance

Represents one application instance reported by an agent.

Fields:

- `id` (or composite keys)
- `agent_id` (FK)
- `service_type`
- `instance_key`
- `instance_id` (optional but convenient)
- `version`
- `install_root`
- `config_roots` (array)
- `config_files` (array)
- `log_targets` (array)
- `last_seen_at`
- `last_reported_at`
- `meta` (JSON blob)

### 3) AgentLease (optional)

If you want explicit lease expiry handling.

Fields:

- `agent_id`
- `expires_at`
- `lease_seconds`
- `updated_at`

### 4) Tags

Server-managed key/value labels used for grouping and targeting.

Fields:

- `tag_id`
- `key` (environment, role, name, owner, stack, etc.)
- `value`
- optional `scope` (global vs per-service-type)

Assignments:

- `host_tags`: map of `agent_id -> tags[]`
- `job_target_tags`: map of job -> tags query

Revisioning:

- `tags_revision` increments on changes

### 5) Template

Defined per `service_type`.

Fields:

- `template_id`
- `service_type`
- `config_spec`:
  - allowlisted roots
  - file path templates with variables (`{{install_root}}`, `{{instance_key}}`, etc.)
  - list of config file definitions (id, kind, max_size)
- `log_spec`:
  - file glob templates
- optional validation rules
- `created_at`, `updated_at`

### 6) Job

High-level scheduled intent.

Fields:

- `job_id`
- `type` (install_package, run_command, collect_file, apply_config, restart_service, etc.)
- `created_by`
- `created_at`
- `target`:
  - either `hosts[]` (agent_id list)
  - or tag query
  - or direct `service instances` scopes
- `status` (queued, running, succeeded, failed, cancelled)
- `audit` metadata

### 7) JobRun

Per-target execution record (agent-specific execution).

Fields:

- `job_run_id`
- `job_id` (FK)
- `agent_id`
- `scope` (service_type + instance_key or host-only)
- `command_spec` (what to execute)
- `timeout_seconds`
- `disruptive` (bool)
- `state` (pending, running, succeeded, failed, cancelled)
- `started_at`, `ended_at`
- `exit_code`, `cancelled`, `reason`

### 8) JobLogEvent

Streaming stdout/stderr and optional structured logs.

Fields:

- `job_run_id` or `job_id`
- `stream` (stdout, stderr)
- `offset` (monotonic per stream)
- `ts`
- `message` (or chunk pointer if stored elsewhere)

### 9) FileSnapshot

Used for config snapshots.

Fields:

- `snapshot_id`
- `agent_id`
- `service_instance_id`
- `path`
- `sha256`
- `size`
- `ts`
- `content_ref` (pointer to blob store) or inline content if small
- optional `redaction_info`

## Audit Trail

For every write action (tag change, job creation, config apply), store:

- `who` (user/service)
- `when`
- `what` (entity ids + diff or version)
- `where` (agent_id/scope)
- result status

