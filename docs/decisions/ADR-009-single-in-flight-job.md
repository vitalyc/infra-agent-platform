# ADR-009: One in-flight job per host; no unattended execution retry

- Status: Accepted
- Date: 2026-05-14
- Related: [ADR-006](ADR-006-operator-gate-and-auto-accept.md), [ADR-008](ADR-008-package-command-model.md)

## Context

Driver installs are not idempotent. Two concurrent installers on one PC, or an automatic re-run of a half-applied recipe, can leave the machine worse than a clean failure.

## Options considered

### Option 1 — Parallel jobs per host

Pros: throughput.

Cons: overlapping file locks, reboot races, unreadable stdout.

### Option 2 — One job at a time; fail terminal; do not auto-retry **execution** (chosen)

Pros: matches installer reality. Reporting (heartbeat, log chunks) still retries.

Cons: a wedged job (lost approval waiter, stuck stdin) blocks the host until cancel.

## Decision

Single in-flight job in agent-service. `injecto_recipe` stops on first failed step. Recipe runner already splits “retry reporting vs retry execution”; package runner should stay on the same rule.

Operator cancel exists (August 2026) so a stuck queue can be cleared from the portal.

## Why

Install-operations open question #3 recommended one-at-a-time. Improvement plan “deliberately not doing” automatic execution retry.

## Trade-offs

Need cancel + orphan PID reconciliation (`active_job_pids` on assignments) so a dead agent process cannot leave a job `running` forever.

## Consequences

Do not add a generic job thread pool on the agent. Durable approval (roadmap) is what makes single-flight safe across restarts.
