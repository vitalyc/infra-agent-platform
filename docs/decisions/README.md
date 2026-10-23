# Architecture Decision Records

This directory contains significant technical, architectural, infrastructure, and operational decisions.

## Index

| ADR | Decision | Status | Date |
|---|---|---|---|
| [ADR-001](ADR-001-custom-platform.md) | Build a custom outbound ops platform instead of Ansible/SSM/Datadog/Installator alone | Accepted | 2026-04-16 |
| [ADR-002](ADR-002-outbound-agent-initiated.md) | Agent-initiated outbound HTTP(S); control-plane never inbound | Accepted | 2026-04-16 |
| [ADR-003](ADR-003-control-plane-artifact-proxy.md) | All artifact bytes through control-plane; no pre-signed S3 to arena hosts | Accepted | 2026-07-20 |
| [ADR-004](ADR-004-json-state-store.md) | Persist control-plane state as a JSON file, not a database | Accepted | 2026-04-16 |
| [ADR-005](ADR-005-pm2-process-management.md) | PM2 as the production process manager (NSSM wraps PM2 on Windows) | Accepted | 2026-05-25 |
| [ADR-006](ADR-006-operator-gate-and-auto-accept.md) | Operator is the safety mechanism; auto-accept-on-timeout is intended | Accepted | 2026-05-14 |
| [ADR-007](ADR-007-operator-auth-ladder.md) | Portal auth: auth-service, else Cognito, else bearer | Accepted | 2026-06-29 |
| [ADR-008](ADR-008-package-command-model.md) | Package = zip/folder; command = entry; materialize whole package | Accepted | 2026-05-14 |
| [ADR-009](ADR-009-single-in-flight-job.md) | One in-flight job per host; no unattended execution retry | Accepted | 2026-05-14 |
| [ADR-010](ADR-010-dual-log-upload-modes.md) | Log upload: direct S3 or via control-plane | Accepted | 2026-04-16 |
| [ADR-011](ADR-011-gha-ssm-deploy.md) | GitHub Actions OIDC → S3 → SSM → PM2 | Accepted | 2026-05-25 |
| [ADR-012](ADR-012-windows-and-linux.md) | Dual OS agents; agent-ui Windows-only | Accepted | 2026-04-16 |
| [ADR-013](ADR-013-s3-files-service.md) | Standalone `s3-files` service for operator S3 browse (not a CP plugin) | Accepted | 2026-08-31 |
| [ADR-014](ADR-014-one-job-per-host.md) | One job document per host; multi-target POST fans out | Accepted | 2026-09-09 |
| [ADR-015](ADR-015-injecto-stat-separate-idp.md) | Injecto stat and infra may use different Cognito pools; stat forwards with an infra Bearer token | Accepted | 2026-09-15 |
| [ADR-016](ADR-016-prod-alb-https.md) | Production control-plane at `https://infra.virtualott.com` (ALB + ACM, Node :3000) | Accepted | 2026-09-16 |
| [ADR-017](ADR-017-catalog-tags-virtual-folders.md) | Package tags are virtual folders in the catalog UI; S3 zip layout stays flat | Accepted | 2026-09-16 |
| [ADR-018](ADR-018-agent-sleep-windows.md) | Windows Quiet Mode keeps a cheap keepalive; Quiet Hours and Enable Quiet Mode Now; jobs resume after | Accepted | 2026-10-14 |

## Status values

- Proposed
- Accepted
- Rejected
- Superseded
- Deprecated

## When to create an ADR

Create an ADR when future engineers or AI agents may reasonably ask:

> Why did we choose this?

Do not create ADRs for routine implementation details.

## Naming

`ADR-###-short-kebab-case-title.md`

## Template

Copy `ADR-TEMPLATE.md`.
