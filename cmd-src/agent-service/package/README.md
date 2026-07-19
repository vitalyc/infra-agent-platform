# agent-service command package (infra-agent)

Install scripts and `commands.json` for the **agent-service** zip consumed by control-plane `package_command` jobs. The zip includes **`agent-service/`** and **`agent-ui/`**; Linux install deploys service only, Windows deploys both.

## Layout

| Path | Purpose |
|------|---------|
| `package/build-package.ps1` / `.sh` | Build `dist/agent-service.zip` (agent-service + agent-ui sources) |
| `package/publish-package.ps1` / `.sh` | Copy zip to repo-root `commands/agent-service.zip` |
| `package/scripts/` | Files copied into the zip root (`install.sh`, `deploy-linux-core.sh`, `install.ps1`, `commands.json`, ecosystem configs) |
| `dist/` | Build output (`agent-service.zip`) |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\cmd-src\agent-service
.\package\build-package.ps1
.\package\publish-package.ps1
```

Then restart or refresh control-plane so it picks up `commands/agent-service.zip`.

## Host prerequisites

Before running `agent-service/install-linux` or `agent-service/install-windows` on a host:

| Path (Linux) | Path (Windows) | Purpose |
|--------------|----------------|---------|
| `/opt/infra-agent/shared/.env` | `C:\infra-agent\shared\.env` | Control plane URL, tokens, log upload, etc. |
| `/opt/infra-agent/shared/.npmrc` | `C:\infra-agent\shared\.npmrc` | GitHub Packages auth for `@tgitech/*` (install seeds from `shared/.npmrc` in the zip if missing) |

Place deploy-only auth in `package/.npmrc` before building the zip (gitignored; falls back to `agent-service/.npmrc`).
| PM2 on PATH (`C:\pm2\npm`) | PM2 on PATH (`C:\pm2\npm`) | Windows: run `pm2-windows/install` first (registers `PM2` Windows Service) |

Copy from `agent-service/.env.example` for first-time setup.

## Package commands

- `agent-service/install-linux` — same layout as Git deploy (`.github/scripts/deploy_ec2.sh`): `/opt/infra-agent/current/agent-service`, PM2 `infra-agent-service`
- `agent-service/install-windows` — `C:\infra-agent\current\agent-service` + `agent-ui\`, PM2 `infra-agent-service`, plus **agent-ui** launcher shortcut
