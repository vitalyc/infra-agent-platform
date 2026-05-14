# Command packages (catalog root)

This directory is the **default local catalog** for `package_command` jobs.

## Layout

- **`{name}.zip`** — one package per zip; `{name}` becomes `package_key`. Only **root-level** `*.exe`, `*.bat`, `*.cmd` inside the zip are listed as runnable commands.
- **`{name}/`** (optional) — a folder package for **discovery only** today: commands are listed from **non-recursive** files in that folder. The agent still downloads a **zip** artifact; for folder-only packages use a zip with the same stem (`{name}.zip`) next to the folder or instead of it.

## Smoke test

The in-repo smoke zip also lives under `fixtures/` for backwards compatibility. You can copy or symlink `fixtures/package-command-smoke.zip` to `commands/smoke.zip` to try the generic bundle URL:

`GET /api/v1/agents/{agent_id}/command-bundles/smoke.zip`

Configure another root with **`CONTROL_PLANE_COMMANDS_DIR`** in control-plane `.env` (absolute path).
