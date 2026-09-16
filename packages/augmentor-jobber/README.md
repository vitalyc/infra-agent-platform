# augmentor-jobber command package

Windows-only install/update of **augmentor-jobber** on injecto machines via control-plane `package_command`. Layout matches infra-agent: `current` junction, timestamped `releases`, durable `shared`.

Source tree is the sibling checkout `../augmentor-jobber` (override with `-JobberRoot`).

## Host layout

| Path | Purpose |
|------|---------|
| `C:\jobber\current` | Junction to the active release |
| `C:\jobber\releases\<stamp>` | Extracted app + `node_modules` |
| `C:\jobber\shared\.env` | Durable config (not overwritten on update) |
| `C:\jobber\current\.env` | **Symbolic link** to `C:\jobber\shared\.env` |
| `C:\jobber\shared\.npmrc` | GitHub Packages auth for `@tgitech/*` |
| `C:\jobber\shared\logs` | PM2 + winston logs (`current\logs` is a junction here) |
| `C:\jobber\shared\download` | Default `DOWNLOAD_PATH` |
| `C:\jobber\shared\recovery` | Default `RECOVERY_PATH` |
| `C:\jobber\shared\ecosystem.config.cjs` | PM2 app `augmentor-jobber` |

Install keeps the **5 newest** release directories (`KEEP_RELEASES`, never deletes the folder `current` points at).

Hosts that still run the previous layout (`C:\ProgramData\jobber`, PM2 name often `jobber-clips`) would otherwise keep that process alive next to `C:\jobber\current`. Install lists PM2 (`jlist`), then **stops and deletes** any app whose cwd/script is under `C:\ProgramData\jobber` (and the known name `jobber-clips`). The old files under ProgramData are left in place.

Override install root with env `JOBBER_INSTALL_ROOT` (default `C:\jobber`).

## Package commands

| command_ref | Entry | Notes |
|-------------|-------|--------|
| `augmentor-jobber/install` | `install.ps1` | Disruptive. Stops leftover PM2 apps under `C:\ProgramData\jobber` (typically `jobber-clips`), then stops/restarts PM2 `augmentor-jobber`. |
| `augmentor-jobber/sqs-stage` | `switch-sqs-stage.ps1` | Disruptive. Comments/uncomments `JOBS_SQS_URL` in `C:\jobber\shared\.env` so stage is active and prod is remarked, then restarts PM2 `augmentor-jobber`. |
| `augmentor-jobber/sqs-prod` | `switch-sqs-prod.ps1` | Disruptive. Same toggle for prod (stage line remarked). |

The SQS switch does **not** rewrite the URL strings. It keeps both known queues in `.env` and remarks the inactive one:

```
JOBS_SQS_URL="https://sqs.us-east-1.amazonaws.com/851725602794/augmentorJobs-stage.fifo"
#JOBS_SQS_URL="https://sqs.us-east-1.amazonaws.com/851725602794/augmentorJobs.fifo"
```

If the host `.env` currently has only one `JOBS_SQS_URL` line, the command replaces that line with the pair above. Existing `.env` is otherwise left in place; later `augmentor-jobber/install` still does not overwrite it.

## Build

```powershell
cd C:\work\infra-agent-platform\packages\augmentor-jobber
.\build.ps1
```

Optional:

- `-JobberRoot C:\path\to\augmentor-jobber`
- `-DefaultEnvFile C:\path\to\env` (else gitignored `packages/augmentor-jobber/.env.default`, else `C:\Temp\jobber.env`, else committed placeholder `env.default`)

Place deploy-only GitHub Packages auth in `packages/augmentor-jobber/.npmrc` before building (gitignored). Falls back to sibling `augmentor-jobber/.npmrc`, then `packages/agent-service/.npmrc`, then `agent-service/.npmrc`.

Catalog `package_version` is stamped from sibling `augmentor-jobber/package.json` at build time.

Output: `commands/win/augmentor-jobber.zip`. Upload with `packages\upload_all.bat` or drop into `CONTROL_PLANE_COMMANDS_DIR\win`.

## Host prerequisites

Before `augmentor-jobber/install`:

| Requirement | Purpose |
|-------------|---------|
| Node.js 18+ on PATH | `npm ci` + runtime |
| `pm2-windows/install` | PM2 at `C:\pm2`, Windows service |
| `C:\injecto\AugmentStream3D.exe` | Default `AUGMENT_STREAM_EXE` |
| Administrator / SYSTEM | File symlink for `.env` |

First install copies the bundled `shared/.env.default` to `C:\jobber\shared\.env` when that file is missing. Later installs leave an existing host `.env` in place. Do not commit real env files; they stay in the zip (`commands/` is gitignored).

The install package does **not** push `.env` contents to control-plane. The running app (`server.js`) registers with local agent-service: `config_files` = `C:\jobber\current\.env` (symlink to shared), and `safe_config` = `config.safe()` (passwords / `STOP_SECRET` as `***`). Portal Services → Config shows that object after a Jobber process restart on a build that includes this register payload. Older Jobber builds send empty `safe_config`.
