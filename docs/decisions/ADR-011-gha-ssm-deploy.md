# ADR-011: GitHub Actions + S3 + SSM deploy

- Status: Accepted
- Date: 2026-05-25
- Related: [ADR-005](ADR-005-pm2-process-management.md), [`deploy/README.md`](../../deploy/README.md)

## Context

Need a repeatable release of agent-service (many hosts) and control-plane (one host) onto existing EC2 that already run TGI apps.

## Options considered

### Option 1 — Copy the auth-service pattern: GHA OIDC, tarball to S3, SSM Run Command, PM2 symlink releases (chosen)

Pros: operators already know it; OIDC avoids long-lived AWS keys in GitHub; SSM works on our EC2.

Cons: does not deploy **arena** PCs (those get agent via package_command / manual once the outbound channel exists). GitHub `environment:` must exist or the workflow fails.

### Option 2 — SSH/Ansible from CI

Cons: same inbound problem; different from sister services.

## Decision

- Agent: `.github/workflows/deploy.yml` on `deploy-*` or `workflow_dispatch`.
- Control-plane: `.github/workflows/deploy-control-plane.yml` manual, `PLANE_INSTANCE_ID`.
- s3-files: `.github/workflows/deploy-s3-files.yml` manual, same `PLANE_INSTANCE_ID`, install root `/opt/s3-files`. First deploy seeds `shared/.env` from `s3-files/env.default` (same values as local).
- Bucket `deployment-storage-988025273188-us-east-1-an`, region `us-east-1`.
- Keep last 10 releases; `current` symlink; shared `.env` outside the release.

## Why

“Same GitHub Actions variables and flow as auth-service” (deploy README). Why that family of tools originally: **Reason not documented** beyond consistency.

## Trade-offs

CI agent tarball excludes `agent-ui`. Windows first-time still needs Node + `pm2-windows` + SSM. Workflow health port for control-plane defaults to **80** if `CONTROL_PLANE_PORT` is unset — easy to mismatch local default 8090.

## Consequences

EC2 must be SSM Online. Tags (`app` / `environment`) only affect **discovery**; they do not make SSM work. `s3-files` uses this same pattern on the control-plane host (`/opt/s3-files`, PM2 `infra-s3-files`); it is not bundled into the control-plane tarball.
