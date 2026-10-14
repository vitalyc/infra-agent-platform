# ADR-017: Catalog tags as virtual folders

- Status: Accepted
- Date: 2026-09-16
- Related: [ADR-008](ADR-008-package-command-model.md), [`docs/schemas/commands.manifest.schema.json`](../schemas/commands.manifest.schema.json)

## Context

The operator Queue package job UI listed every command from every zip in one select. Package identity (`package_key`) and the on-disk/S3 catalog (`commands/*.zip`, `commands/win/`, `commands/AL2023/`) are shared by lab and production. Operators need folders (Injecto, Jobber, Common, later Render box) and human descriptions. The same package must be able to appear in more than one folder. Nested paths such as `jobber/utils` should render as a tree.

Control-plane must not infer host role (`host_type`) to hide packages. The person at the keyboard knows which folder to open.

## Options considered

### Option 1 — Physical nested folders under `commands/`

Pros: matches a filesystem mental model.

Cons: S3 index only lists catalog root plus `win` / `AL2023`. Nested keys disappear from today’s production plane. One zip cannot live in two folders without copies. `package_key` and agent download URLs would change.

### Option 2 — Host-intelligent catalog (show Injecto packages only on Injecto hosts)

Pros: shorter lists.

Cons: Jobber hosts also have Injecto installed. Infra still needs `common` packages on those boxes. Wrong guesses hide the command the operator wanted.

### Option 3 — Optional tags in `commands.json`; virtual folders in the UI (chosen)

Pros: additive `schema_version` 1 fields; old plane ignores unknown JSON; zip keys stay put; one package, many folders; `audience=injecto` can alias a tag prefix.

Cons: tags are a convention operators must maintain; unrebuilt zips need fallback tags.

## Decision

Keep zip layout and `package_key` unchanged.

Add optional package-level `display_name`, `description`, and `tags` to `commands.json` (`schema_version` remains 1). Tags are virtual folder paths (`common`, `injecto`, `jobber`, `jobber/utils`), 1–3 lowercase segments of `[a-z0-9][a-z0-9_-]*`. Invalid tags are dropped. Empty tags fall back to `injecto` when `package_key` starts with `injecto-`, else `common`.

`GET /api/v1/packages` returns those fields. Optional `tag=` filters by prefix (`jobber` includes `jobber/utils`). `audience=injecto` stays as an alias for `tag=injecto`, plus the existing `injecto-*` key fallback. The portal Queue package job UI is folder tree → package card → command. It does not filter by `host_type`.

## Why

Lab and prod share one commands catalog. Physical nesting or renamed keys would hide packages from the current production plane. Tags inside the zip are ignored by old control-plane and used by the new UI.

## Trade-offs

Gained: readable operator catalog without a second S3 tree.

Gave up: plane will not hide Jobber commands on a live Injecto PC. Operators pick the folder.

## Consequences

Do not move zip objects into product folders. Do not bump `schema_version` for additive fields. Stat can keep `?audience=injecto`. Script Maker is unchanged in this decision.

## Follow-up

Rebuild and upload existing zips to the same S3 keys so production UI sees copy and tags. Reuse the folder picker in Script Maker later if needed.
