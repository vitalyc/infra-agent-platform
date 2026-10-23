# ADR-018: Windows sleep keeps a cheap keepalive

- Status: Accepted
- Date: 2026-10-14
- Revised: 2026-10-19
- Related: [ADR-002](ADR-002-outbound-agent-initiated.md), [ADR-009](ADR-009-single-in-flight-job.md), [ADR-014](ADR-014-one-job-per-host.md)

## Context

Arena injectors run a live or test video pipeline. DevOps needs those Windows machines to stop spending CPU and egress on disk probes, log upload, and PM2 polls for a scheduled window, without shutting the agent down. Injecto still talks to the loopback API. A stopped process looks like an outage.

Injecto does not run on Linux. Sleep does not apply there.

The host cannot tell a match from a test ([ADR-006](ADR-006-operator-gate-and-auto-accept.md)). The window is an operator schedule on control-plane. Sleep is not a job-only blackout: blackout would keep full heartbeat and only hold jobs. Sleep holds jobs and stops the expensive Windows work, but the process stays reachable.

Control-plane never dials the host ([ADR-002](ADR-002-outbound-agent-initiated.md)). The control token lives 900 seconds and rotates 120 seconds before expiry.

## Options considered

### Option 1 — Full silence until the local clock

No egress until `until`. Wake and extend cannot arrive early. A restart that drops the local file has no correction.

### Option 2 — Stop heartbeat; sleep-check every 10 minutes

Wake lands within 10 minutes. The host disappears from the live list. Crash detection becomes 20 minutes. This was the first implementation (agent-service 2.1.4).

### Option 3 — Keep a cheap keepalive

The 5-second heartbeat stays, but it sends only what Node already has (`os` CPU and memory, uptime). No log upload, no `tasklist`, disk, `nvidia-smi`, `reg.exe`, or PM2 `jlist` (on Windows that `jlist` starts a hidden `cmd.exe`). Disk, network, and host facts stay frozen on control-plane. The host stays `sleeping` while that keepalive is inside the normal 90-second timeout.

## Decision

Option 3, Windows only.

- The portal names this Quiet Mode. Enable Quiet Mode Now is the one-time window, Disable Quiet Mode ends it, and Quiet Hours is the weekly rule. The hosts column is Quiet. The agent field stays `sleep`.
- Control-plane rejects Quiet Hours or Enable Quiet Mode Now for a host that is not Windows. A Linux agent ignores `sleep` and keeps a normal heartbeat.
- Weekly rules: name, UTC days (Monday–Sunday), `sleep_at` / `wake_at` as `HH:mm` UTC, enabled, agent list. One machine belongs to one weekly rule. A window that crosses midnight starts on the selected day and ends the next morning.
- Enable Quiet Mode Now (30 minutes, 1 hour, 4 hours, or until the next 00:00 UTC) does not delete the rule. The agent stays quiet until the later of the one-time end and an already-active weekly end. When the one-time end passes and the weekly window has not started, Quiet Mode ends.
- Pause disables the rule and ends Quiet Mode on hosts that are quiet only because of it. Disable Quiet Mode on one machine clears the current window, keeps the rule, and does not put that machine back into the same occurrence.
- The agent stores one UTC `until` in `shared/sleep-window.json`. Control-plane resolves the rule and the one-time window into that directive on the heartbeat response. A local timer still ends the window if control-plane is down.
- A heartbeat with `sleeping: true` updates `last_seen_at`, CPU, memory, and uptime. It does not replace disk, network, host facts, or the service list, and it does not open metric episodes.
- Portal `agent_status` is `sleeping` while that keepalive is fresh, with absolute `until` and the remaining time. If heartbeats stop for the normal 90 seconds, the host is `dead`. Services do not age to `dead` merely because scans stopped.
- Do not enter sleep while a job is `downloading`, `running`, or `awaiting_user`. Do not kill that job.
- While the window has started, assignments omit `pending_jobs`. After wake, those jobs are delivered as they are for any host that returns.
- The first full heartbeat and log upload after wake wait a random 0–60 seconds.

## Why

Operators need the machine listed as sleeping, with a visible end time, and they need wake to arrive on the next keepalive rather than after 10 minutes. The CPU they care about is the Windows console and disk probes, not the Node process itself.

## Trade-offs

Node stays resident (tens of MB) and a small heartbeat still leaves the host. Disk, network, inventory, and logs go stale on purpose and catch up after wake. A log file rotated and deleted during the window is not recovered. Agent-service 2.1.4 still uses the old full quiet; 2.1.5 is the keepalive build.

## Consequences

- Hosts that should sleep need agent-service 2.1.5. Older agents ignore `sleep` or, at 2.1.4, go fully quiet.
- `shared/sleep-window.json` must survive a process restart so the first push after restart stays cheap.
- Job blackout with a full heartbeat left on is still a separate feature.
