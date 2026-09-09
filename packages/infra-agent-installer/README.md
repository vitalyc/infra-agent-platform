# Infra Agent Windows installer

Builds a standalone Windows bootstrap bundle containing:

- Node.js bootstrap (downloaded from nodejs.org only when Node is absent)
- `pm2-windows.zip`
- `agent-service.zip`, which includes both agent-service and agent-ui
- elevated BAT/CMD launchers

Run `build.ps1`. The output is `dist/infra-agent-installer_<agent-service version>.zip` (for example `infra-agent-installer_2.1.3.zip`). The version comes from `agent-service/package.json`.

The bundle rebuilds `commands/agent-service.zip` from current `agent-service/` + `agent-ui/` sources (needs the private npm registry `.npmrc`). Pass `-SkipAgentServiceRebuild` only to reuse an existing `commands/agent-service.zip`.

Publish the zip to `s3://infra-agent-platform-packages/infra-agent/` (keep older versions). Operators download them from Operations Portal **Products → S3 Files** (Agent installer is the default root). `/portal/agent-install` redirects there.
