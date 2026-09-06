# AI Agent Instructions

This repository uses persistent project documentation as shared memory between humans and AI coding agents.

The documentation is part of the product and MUST be kept consistent with significant architectural, product, infrastructure, and operational decisions.

## Core principle

Chat history is temporary context.

Repository documentation is persistent project memory.

Do not assume that previous chat history is available. Important project knowledge must be distilled into the repository documentation.

## Start of every significant session

Before making substantial changes, read:

1. `docs/PROJECT.md`
2. `docs/ARCHITECTURE.md`
3. `docs/decisions/README.md`
4. Relevant ADRs for the area being modified
5. Recent entries in `docs/history/` when relevant

The repository documentation is the source of truth for project-level context.

## Canonical documentation model

Each category of knowledge has one canonical home.

- `README.md`
  - concise human entry point
  - what the project is
  - how to get started
  - links to canonical documentation
  - do not duplicate architecture or decision rationale here

- `docs/PROJECT.md`
  - project purpose
  - problem being solved
  - goals
  - non-goals
  - users/operators
  - scope
  - constraints
  - success criteria
  - current high-level state
  - near-term roadmap

- `docs/ARCHITECTURE.md`
  - current architecture only
  - components
  - data flow
  - communication model
  - deployment topology
  - security boundaries
  - observability
  - failure/recovery behavior
  - current architectural constraints

- `docs/decisions/ADR-*.md`
  - significant technical/architectural/operational decisions
  - alternatives
  - rationale
  - trade-offs
  - consequences

- `docs/history/YYYY-MM.md`
  - concise chronological record of meaningful milestones and architecture evolution

- `docs/diagrams/`
  - source-controlled architecture diagrams that are too large for `ARCHITECTURE.md`

- Local/component documentation
  - may remain near a component only when it is genuinely local:
    installation steps, operational commands, component-specific API usage,
    troubleshooting, or implementation-specific guidance
  - project-level architecture, rationale, goals, or history must not be duplicated there

- Git history
  - exact code-level changes

## Documentation responsibilities

### Update `docs/PROJECT.md` when

- project goals change
- scope or non-goals change
- major capabilities are added or removed
- important product concepts change
- target users or operational goals change

### Update `docs/ARCHITECTURE.md` when

- components are added or removed
- communication between components changes
- deployment topology changes
- data flow changes
- security boundaries change
- infrastructure architecture changes
- important runtime responsibilities change

`ARCHITECTURE.md` describes the CURRENT system. Do not use it as a historical log.

### Create or update an ADR when

A significant technical, architectural, operational, or platform decision is made.

Examples:
- build vs buy
- protocol selection
- database choice
- authentication strategy
- deployment strategy
- service-management strategy
- communication model
- security model
- hosting topology
- observability strategy
- major dependency/platform choice
- compatibility/versioning strategy

Do NOT create ADRs for routine implementation details.

### Update `docs/history/` when

A meaningful project milestone or architectural change occurs.

History explains WHAT changed and WHEN.

ADR explains WHY.

## During architecture discussions

If a discussion results in a significant decision:

1. Identify that an architectural decision has been made.
2. Create or update the appropriate ADR.
3. Update `ARCHITECTURE.md` if the current architecture changed.
4. Update `PROJECT.md` only if goals/scope changed.
5. Add a short history entry if the change is significant.

Do this as part of the same work even if the user did not explicitly request documentation.

## Documentation migration rule

This repository follows a SINGLE-SOURCE-OF-TRUTH model.

Do not preserve duplicate project-level documentation for convenience.

When migrating or restructuring documentation:

1. Read the existing document.
2. Classify each useful piece of information.
3. Move or merge that information into the correct canonical location.
4. Remove duplicated, obsolete, or contradictory text.
5. Delete the old document if no unique useful content remains.
6. Preserve a local/component document only when it has a clear local purpose.
7. Replace duplicated global explanations in local docs with links to canonical docs.
8. Fix all links after moves/deletions.
9. Never keep both old and new versions of the same project-level documentation.

## Documentation principles

- Keep documentation concise.
- Document decisions and reasoning, not conversations.
- Do not store complete chat transcripts.
- Do not document every code change.
- Prefer diagrams and short explanations for architecture.
- Use links between related documents.
- Never invent reasons for historical decisions.
- If rationale is unknown, write `Reason not documented`.
- Separate confirmed facts from assumptions.
- Mark uncertain historical reconstruction explicitly.
- Prefer updating existing canonical docs over creating redundant new ones.

## Historical reconstruction

When reconstructing history from chats, commits, tickets, or existing files:

1. Extract durable project knowledge only.
2. Do not copy raw conversations.
3. Distinguish:
   - confirmed fact
   - likely inference
   - unknown
4. If a decision is visible but the reason is missing, record the decision and mark the rationale as undocumented.
5. Create ADRs only when there is enough evidence that a meaningful decision occurred.
6. Update architecture to describe the current state, not every historical state.
7. Put chronology in `docs/history/`.

## Before completing significant work

Check:

- Does `ARCHITECTURE.md` still describe reality?
- Was an important decision made?
- Should an ADR exist?
- Did project scope change?
- Is a history entry useful?
- Are there outdated or contradictory docs?
- Is the same project-level information duplicated elsewhere?
- Are links valid after any documentation move?

If yes, fix it as part of the same change.

## Writing style

Use clear technical English.

Prefer:
- short sections
- bullet points
- diagrams
- tables where useful
- concrete reasoning
- explicit trade-offs

Avoid:
- marketing language
- vague claims
- long narrative prose
- duplicated explanations
