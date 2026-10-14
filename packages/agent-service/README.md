# agent-service command package (infra-agent)

Install scripts and `commands.json` for the **agent-service** zip consumed by control-plane `package_command` jobs. The zip includes **`agent-service/`** and **`agent-ui/`**; Linux install deploys service only, Windows deploys both.

## Layout

| Path | Purpose |
|------|---------|
| `build-package.ps1` | Build repo-root `commands/agent-service.zip` (agent-service + agent-ui sources) |
| `scripts/` | Files copied into the zip root (`install.sh`, `deploy-linux-core.sh`, `install.ps1`, `commands.json`, ecosystem configs) |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\packages\agent-service
.\build-package.ps1
```

Then restart or refresh control-plane so it picks up `commands/agent-service.zip`.

## Host prerequisites

Before running `agent-service/install-linux` or `agent-service/install-windows` on a host:

| Path (Linux) | Path (Windows) | Purpose |
|--------------|----------------|---------|
| `/opt/infra-agent/shared/.env` | `C:\infra-agent\shared\.env` | Control plane URL, tokens, log upload, etc. |
| `/opt/infra-agent/shared/.npmrc` | `C:\infra-agent\shared\.npmrc` | GitHub Packages auth for `@tgitech/*` (install seeds from `shared/.npmrc` in the zip if missing) |

Place deploy-only auth in `packages/agent-service/.npmrc` before building the zip (gitignored; falls back to `agent-service/.npmrc`).

Default host `.env` is bundled as `shared/.env.default` in the zip from `packages/agent-service/.env.default` (gitignored; override with `-DefaultEnvFile`). Windows/Linux install seeds `shared/.env` from that file **only when missing**. Current default points at prod `https://infra.virtualott.com`.

## Package commands

- `agent-service/install-linux` — same layout as Git deploy (`.github/scripts/deploy_ec2.sh`): `/opt/infra-agent/current/agent-service`, PM2 `infra-agent-service`
- `agent-service/install-windows` — `C:\infra-agent\current\agent-service` + `agent-ui\`, PM2 `infra-agent-service`, plus **agent-ui** launcher shortcut
