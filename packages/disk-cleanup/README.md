# disk-cleanup command package (Linux)

Operator command to free disk on AL2023 hosts (primarily `/opt/<service>`, plus job workdirs and system caches).

## What it does

For each managed directory under `/opt` (`releases`, `releases-*`, `shared/logs`, `current/logs`, or `shared/jobs`):

1. **Releases** — under `releases/` and `releases-*/`, keep the **2 newest** directories (by mtime). Never deletes the release pointed to by `current`.
2. **Rotated logs** — under `shared/logs/` and `current/logs/`, prune `*.gz` and PM2-logrotate `*__*.log`, keeping the **1 newest** per directory.
3. **Live PM2 logs** — if `out.log` / `err.log` exceed `MAX_LIVE_LOG_BYTES`, truncate them to empty (space returns even if still open).
4. **Job workdirs** — age-gated purge of `shared/jobs/<agentId>/<jobId>` and `/tmp/infra-agent-jobs/...` older than `JOB_MAX_AGE_HOURS`, skipping dirs that still have a process cwd.
5. **System caches** (default on) — `npm cache clean --force`, `dnf clean all`, `journalctl --vacuum-size=…`.
6. **Open deleted files** — report size + PID + PM2 app name. With `RECLAIM_OPEN_DELETED=1`, `pm2 reload` those apps so space held by deleted-but-open files is returned.

**Never deletes** `uploads/` (application data), `shared/.env`, `.npmrc`, `service-config`, or control-plane `shared/data`.

## Package layout

| Path | Purpose |
|------|---------|
| `build-package.ps1` | Build repo-root `commands/disk-cleanup.zip` |
| `scripts/cleanup-disk.sh` | Entry script |
| `scripts/commands.json` | Manifest |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\packages\disk-cleanup
.\build-package.ps1
```

Restart or refresh control-plane so it picks up `commands/disk-cleanup.zip`.

## Package command

- `disk-cleanup/clean` — full cleanup as above

### Optional env (on agent host / job env)

| Variable | Default | Meaning |
|----------|---------|---------|
| `OPT_ROOT` | `/opt` | Root to scan for services |
| `KEEP_RELEASES` | `2` | Newest release dirs to keep (`current` is always kept) |
| `KEEP_ROTATED` / `KEEP_GZ` | `1` | Newest rotated log files to keep per logs directory |
| `MAX_LIVE_LOG_BYTES` | `10485760` | Truncate `out.log`/`err.log` above this size; `0` disables |
| `JOB_MAX_AGE_HOURS` | `24` | Delete finished job workdirs older than this; `0` disables |
| `CLEAN_SYSTEM` | `1` | npm / dnf / journal vacuum |
| `JOURNAL_VACUUM_SIZE` | `50M` | Passed to `journalctl --vacuum-size` |
| `RECLAIM_OPEN_DELETED` | `0` | Set `1` to `pm2 reload` apps holding large deleted files |
| `DRY_RUN` | `0` | Set `1` to print actions without deleting |

### Example: reclaim ghost uploads after delete

After deleting large files under an app’s `uploads/` while the process still holds them open:

```bash
RECLAIM_OPEN_DELETED=1  # or set in job env
# then run disk-cleanup/clean
```

Without the flag, the command only reports held space and which PM2 name to reload.
