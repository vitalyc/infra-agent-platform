# ADR-002: Agent-initiated outbound communication

- Status: Accepted
- Date: 2026-04-16
- Related: [ADR-001](ADR-001-custom-platform.md)

## Context

Managed arena hosts cannot accept inbound connections from our AWS. Any protocol that requires control-plane to dial the host will fail.

## Options considered

### Option 1 — Control-plane connects inbound (SSH, WinRM, custom listen port)

Pros: simple push-of-commands model.

Cons: blocked by customer firewalls.

### Option 2 — Agent opens outbound HTTP(S); pulls jobs on heartbeat/poll (chosen)

Pros: works through NAT/firewall if egress to our domain is allowed.

Cons: command latency bounded by poll interval; CP cannot “call” a host that is offline.

## Decision

Agents enroll and heartbeat outbound. Jobs ride the same channel (`GET .../assignments` and heartbeat responses). Control-plane never initiates a connection to a managed host.

## Why

Firewall constraint is the product constraint. Documented in root architecture notes and the operator presentation.

## Trade-offs

Offline hosts simply do not pick up jobs. Operators see `dead` after heartbeat timeout.

## Consequences

All agent APIs are pull/push from the host. Health of the **channel** is “last heartbeat,” not a CP-side ping.
