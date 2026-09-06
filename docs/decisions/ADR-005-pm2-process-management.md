# ADR-005: PM2 as production process manager

- Status: Accepted
- Date: 2026-05-25
- Related: [ADR-011](ADR-011-gha-ssm-deploy.md), [ADR-012](ADR-012-windows-and-linux.md)

## Context

Agent and control-plane are long-running Node processes. They must start at boot, restart on crash, and fit the existing TGI deploy pattern (auth-service uses PM2).

## Options considered

### Option 1 — systemd (Linux) / NSSM Windows service wrapping Node (agent)

Pros: native services. Scripts exist: `deploy/linux/install-agent.sh`, `deploy/windows/install-agent.ps1`.

Cons: not what CI runs.

### Option 2 — PM2 on Linux and Windows (chosen for CI)

Pros: same GitHub Actions → SSM flow as auth-service; `pm2 ls`, logs, `max_memory_restart`.

Cons: Windows needs a bootstrap so PM2 itself survives reboot.

### Option 3 — NSSM wrapping **PM2** as Windows Service `PM2` (chosen companion)

Pros: PM2 God daemon at boot, before user login (`packages/pm2-windows`, NSSM + `C:\pm2`).

Cons: extra package and host prerequisite before `agent-service/install-windows`.

## Decision

Production deploy uses **PM2** (`infra-agent-service`, `infra-control-plane`). On Windows, install `pm2-windows` first so PM2 is a boot service; NSSM is the wrapper for PM2, not the primary wrapper for `agent-service` in CI.

## Why

Align with auth-service deploy. Why PM2 was preferred over running agent-service as a raw NSSM service in CI: **Reason not documented**.

## Trade-offs

One process-manager story in GHA. Two leftover manual installers that disagree with CI (systemd/NSSM-on-agent). PM2-managed Windows hosts historically failed to start `session-tasks.mjs` unless the logon launcher ran — registry recipe steps then timed out.

## Consequences

Document CI vs optional installers clearly. Do not assume `architecture.md` “runs as SYSTEM via NSSM” describes production.
