# Historical Chat Import Prompt

Use this prompt with an AI assistant that has access to historical conversations about `infra-agent-platform`, AFTER Cursor has completed the full documentation migration.

---

You have access to historical conversations about `infra-agent-platform` and to the current migrated repository documentation.

Your task is to enrich the canonical persistent project memory using information that exists in historical chats but is missing from the repository evidence.

## First

Read:

- `AGENTS.md`
- `docs/PROJECT.md`
- `docs/ARCHITECTURE.md`
- `docs/decisions/README.md`
- all relevant ADRs
- relevant `docs/history/` entries
- the migration report / unresolved questions from Pass 1 if available

Then review historical conversations specifically related to `infra-agent-platform`.

## Goal

Recover durable project knowledge such as:

- original motivation
- why the project was built
- architecture reasoning
- build-vs-buy discussions
- rejected alternatives
- operational constraints
- infrastructure decisions
- security decisions
- deployment decisions
- trade-offs
- lessons from production incidents
- reasons for later architecture changes
- why specific tools/platforms were chosen or rejected

## Rules

1. Do not paste chat transcripts.
2. Distill discussion into concise project knowledge.
3. Update canonical docs instead of duplicating information.
4. Create ADRs only for significant decisions.
5. Never invent missing reasoning.
6. If different chats contradict each other, preserve uncertainty and flag it.
7. Current architecture belongs in `ARCHITECTURE.md`.
8. Historical chronology belongs in `docs/history/`.
9. Decision rationale belongs in ADRs.
10. Goals/scope belong in `PROJECT.md`.
11. Do not re-create documentation files deleted during migration unless there is a compelling local/component-specific reason.
12. Preserve the single-source-of-truth model.

## Special focus

Resolve questions marked:
- unknown
- uncertain
- `Reason not documented`
- historical rationale missing

by the repository migration pass.

## Final output

Report:

1. Historical knowledge added
2. ADRs created or improved
3. Unknown rationale successfully recovered
4. Uncertainties that remain
5. Contradictions found between historical discussion and current implementation
6. Any current documentation that should be revisited because the historical context changes its interpretation
