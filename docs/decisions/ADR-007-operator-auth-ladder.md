# ADR-007: Operator authentication ladder

- Status: Accepted
- Date: 2026-06-29
- Related: `control-plane/docs/auth-service-vision.md`

## Context

The Operations Portal must authenticate humans. Identity may live in our Cognito pool today and in a dedicated auth-service (multi-pool / tenant) later.

## Options considered

### Option 1 — Cognito cookies only

Pros: implemented via `@tgitech/cognito-auth`.

Cons: product services learn Cognito details; multi-tenant (NBA vs ESPN pools) does not fit.

### Option 2 — Dedicated auth-service as the identity entry (target)

Pros: stable `login` / `refresh` / `verifyToken` / `buildUserProfile` contract; CP does not know pool IDs.

Cons: another service to run. Migration is in progress (`AUTH_SERVICE_BASE_URL`).

### Option 3 — Shared bearer `CONTROL_PLANE_UI_TOKEN` / debug token

Pros: local/dev without IdP.

Cons: not production-grade; debug token had a hardcoded default (`debug-token`) until July 2026 — now unset means debug routes 404.

## Decision

Runtime ladder in control-plane:

1. Auth-service if `AUTH_SERVICE_BASE_URL` is set
2. Else Cognito if `COGNITO_POOL_ID` + `COGNITO_CLIENT_ID` are set (admin group `COGNITO_ADMIN_GROUP`, code default **`control-plane`**)
3. Else legacy bearer UI token

Machine caller (Injecto stat), checked **before** that ladder: `CONTROL_PLANE_INTEGRATION_TOKEN` Bearer if configured. Unset → not accepted. See [ADR-015](ADR-015-injecto-stat-separate-idp.md).

CP calls an auth **facade** (`createAuthFacade`) so the portal contract stays stable while the backend moves.

## Why

Vision doc: product services should not know Cognito primitives; tenancy will need multiple pools. Why Cognito was first: **Reason not documented** beyond “existing TGI stack.”

## Trade-offs

Three mechanisms in one process during migration. Debug routes kept for POC when a token **is** configured.

## Consequences

Finish auth-service cutover, then drop direct Cognito from control-plane. Do not restore a default debug token.

Injecto control (stat) is a **separate** identity domain and may use another Cognito pool. That caller authenticates to infra with `CONTROL_PLANE_INTEGRATION_TOKEN`, not with Injecto UI cookies. See [ADR-015](ADR-015-injecto-stat-separate-idp.md).
