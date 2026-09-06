# Full Documentation Migration Prompt for Cursor

Use this prompt once after copying this bootstrap package into the ROOT of the existing `infra-agent-platform` repository.

---

You are working inside the existing `infra-agent-platform` repository.

A new persistent project-memory documentation model has just been added.

This is a FULL DOCUMENTATION MIGRATION.

Your task is to inspect the repository, reconstruct the project at architecture level, migrate existing documentation into the new canonical structure, remove duplication, and leave the repository with ONE coherent documentation system.

Do NOT redesign the software.

Do NOT make functional code changes.

Code remains code. Documentation is what you are restructuring.

## Mandatory first step

Read and follow `AGENTS.md`.

Then inspect the repository thoroughly enough to understand:
- what the project does
- how it is currently structured
- how it is deployed
- how components communicate
- how it is operated
- what historical decisions can be supported by evidence

Review, as relevant:

- all README files
- all existing docs
- markdown/text design notes
- package manifests
- source-tree structure
- configuration
- deployment scripts
- CI/CD workflows
- infrastructure files
- service definitions
- API routes
- health endpoints
- installation/update mechanisms
- Git history if available
- comments that contain durable architectural reasoning

## Primary goal

Migrate useful project knowledge into the canonical structure:

- `README.md`
- `docs/PROJECT.md`
- `docs/ARCHITECTURE.md`
- `docs/decisions/README.md`
- `docs/decisions/ADR-*.md`
- `docs/history/YYYY-MM.md`
- `docs/diagrams/`

The final repository must NOT contain both an old documentation system and a new documentation system describing the same project-level concepts.

## Documentation migration — CRITICAL

This task is a documentation RESTRUCTURING and MIGRATION, not the addition of a second documentation layer.

For EVERY existing documentation file:

1. Read it.
2. Identify every piece of useful, still-relevant information.
3. Classify that information into its canonical destination.
4. Merge it into the canonical document.
5. Remove duplicate information.
6. Remove obsolete or contradictory information when the current code/config clearly disproves it.
7. Delete the old documentation file if all useful information has been migrated.
8. Preserve the old file only if it still serves a clear, local/component-specific purpose.
9. If preserved, remove global/project-level information duplicated elsewhere and replace it with links to canonical docs.
10. Fix all references/links affected by file moves or deletions.

Do not preserve a file merely because it already exists.

Git provides recovery. Prefer a clean migration over defensive duplication.

## Canonical ownership rules

### `README.md`

Keep or rewrite the root README as a SHORT human entry point only.

It may contain:
- one-paragraph project overview
- quick start / install / run instructions if appropriate
- repository structure summary
- links to canonical docs

It must NOT duplicate:
- full architecture
- ADR rationale
- long project history
- large conceptual explanations already owned by canonical docs

### `docs/PROJECT.md`

Move/merge:
- why the project exists
- problem statement
- goals
- non-goals
- users/operators
- core capabilities
- scope
- constraints
- success criteria
- high-level current state
- near-term roadmap

### `docs/ARCHITECTURE.md`

Move/merge CURRENT architecture:
- components
- responsibilities
- communication
- data flow
- deployment topology
- security boundaries
- observability
- failure/recovery behavior
- architectural constraints

Do not preserve obsolete historical architecture here.

Use Mermaid diagrams where useful.

### `docs/decisions/`

Create ADRs for meaningful decisions where evidence exists.

Potential categories include, but are not limited to:
- why a custom infra-agent-platform exists
- build vs buy
- platform-to-agent communication model
- agent installation/update model
- service-management approach
- authentication/security model
- AWS deployment model
- health monitoring
- CI/CD strategy
- Windows/Linux support strategy
- command execution model
- rollback/recovery strategy
- storage/database decisions
- dependency/platform choices

Do not assume these decisions exist. Verify from evidence.

Do not invent historical rationale.

If the decision is visible but the reason is unknown, write:

`Reason not documented`

### `docs/history/`

Create concise milestone history.

Focus on:
- initial project creation
- major architecture changes
- infrastructure migrations
- deployment model changes
- important operational fixes
- major capability additions
- meaningful reversals/superseded decisions

Do not convert every Git commit into history.

### `docs/diagrams/`

Move useful architecture diagrams here when appropriate.

Prefer Mermaid source when possible.

If an existing diagram is current and useful, preserve it in an appropriate canonical location.

If obsolete, remove it.

## Local/component documentation

Local docs MAY remain near source when they genuinely serve a local purpose, such as:

- component installation
- local development commands
- component-specific API usage
- troubleshooting
- operational runbooks
- environment-specific instructions

However:

- project goals belong in `PROJECT.md`
- global architecture belongs in `ARCHITECTURE.md`
- rationale belongs in ADRs
- chronology belongs in `history/`

If a component README currently contains both local instructions and global architecture:
1. keep the local instructions
2. migrate the global information
3. replace duplicated global text with links to canonical docs

## Contradictions

When documentation conflicts with current code/config:

1. Investigate.
2. Prefer current code/config as evidence of current behavior.
3. Preserve historical information only if useful and place it in history/ADR.
4. Explicitly report uncertainty.
5. Never silently invent an explanation.

## Cleanup pass — REQUIRED

After migration, perform a repository-wide documentation cleanup.

Search for:
- `.md`
- `.txt`
- design/notes docs
- duplicated architecture explanations
- old project summaries
- stale setup docs
- obsolete diagrams
- broken links

Then:

- consolidate duplicate project-level knowledge
- delete obsolete migrated docs
- remove stale copies
- repair links
- ensure canonical docs are internally consistent
- ensure important information was not lost
- ensure local docs do not re-explain global architecture unnecessarily

The desired result is a CLEAN DOCUMENTATION ARCHITECTURE, not more documentation.

## Do not modify functional code

Do not change application behavior.

Allowed non-functional changes:
- documentation files
- documentation links
- comments only when necessary to remove misleading documentation
- doc navigation
- Mermaid diagrams

If you discover code problems, list them in the final report but do not fix them as part of this task.

## Historical uncertainty

This is only Pass 1.

Some historical rationale may exist only in old ChatGPT, Claude, Cursor, Asana, or human conversations.

For missing rationale:
- do not guess
- mark it clearly
- collect the question for Pass 2

Example:

`Why was PM2 selected instead of NSSM/Windows Service? — Reason not documented in repository evidence.`

## Final validation

Before finishing, verify:

- there is one canonical source for each project-level topic
- old duplicate docs are removed
- root README is concise
- architecture describes current reality
- ADR index is current
- history is concise
- links are valid
- no important old documentation was discarded without migration
- preserved component docs have a clear local reason to exist

## Final report

Provide a concise migration report containing:

1. Canonical documents created or rewritten
2. Existing documentation files migrated
3. Existing documentation files deleted after migration
4. Existing documentation intentionally preserved, with WHY
5. ADRs created
6. Duplicate or obsolete information removed
7. Documentation links repaired
8. Important facts discovered
9. Important unknowns / missing rationale
10. Questions that should be answered from historical ChatGPT / Claude / Cursor / Asana discussions
11. Contradictions found between old docs and current code/config
12. Any files you were uncertain whether to delete

Do not guess answers to unresolved historical questions.

Those questions will be used during Pass 2 with historical AI conversations.
