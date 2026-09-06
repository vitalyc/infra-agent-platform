# ADR-010: Dual log-upload modes

- Status: Accepted
- Date: 2026-04-16
- Related: [ADR-002](ADR-002-outbound-agent-initiated.md), [ADR-003](ADR-003-control-plane-artifact-proxy.md)

## Context

Operators need to tail log files declared by apps or discovery rules without RDP. Some hosts have AWS credentials (EC2). Arena hosts often do not, and may not reach S3.

## Options considered

### Option 1 — Agent PutObject to S3 only

Pros: CP stays small.

Cons: on-prem without AWS fails.

### Option 2 — Always upload via control-plane

Pros: one path.

Cons: extra load on CP for hosts that could write S3 themselves.

### Option 3 — `LOG_UPLOAD_MODE=s3` (default) or `control_plane` (chosen)

Pros: EC2 uses instance role; arena uses the same outbound channel as jobs.

Cons: two modes to configure and debug.

## Decision

Shared key layout in `lib/logs-s3.js`. Control-plane viewer always reads S3 (`CONTROL_PLANE_LOGS_S3_*`). Agent mode is explicit.

Why default is `s3` rather than `control_plane`: **Reason not documented** (likely “portal hosts are EC2”).

## Trade-offs

Payload size caps (`LOG_UPLOAD_MAX_BYTES`, `CONTROL_PLANE_LOG_UPLOAD_MAX_PAYLOAD_BYTES`) exist because CP buffered uploads OOM’d.

## Consequences

Document both modes in ops checklist. `stdout` log-target kind is not collected.
