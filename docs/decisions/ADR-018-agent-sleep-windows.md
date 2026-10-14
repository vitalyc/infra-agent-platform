# ADR-018: Host sleep is a quiet window, not a process stop

- Status: Accepted
- Date: 2026-10-14
- Related: [ADR-002](ADR-002-outbound-agent-initiated.md), [ADR-009](ADR-009-single-in-flight-job.md), [ADR-014](ADR-014-one-job-per-host.md)

## Context

Arena injectors run a live or test video pipeline. DevOps needs those machines to stop spending CPU and egress on the infra agent for a few hours (often 4 or 8) so the pipeline can use the host. Stopping the agent process is the wrong tool: Injecto still talks to the loopback API, and a stopped process looks like an outage with no scheduled return.

The host cannot tell a match from a test ([ADR-006](ADR-006-operator-gate-and-auto-accept.md)). The window is an operator schedule on control-plane, the same place a future job-blackout calendar would live. Sleep is not that blackout: blackout would keep heartbeat and only hold jobs. Sleep stops heartbeat, log upload, job polls, and Windows probes.

Control-plane never dials the host ([ADR-002](ADR-002-outbound-agent-initiated.md)). Anything the agent must learn arrives on a call the agent makes. The control token lives 900 seconds and rotates 120 seconds before expiry.

## Options considered

### Option 1 — Full silence until the local clock

Pros:

- Zero egress for the whole window.

Cons:

- Wake and extend from the portal cannot reach the host until `until`.
- A restart that drops the local file, or a wrong clock, has no correction until the window ends.

### Option 2 — Sleep-check about every 10 minutes

Pros:

- Wake and extend land on the next check.
- The existing control token keeps rotating; no longer-lived credential.
- The body is a few hundred bytes and does not run host probes.

Cons:

- A little traffic remains. Early wake is late by up to one interval.
- A dead agent is not visible for two intervals (20 minutes), not the usual 90 seconds.

### Option 3 — Keep the 5-second heartbeat and only skip probes

Pros:

- Portal status stays `live`. Early wake is immediate.

Cons:

- Inventory and stats still leave the host. That is the traffic DevOps asked to stop.

## Decision

Option 2.

- One window record per host (`scheduled`, `sleeping`, `ended`, `woken`). A multi-host pick shares `batch_id`. Times are UTC. The portal edits them in a chosen timezone. "For N hours" is `now` through `now + N`.
- The agent persists the window and wakes on a local timer corrected by `server_time`. If control-plane is unreachable, it keeps that local end and does not resume early.
- Sleep-check is `POST /api/v1/agents/{id}/sleep-check` every 10 minutes. It does not update service inventory or metric episodes.
- Portal `agent_status` is `sleeping` while the check is fresh, and `dead` if checks stop. The service list stays as it was at entry.
- Do not enter sleep while a job is `downloading`, `running`, or `awaiting_user`. Do not kill that job.
- While the window has started, assignments omit `pending_jobs`. When the window ends or an operator wakes the host, those jobs are delivered as they are for any host that returns.
- The first heartbeat and log upload after wake wait a random 0–60 seconds so a batch of injectors does not hit control-plane together.
- Recurring match calendars and a separate "hold jobs but keep heartbeat" blackout are not part of this decision.

## Why

DevOps asked to pause the agent without shutting it down, and to be able to wake or extend that pause from the portal. A check inside the token lifetime is the smallest outbound call that still allows that. Resuming the existing job queue at the end matches how an offline host already behaves, which is what operators asked for.

## Trade-offs

The host is quiet, not silent. Inventory, alerts, and logs go stale on purpose and catch up after wake; a log file rotated and deleted during the window is not recovered. Early wake waits for the next sleep-check. Crash detection during sleep is 20 minutes, not 90 seconds.

## Consequences

- Agents must ship with the quiet-mode loops. An old agent ignores `sleep` on the heartbeat and keeps working.
- `shared/sleep-window.json` must survive a process restart or the host will heartbeat again in the middle of the window.
- Job blackout with heartbeat left on is still a separate feature.

## Follow-up

- Daily recurrence or a match calendar, if one exists.
- Catch-up for logs that rotated away during the window, if operators need those files.
