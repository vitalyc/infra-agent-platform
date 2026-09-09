# ADR-014: One job document per host

- Status: Accepted
- Date: 2026-09-09
- Related: [ADR-009](ADR-009-single-in-flight-job.md), [ADR-008](ADR-008-package-command-model.md)

## Context

`POST /api/v1/jobs` accepted many `targets.agent_ids` but stored **one** job with a shared `status`, `log_events`, and `progress`. Assignments offered that job only while `status === "queued"`. The first host to post `awaiting_user` / `downloading` / `running` removed it from every other host’s queue. The portal still listed every target, so a fleet install looked like a single failed run (sparse logs from whichever host claimed it).

Single-host queue already worked. ADR-009 still requires one in-flight job **per host**; it does not require one job document for a whole fleet.

## Options considered

### Option 1 — Keep one job, add per-target status/logs

Pros: one `job_id` for a fleet action; cancel-all is one call.

Cons: assignments, cancel, defer, orphan PIDs, and log caps all assume a single run. Real per-host isolation is a second job model in disguise.

### Option 2 — Portal loops N POSTs, backend unchanged

Pros: no store change.

Cons: operator HTTP integrators keep the broken shared-job path; `per_target` stays a lie.

### Option 3 — Fan out in control-plane: one job per host (chosen)

Pros: same `POST` body; each host has its own status, log, and history; matches the path that already succeeds one-by-one.

Cons: a 20-host deploy costs 20 retention slots; no batch cancel-all.

## Decision

`package_command` and `injecto_recipe` create **one job document per distinct `agent_id`**. `target_agent_ids` on each record is a single-element list. Multi-host creates stamp a shared `batch_id` (`batch-N`) on those jobs for display only — cancel, defer, and result stay per `job_id`.

`pm2_service_action` and `service_config_update` already require a single agent.

Create response keeps `job_id` as the first job and adds `job_ids` plus `per_target[].job_id`. Artifact `{agent_id}` placeholders are resolved on the server for that host.

## Why

Shared status and the queued-only assignment gate cannot express fleet installs. Fan-out is the model operators already used successfully (queue one host at a time).

## Trade-offs

Gained: per-host success/fail, logs, and job history; parallel runs across hosts (ADR-009 still serializes on one host).

Gave up: one `job_id` representing a fleet; cancel-all for a batch (not built).

## Consequences

Do not restore multi-host `target_agent_ids` on `package_command` / `injecto_recipe`. A batch is a label, not an orchestration object. Existing jobs created before this ADR may still list many hosts; they keep the old broken semantics until they age out of retention.

## Follow-up

Batch cancel-all is optional. Job retention (`CONTROL_PLANE_JOB_RETENTION_MAX`, default 500) is unchanged.
