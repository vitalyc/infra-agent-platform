# ADR-008: Package and command model

- Status: Accepted
- Date: 2026-05-14
- Related: [ADR-003](ADR-003-control-plane-artifact-proxy.md), [`docs/schemas/commands.manifest.schema.json`](../schemas/commands.manifest.schema.json)

## Context

Installers are not a single exe: sibling data files, patches, and scripts must resolve relative to a package root. Operators need a catalog of runnable entry points (`cudasnik/update_1.3.6.8`).

## Options considered

### Option 1 — Push a single exe URL and run it

Pros: simple.

Cons: sibling files break; no catalog; no integrity of a whole tree.

### Option 2 — Package = zip or folder; command = `.exe`/`.bat`/`.cmd` (and scripts) inside; materialize the **entire** package; cwd = package root (chosen)

Pros: matches how vendor installers are shipped; sha256 on zips; optional `commands.json` manifest.

Cons: large downloads; extract/cache complexity.

### Option 3 — Require manifest from day one vs scan zip roots

Scan-only is allowed for internal packages. Manifest preferred for security/UX. **Not closed.**

## Decision

`command_ref` = `package_key` + `/` + logical name. Agent downloads/verifies/extracts, then spawns only paths under the extract root. Injecto multi-step work is a separate job type `injecto_recipe` that **calls** the same package runner per step (merge to one `steps[]` type is roadmap, not done).

## Why

Install-operations design (May 2026). Working directory at package root so `*.data` / `*.bin` resolve.

## Trade-offs

Two job runners share most of the machinery. `s3_tree` (Injecto versions/models) is a second delivery mode without zip sha256.

## Consequences

Keep path sandboxing. Do not execute from a partial extract. SYSTEM/PM2 execution is the default — GUI installers that require the interactive session are a follow-up, not current.
