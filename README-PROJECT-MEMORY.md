# Project Memory Full Migration Kit

This package migrates `infra-agent-platform` from its existing documentation layout to a canonical persistent-memory structure shared by humans and AI agents.

## Install

Copy/extract the CONTENTS of this package into the ROOT of the existing repository.

Expected structure:

```text
infra-agent-platform/
├── AGENTS.md
├── CLAUDE.md
├── BOOTSTRAP_PROMPT.md
├── CHAT_HISTORY_IMPORT_PROMPT.md
├── .cursor/
│   └── rules/
│       └── project-memory.mdc
└── docs/
    ├── PROJECT.md
    ├── ARCHITECTURE.md
    ├── decisions/
    ├── history/
    └── diagrams/
```

## Important

This is NOT an additive documentation template.

Cursor is instructed to perform a full migration:
- read existing docs
- move useful knowledge into canonical docs
- remove duplicated project-level documentation
- delete obsolete/migrated old docs
- preserve only genuinely local/component-specific documentation
- fix links
- leave one coherent documentation system

Git is the safety net.

## Pass 1 — Cursor full migration

Open the repository in Cursor.

Prompt:

`Read BOOTSTRAP_PROMPT.md and execute it fully. This is a documentation migration. Do not modify functional code.`

Review the migration report before committing.

## Pass 2 — Historical AI chats

After Pass 1, use an AI assistant that has access to historical project chats.

Prompt:

`Read CHAT_HISTORY_IMPORT_PROMPT.md and use our historical infra-agent-platform conversations to fill missing rationale and architectural history.`

## Pass 3 — Human review

Review:
- `PROJECT.md`
- `ARCHITECTURE.md`
- ADR index and ADRs
- project history
- preserved local docs
- unresolved questions

Only commit after the result is accurate and coherent.

## Ongoing rule

After migration, every AI agent follows `AGENTS.md`.

Project-level knowledge should be updated during normal work rather than reconstructed later.
