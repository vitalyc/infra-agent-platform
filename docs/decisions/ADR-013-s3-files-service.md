# ADR-013: Standalone S3 file-manager service

- Status: Accepted
- Date: 2026-08-31
- Related: [ADR-007](ADR-007-operator-auth-ladder.md), [ADR-003](ADR-003-control-plane-artifact-proxy.md)

## Context

Operators need a browser UI to list, download, upload, and delete objects in an S3 bucket. The Operations Portal already has a product Web Component slot (`vo-hbs-hosts`) and already talks to S3 for logs and artifact proxying.

The file manager is a different product surface from fleet inventory/jobs. Growing control-plane with another operator app would couple IAM, deploy, and failure domains.

## Options considered

### Option 1 — APIs + WC inside control-plane

Pros:
- Reuses portal shell, cookies, and deploy host
- One process for operators to reach

Cons:
- Grows the CP monolith (already a large hand-rolled router)
- File-manager IAM and bandwidth share the job/heartbeat process
- A bucket browse UI is not a fleet feature

### Option 2 — Standalone service at repo-root (chosen)

Pros:
- Same layout as `agent-service` / `control-plane` (own `package.json`, port, PM2 name)
- Same S3 buckets and prefixes as control-plane (commands, installator, models, logs)
- Same auth-service humans; admin vs read-only enforced in this process
- Can later be linked from the portal without moving the backend

Cons:
- Another process and listen port to run
- Duplicate auth BFF (product services stay standalone; they do not import `control-plane/src`)

### Option 3 — Pre-signed S3 / AWS console

Pros: no app to write.

Cons: operators would need AWS console access; does not reuse auth-service RBAC; inconsistent with cookie-session apps.

## Decision

Add top-level `s3-files/`: Node HTTP service + `vo-s3-files` Web Component.

- Authenticated users: list and download
- Admin (`S3_FILES_ADMIN_ROLES`, default `admin`, `infra-admin`): upload, delete, create folder marker
- Bytes flow through this service (no pre-signed URLs). That is a browser/operator tool, not arena-host artifact delivery; ADR-003 is unchanged
- S3 locations are the **same buckets and prefixes control-plane already uses** (`CONTROL_PLANE_COMMANDS_S3_*`, `CONTROL_PLANE_INSTALLATOR_DATA_S3_*`, `CONTROL_PLANE_MODELS_S3_*`, `CONTROL_PLANE_LOGS_S3_*`). The UI switches among those roots; it is not a separate bucket.
- Auth: auth-service if `AUTH_SERVICE_BASE_URL` is set, else bearer `S3_FILES_UI_TOKEN` for local/dev
- Product id default `s3-files`; `/me` also tries `control-plane` / `infra-admin` so existing portal users work before a dedicated product is registered

## Why

Separate process and IAM from fleet control. Reuse the same people and the same WC UI pattern as HBS Hosts without putting another app inside control-plane.

## Trade-offs

Gained: isolation, a small RBAC surface, independent deploy (own tarball and workflow, same EC2 as control-plane).

Gave up: an extra process and listen port; duplicated auth BFF code; control-plane now has a narrow reverse-proxy for `/api/v1/files*` so the portal can stay same-origin.

## Consequences

- New listen port (default `8091`)
- Instance role must allow the same buckets control-plane already uses (commands, installator-data, models, logs), plus `infra-agent-platform-packages` for installer zips
- Control-plane artifact/log S3 paths stay on control-plane
- GitHub Actions **Deploy s3-files** (same EC2 as control-plane, `/opt/s3-files`, PM2 `infra-s3-files`). First deploy copies `s3-files/env.default` to `shared/.env`.
- Portal Products → **S3 Files** loads `vo-s3-files` (default root: Agent installer, `s3://infra-agent-platform-packages/infra-agent/`). `/portal/agent-install` redirects there. Control-plane proxies file APIs to `S3_FILES_ORIGIN` (default `http://127.0.0.1:8091`) with the operator's cookies. Both processes must be running for that page. That prefix is operator download/upload only; arena hosts do not fetch from it. **Deploy control-plane** upserts that origin into `/opt/control-plane/shared/.env`.

## Follow-up

- Register a dedicated auth-service product if aliasing to `control-plane` should stop
