# Auth Service Vision (Preparation Notes)

Target auth architecture. Current ladder and rationale: [ADR-007](../../docs/decisions/ADR-007-operator-auth-ladder.md). System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

## Why this exists

Today `control-plane` authenticates users directly against Cognito.  
In the target architecture, authentication and user profile resolution move to a dedicated auth service.

This document fixes the external contract direction so UI/API code can stay stable while backend auth internals evolve.

## Target architecture

- A standalone auth service becomes the single identity entry point.
- The auth service can connect to multiple identity sources (multiple Cognito pools/accounts, per tenant/company).
- Product services (like `control-plane`) do not know Cognito details.

## Tenancy direction

Example tenant model:

- `NBA` -> Cognito managed in NBA account
- `ESPN` -> Cognito managed in ESPN account
- internal/admin -> Cognito managed in our account

The auth service selects/queries the correct provider and returns one normalized user identity.

## Stable application contract

Applications should depend on an auth client/facade contract, not Cognito primitives.

Required operations:

- `login({ username, password, tenantHint? })`
- `refresh({ refreshToken, username?, tenantHint? })`
- `verifyToken(req, res, next)` (middleware/adapter form)
- `buildUserProfile({ claims, attributes, groups })`

Expected normalized user shape:

```json
{
  "username": "string|null",
  "preferred_username": "string|null",
  "name": "string|null",
  "email": "string|null",
  "display_name": "string",
  "groups": ["..."]
}
```

## Current preparation completed

- `@tgitech/cognito-auth` now exposes `createAuthFacade(...)` with this stable contract.
- `control-plane` switched to facade-based calls (`login`, `refresh`, `verifyToken`, `buildUserProfile`).
- Cognito-specific fallback (`GetUser`) remains internal implementation detail in `control-plane` for now.

## Migration plan to real auth service

1. Implement standalone auth service with same external contract.
2. Add a new provider mode in the auth library/client that calls auth service HTTP endpoints.
3. Keep `control-plane` unchanged except config switch (provider/endpoint).
4. Gradually remove direct Cognito dependencies from product services.

## Non-goals (for now)

- No full SSO discovery UX yet.
- No cross-tenant account linking yet.
- No final RBAC policy engine design in this doc.

