# ADR-015: Injecto control (stat) uses a separate IdP from infra

- Status: Accepted
- Date: 2026-09-15
- Related: [ADR-007](ADR-007-operator-auth-ladder.md), [`control-plane/docs/operator-integration-api.md`](../../control-plane/docs/operator-integration-api.md)

## Context

Injecto Dashboard UI already authenticates to the Injecto control server (**stat**). Install jobs for arena hosts run on infra control-plane (`http://vtest.tgirb.com` in lab).

Infra and stat **may be attached to different Cognito user pools**. A session or JWT issued for one pool is not valid on the other.

## Options considered

### Option 1 — Shared Cognito (one pool for Injecto UI and infra portal)

Pros: browser cookies could hit both origins (still CORS, but one identity).

Cons: couples product identity to the fleet tool. Pools already differ in some deployments.

### Option 2 — Injecto UI calls infra directly with the Injecto Cognito session

Pros: no extra hop.

Cons: infra rejects the token when the pool is not infra’s. CORS on a browser call to control-plane. Wrong trust boundary.

### Option 3 — Stat forwards to infra with an infra-issued Bearer token

Pros: Injecto UI keeps talking only to stat. Infra auth stays infra’s (`CONTROL_PLANE_INTEGRATION_TOKEN` Bearer, independent of portal Cognito / auth-service). Works when Cognito pools differ.

Cons: operators must issue `CONTROL_PLANE_INTEGRATION_TOKEN` to stat. Stat is a trusted caller of the operator API.

## Decision

**Option 3.** Path:

```text
Injecto UI  →  Injecto control (stat)  →  infra control-plane
               Injecto IdP session        Authorization: Bearer <CONTROL_PLANE_INTEGRATION_TOKEN>
```

Stat holds `CONTROL_PLANE_INTEGRATION_TOKEN` and relays package list, `POST /jobs`, and job status/log. Infra does not accept Injecto Cognito cookies. The integration token is accepted even when `AUTH_SERVICE_BASE_URL` is set.

## Why

Infra and stat can be joined to **different Cognito pools**. Identity is not shared, so the UI session cannot be reused against infra.

## Trade-offs

Install integration is an explicit token grant to stat, not SSO across products.

## Consequences

- Document and sample the operator API as **Bearer-only** for this caller ([`operator-integration-api.md`](../../control-plane/docs/operator-integration-api.md)).
- Do not design Injecto UI → infra as a browser session.
- Do not treat merging Cognito pools as a prerequisite for Injecto remote install.
