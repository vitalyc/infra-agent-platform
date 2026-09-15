# Injecto Installator cutover runbook

Local ops for replacing Installator.exe + InstallatorService. Platform context: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Metrics client: [`agent-service/docs/injecto-live-metrics.md`](../../agent-service/docs/injecto-live-metrics.md). Helper package: [`packages/injecto-helpers/README.md`](../../packages/injecto-helpers/README.md). Injecto control (stat) HTTP (Bearer token; lookup, list Injecto zips, queue `package_command`, poll job log): [`operator-integration-api.md`](operator-integration-api.md). Sample standing in for stat: [`samples/injecto-package-install.html`](samples/injecto-package-install.html).

## Components

| Legacy | Platform |
|--------|----------|
| Host status panel | `host_facts.injecto` + portal Hosts → Injecto tab |
| Package builder UI | Portal `/injecto/install` |
| Start / remote install | `injecto_recipe` / `package_command` jobs |
| User awareness | agent-ui approve + session-tasks HKCU helper |
| sendState FPS/temps | Injecto app-agent-client heartbeat |
| Version / model / installer blobs | Live `s3://installator-data/versions/` for Download/Install + Patch; other assets via commands catalog |

## Legacy S3 sources

Do not treat `virtualott.com/installator/…` as the long-term store — blobs live here:

| Purpose | S3 |
|---------|-----|
| Injecto **versions** (setup + patches) | `s3://installator-data/versions/` (portal lists live; agent syncs files via CP proxy) |
| **Models** (ONNX / cook inputs) | `s3://tgi-prod-models/models/` (same live sync via CP) |
| Other Installator assets (ML plugins, updates, scripts) | `s3://installator-data/` (non-`versions/` prefixes) |

Download/Install in the portal recipe builder lists folders under `versions/` and cascades Patch to `*.exe` (excluding `InjectoSetup*`). **Download model** lists folders under `models/`. Control-plane config: `CONTROL_PLANE_INSTALLATOR_DATA_S3_*`, `CONTROL_PLANE_MODELS_S3_*`. Rename / ML helper packages still come from the commands catalog (`CONTROL_PLANE_COMMANDS_S3_*` or disk).

## Pre-flight (lab host)

1. Install/update **agent-service** (production: PM2 under `C:\infra-agent`; optional NSSM installer is not the CI path) with `AGENT_TAG_PRODUCT=injecto`.
2. Install **agent-ui** launcher (`run.cmd`) at user logon — starts approve poller **and** `session-tasks.mjs`.
3. Build helpers: `packages\injecto-helpers\build.ps1` → ensure zip is in catalog (for Rename step).
4. Confirm at least one folder exists under `s3://installator-data/versions/{name}/` with `InjectoSetup.exe` (+ optional patch exes).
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
| IP | `host_facts.network.primary_ip` / `network.ec2.{private,public}_ipv4`; portal also shows derived `internal_ip` / `public_ip` |
| Freq / FPS | App heartbeat counters |
| Injecto / MediaLook / Plugin / BF / NVIDIA | `host_facts.injecto.*` |

## Rollback

- Re-enable InstallatorService scheduled task.
- Uninstall or stop agent package jobs (do not delete catalog zips).
- Portal recipes remain inert if no agent picks them up.
