# agent-service command package (infra-agent)

Install scripts and `commands.json` for the **agent-service** zip consumed by control-plane `package_command` jobs.

## Layout

| Path | Purpose |
|------|---------|
| `package/build-package.ps1` / `.sh` | Build `dist/agent-service.zip` |
| `package/publish-package.ps1` / `.sh` | Copy zip to repo-root `commands/agent-service.zip` |
| `package/scripts/` | Files copied into the zip root (`install.sh`, `install.ps1`, `commands.json`, `ecosystem.config.cjs`) |
| `dist/` | Build output (`agent-service.zip`) |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\agent-service
.\package\build-package.ps1
.\package\publish-package.ps1
```

Then restart or refresh control-plane so it picks up `commands/agent-service.zip`.

## Host prerequisites

Before running `agent-service/install-linux` or `agent-service/install-windows` on a host:

| Path (Linux) | Path (Windows) | Purpose |
|--------------|----------------|---------|
| `/opt/infra-agent/shared/.env` | `C:\infra-agent\shared\.env` | Control plane URL, tokens, log upload, etc. |
| `/opt/infra-agent/shared/.npmrc` | `C:\infra-agent\shared\.npmrc` | GitHub Packages auth for `@tgitech/*` |

Copy from `agent-service/.env.example` for first-time setup.

## Package commands

- `agent-service/install-linux` — `/opt/infra-agent`, PM2 `infra-agent-service`
- `agent-service/install-windows` — `C:\infra-agent`, PM2 `infra-agent-service`
