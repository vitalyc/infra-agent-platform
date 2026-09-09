# ADR-006: Operator gate and auto-accept-on-timeout

- Status: Accepted
- Date: 2026-05-14
- Related: [ADR-009](ADR-009-single-in-flight-job.md), `docs/diagrams/job-approval.md`

## Context

Disruptive installs on arena Windows PCs must not surprise an operator during a real match. The host **cannot** tell a live broadcast from a bench test (FPS is ambiguous).

A July 2026 review called default `auto_accept_on_timeout: true` a fail-open bug. The improvement plan reversed that: **no answer means proceed** is an operating law.

## Options considered

### Option 1 — Fail/expire if nobody answers

Pros: never install unattended.

Cons: installs stall whenever agent-ui is down or the room is empty — common on these machines.

### Option 2 — Automatic hold while “on air” / FPS high

Pros: sounds safe.

Cons: false holds during tests; DevOps would fight the gate. Rejected in the improvement plan.

### Option 3 — Ask the operator; if they do not answer, proceed (chosen)

Pros: matches how the floor actually works; operator can still defer/reject when present.

Cons: an empty room will install after timeout. Mitigation must be visibility and audit, not a host-side lock.

## Decision

- Windows jobs with `require_user_approval` wait on `agent-ui` (approve / defer / reject).
- `user_approval_auto_accept_on_timeout` defaults **true** in code (`!== false`).
- Defer **requeues** (`queued` + `retry_after`), it does not terminate the job.
- FPS / host activity is **telemetry** for the prompt and the portal, not an interlock.
- Blackout windows (match schedule) belong on control-plane if built later — calendar source unknown.

Linux skips the UI gate (`agent-ui` is Windows-only).

## Why

Improvement-plan constraints 2–5 (July 2026), correcting the review. Code matched auto-accept before the write-up.

## Trade-offs

Safety is the human + (future) schedule, not the host. Approval state is still RAM-only — agent restart during `awaiting_user` can wedge the single-job queue until portal cancel.

There is **no** OS session detection (`quser` / WTS) in agent-service today.

## Consequences

Do not “fix” auto-accept to false without an explicit product change. Invest in prompt quality, presence signals, and auto-accept audit (roadmap). Operations Portal Jobs (and the host job panel) show a live countdown to auto-accept while `status` is `awaiting_user`.
