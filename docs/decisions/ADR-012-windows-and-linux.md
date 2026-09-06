# ADR-012: Windows and Linux agents; agent-ui Windows-only

- Status: Accepted
- Date: 2026-04-16
- Related: [ADR-005](ADR-005-pm2-process-management.md), [ADR-006](ADR-006-operator-gate-and-auto-accept.md)

## Context

Fleet is mixed: Amazon Linux portal/EC2 hosts and Windows arena/Injecto PCs.

## Options considered

### Option 1 — Windows-only agent

Cons: cannot inventory or job our Linux portal boxes.

### Option 2 — Linux-only agent

Cons: misses Injecto PCs (the install mission).

### Option 3 — One Node agent, platform-specific command trees and UI (chosen)

- `commands_platform`: `AL2023` vs `win`
- Catalog subdirs `commands/AL2023/` and `commands/win/`
- CI splits SSM documents by EC2 `PlatformDetails`
- `agent-ui` and user-approval run on Windows only; Linux skips the gate

## Decision

Dual OS from the first commit. User-awareness is a Windows problem (interactive session). Linux jobs run without agent-ui.

## Why

Mission covers cloud **and** on-prem. Why not a native Windows service as the only Windows story: see [ADR-005](ADR-005-pm2-process-management.md) (`Reason not documented` for PM2 vs NSSM-on-agent).

## Trade-offs

Two install roots, two PM2 bootstraps, two command trees. Process discovery / Injecto collectors are Windows-leaning but the agent binary is the same Node project.

## Consequences

Do not block Linux package jobs on `require_user_approval`. Do not ship agent-ui in the Linux agent tarball.
