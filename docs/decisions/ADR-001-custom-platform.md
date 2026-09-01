# ADR-001: Custom infrastructure-agent platform

- Status: Accepted
- Date: 2026-04-16
- Related: [ADR-002](ADR-002-outbound-agent-initiated.md), [ADR-003](ADR-003-control-plane-artifact-proxy.md), `docs/PROJECT.md`

## Context

Hosts include AWS EC2 and on-prem arena PCs that process live camera video. Arena machines often allow **no inbound** SSH/WinRM/RDP; egress may be limited to our domain. The team also needed to **install drivers and services**, not only watch metrics.

## Options considered

### Option 1 — Ansible / Chef / SSH playbooks

Pros: familiar, mature.

Cons: assume inbound or a jump path that arena firewalls do not provide.

### Option 2 — AWS Systems Manager

Pros: already used to deploy this agent onto **our** EC2.

Cons: arena PCs often cannot reach SSM endpoints. SSM does not know Injecto recipes, Bluefish, or our version/model buckets.

### Option 3 — Datadog or similar APM

Pros: strong monitoring.

Cons: watch-only; data leaves to a third party; does not install our drivers.

### Option 4 — TeamViewer / remote desktop

Pros: hands on one machine.

Cons: no catalog, no fleet job history, compliance issues on customer sites.

### Option 5 — Keep Installator.exe only

Pros: already installs Injecto locally.

Cons: per-machine; no fleet view; weak audit of which binary is on which box.

### Option 6 — Custom control-plane + host agent (chosen)

Pros: one outbound channel for inventory **and** jobs; Windows operator gate; Injecto-specific recipes.

Cons: we own the whole stack (safety, scale, persistence).

## Decision

Build `infra-agent-platform`: `agent-service` on each host, `control-plane` + Operations Portal in our AWS, optional `agent-ui` on Windows.

## Why

Presentation and project docs: other tools assume you can reach the machine **or** you only need to watch. We need both **see** and **install** through one egress hole, with a human at the keyboard.

## Trade-offs

Gained: fleet inventory, job stdout, Windows gate, Injecto cutover path.

Gave up: using a vendor fleet product; pretending this is a generic multi-tenant platform (Injecto is still hardcoded in collectors and portal fields).

## Consequences

We must operate control-plane as the sole ingress for arena artifacts ([ADR-003](ADR-003-control-plane-artifact-proxy.md)). Dual-run with Installator continues until sites cut over.

## Follow-up

Decide honestly between a real host-facts extension seam vs naming this the TGI/Injecto fleet tool. Not decided in repository evidence.
