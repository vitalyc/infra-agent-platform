# ADR-003: Control-plane as sole artifact ingress

- Status: Accepted
- Date: 2026-07-20
- Related: [ADR-002](ADR-002-outbound-agent-initiated.md), Injecto cutover runbook (`control-plane/docs/injecto-cutover.md`)

## Context

Driver and model payloads are large. A natural AWS pattern is pre-signed S3 URLs so each host downloads from S3 directly.

Arena/NBA firewalls often allow egress to **one of our servers**, not to arbitrary S3 endpoints.

## Options considered

### Option 1 — Pre-signed S3 URLs to hosts

Pros: offload bandwidth from control-plane.

Cons: blocked on arena networks; splits the trust/audit path.

### Option 2 — Hosts use instance-role S3 (works on our EC2)

Pros: simple on portal/EC2 hosts.

Cons: on-prem agents have no AWS credentials and cannot reach S3.

### Option 3 — Control-plane proxies every artifact byte (chosen)

Pros: one allowed egress target; IAM stays on our server; portal can list live `installator-data` / `tgi-prod-models` trees.

Cons: control-plane is a bandwidth and memory choke point at 50–200 hosts.

## Decision

No pre-signed S3 to arena hosts. Command zips and Injecto `s3_tree` objects are fetched from control-plane with the agent `control_token`. Direct S3 remains valid for **log upload** on hosts that have AWS access ([ADR-010](ADR-010-dual-log-upload-modes.md)).

## Why

Documented as operating constraint #7 in the July 2026 improvement plan. Same constraint drove Injecto live listing via CP instead of `virtualott.com/installator` as a long-term store.

## Trade-offs

Must stream, cache, and eventually cap concurrency on CP (streaming helper exists for some routes; catalog zip route still buffers in places). Versioned immutable S3 keys are **not** implemented; `upload_all.bat` still overwrites a flat prefix.

## Consequences

Control-plane instance role needs S3 read on installator/models/commands buckets and write on logs when proxying uploads. Do not “simplify” by handing hosts pre-signed URLs without revisiting the firewall constraint.
