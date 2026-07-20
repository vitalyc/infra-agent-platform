# Injecto Installator cutover runbook

Full replacement of legacy Installator.exe + InstallatorService with infra-agent-platform.

## Components

| Legacy | Platform |
|--------|----------|
| Host status panel | `host_facts.injecto` + portal Hosts → Injecto tab |
| Package builder UI | Portal `/injecto/install` |
| Start / remote install | `injecto_recipe` / `package_command` jobs |
| User awareness | agent-ui approve + session-tasks HKCU helper |
| sendState FPS/temps | Injecto app-agent-client heartbeat ([injecto-live-metrics.md](injecto-live-metrics.md)) |
| Version / model / installer blobs | Platform **commands catalog** (disk or `CONTROL_PLANE_COMMANDS_S3_*`) |

## Legacy S3 sources

Do not treat `virtualott.com/installator/…` as the long-term store — blobs live here:

| Purpose | S3 |
|---------|-----|
| Injecto **versions** (setup + patches) | `s3://tgi-injecto-versions/Data/` |
| **Models** (ONNX / cook inputs) | `s3://tgi-prod-models/models/` |
| Other Installator assets (ML plugins, updates, scripts) | `s3://installator-data/` |

Migration = package those prefixes into `commands/win/<package_key>.zip` (or sync into the control-plane commands bucket). Details: [`packages/injecto-helpers/README.md`](../packages/injecto-helpers/README.md).

## Pre-flight (lab host)

1. Install/update **agent-service** (Windows NSSM) with `AGENT_TAG_PRODUCT=injecto`.
2. Install **agent-ui** launcher (`start.cmd`) at user logon — starts approve poller **and** `session-tasks.mjs`.
3. Build helpers: `packages\injecto-helpers\build.ps1` → ensure zip is in catalog.
4. Migrate at least one version from `s3://tgi-injecto-versions/Data/{name}/` into `commands/win/{name}.zip` with `commands.json`.
5. Confirm heartbeat shows `host_facts.injecto` (`GET …/v1/debug/heartbeat-payload` on agent).
6. Portal: open host → Injecto tab; queue recipe on `/injecto/install`; approve in agent-ui.

## Fleet roll-out

1. Deploy agent-service + agent-ui to Injecto PCs (pilot → all).
2. Dual-run: leave InstallatorService scheduled but stop using the legacy Installator UI for installs.
3. After recipe smoke on each site: disable InstallatorService scheduled tasks / session0 launchers.
4. Keep Installator.exe available read-only for one release as emergency local tool.
5. Point operators only at portal recipes; keep reading the three S3 buckets above until all needed artifacts are in the commands catalog (then IAM can drop Installator-only access if desired).

## Field mapping

| Installator field | Platform |
|-------------------|----------|
| Machine Name (descriptive) | Operator tag / comments (future); not auto-collected |
| BB Name / hostname | `host_facts.hostname` / `display_hostname` |
| IP | `host_facts.network.primary_ip` |
| Freq / FPS | App heartbeat counters ([injecto-live-metrics.md](injecto-live-metrics.md)) |
| Injecto / MediaLook / Plugin / BF / NVIDIA | `host_facts.injecto.*` |

## Rollback

- Re-enable InstallatorService scheduled task.
- Uninstall or stop agent package jobs (do not delete catalog zips).
- Portal recipes remain inert if no agent picks them up.
