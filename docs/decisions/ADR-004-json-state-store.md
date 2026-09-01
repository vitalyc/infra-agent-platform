# ADR-004: JSON file as control-plane store

- Status: Accepted
- Date: 2026-04-16
- Related: `docs/PROJECT.md` (roadmap: SQLite)

## Context

Control-plane needs to survive process restart with agents, tags, jobs, and UI views.

## Options considered

### Option 1 — In-memory Maps + JSON file flush (chosen)

Pros: zero extra runtime dependency; easy to inspect `control-plane-state.json`.

Cons: whole-file synchronous `writeFileSync` while dirty (default every 5s); single-process only; job logs grow inline; measured ~296 KB for **one** agent in July 2026 review; not proven at 50–200 hosts.

### Option 2 — SQLite

Pros: one file, queries for `retry_after` / queue views / retention; concurrent readers.

Cons: another moving part.

Why SQLite was not chosen initially: **Reason not documented**.

### Option 3 — Postgres / DynamoDB

Pros: multi-instance, scale.

Cons: operational cost for a small fleet tool.

## Decision

Ship with JSON state (`CONTROL_PLANE_STATE_FILE`). Job history is bounded (`CONTROL_PLANE_JOB_RETENTION_MAX`, `CONTROL_PLANE_JOB_RETENTION_MS`, `CONTROL_PLANE_JOB_LOG_MAX_CHARS`) as of 2.1.1.

## Why

Reason not documented for the original choice. Later comments in `config.js` document why job retention exists (store is fully resident and rewritten each flush).

## Trade-offs

Simple ops vs scale and dual-process safety. Two instances silently clobber the file.

## Consequences

SQLite (or equivalent) is an explicit roadmap item before treating 50–200 hosts as a proven target. Do not add a second CP replica on the current store.
