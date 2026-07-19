# pm2-windows command package (infra-agent)

Bootstrap **PM2 on Windows** as a **Windows Service** (starts at boot, before user login) for hosts that use package-command deploy (`agent-service/install-windows`).

## Layout on the host

| Path | Purpose |
|------|---------|
| `C:\pm2\` | PM2 root |
| `C:\pm2\nssm.exe` | NSSM service wrapper |
| `C:\pm2\npm\` | npm global prefix (`pm2.cmd`, `node_modules\pm2`) |
| `C:\pm2\home\` | `PM2_HOME` (dump.pm2, PM2 state) |
| `C:\pm2\pm2-service.ps1` | Service entry script (God daemon + resurrect) |
| `C:\pm2\logs\` | NSSM service stdout/stderr |

Windows Service name: **`PM2`** (Automatic, Local System).

## Package layout

| Path | Purpose |
|------|---------|
| `package/build-package.ps1` | Build `dist/pm2-windows.zip` |
| `package/publish-package.ps1` | Copy zip to repo-root `commands/win/pm2-windows.zip` |
| `package/tools/nssm.exe` | Bundled NSSM win64 (no download on host) |
| `package/fetch-nssm-vendor.ps1` | Re-download vendor NSSM at build time if missing |
| `package/scripts/` | `install.ps1`, `pm2-service.ps1`, `commands.json`, bundled `nssm.exe` |

## Typical flow

```powershell
cd C:\work\infra-agent-platform\cmd-src\pm2-windows
.\package\build-package.ps1
.\package\publish-package.ps1
```

Restart or refresh control-plane so it picks up `commands/win/pm2-windows.zip`.

## Host prerequisites

- **Node.js 18+** on PATH (or under `C:\Program Files\nodejs\`)
- **Administrator** privileges (required to register the Windows Service)

## Package command

- `pm2-windows/install` — install PM2 under `C:\pm2`, copy bundled NSSM to `C:\pm2\nssm.exe`, set machine `PM2_HOME` and PATH, register and start Windows Service `PM2`

Run **before** `agent-service/install-windows` on a new Windows host. After agent deploy, `pm2 save` writes `C:\pm2\home\dump.pm2`; on reboot the `PM2` service restores saved processes without login.
