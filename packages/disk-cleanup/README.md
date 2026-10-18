# disk-cleanup command package (Linux)

Operator command to free disk on AL2023 hosts (primarily `/opt/<service>`, plus job workdirs, system caches, and space held by deleted-but-open files).

The command is **disruptive**: it may `pm2 reload` an app (typically `virtualott-server`) so that unlinked `uploads/*.zip` stop occupying the root volume. Reload uses the **user and `PM2_HOME` of the process that holds the files** (`ec2-user` → `/home/ec2-user/.pm2`, not root's empty `/root/.pm2`). It never reloads `infra-agent-service` (the process running this job) or `pm2-logrotate`.

## What it does

1. **Leftover diagnostic mounts** — if `/mnt/rootfs` or `/mnt/root` is a second mount of the same device as `/`, unmount it. A leftover debug mount makes `du /` double-count the disk.
2. **df vs du snapshot** — print `df_used`, `du_visible`, and **ghost** (df−du). Ghost on these 8 GiB hosts is almost always deleted-but-open files, not `/var` or `/opt`.
3. **Releases** — under `releases/` and `releases-*/`, keep the **2 newest** directories (by mtime). Never deletes the release pointed to by `current`.
4. **Rotated logs** — under `shared/logs/`, `current/logs/`, and `current`→release `logs/`, prune `*.gz`, `*.old`, `*.log.1`, and PM2-logrotate `*__*.log`, keeping the **1 newest** per directory.
5. **Live logs** — if a live `*.log` (not `*__*.log`) exceeds `MAX_LIVE_LOG_BYTES`, rewrite it **in place** and keep the last `KEEP_LIVE_LOG_LINES` lines (default 100). Same inode (`O_APPEND`). Set `KEEP_LIVE_LOG_LINES=0` for empty truncate (`pm2 flush` style).
6. **Job workdirs** — age-gated purge of `shared/jobs/<agentId>/<jobId>` and `/tmp/infra-agent-jobs/...` older than `JOB_MAX_AGE_HOURS`, skipping dirs that still have a process cwd.
7. **PM2 home logs** — `~/.pm2/logs` for root and `/home/*`, plus `$PM2_HOME` when set. Same rotated-log and live-log rules as service logs. Also shrinks `pm2.log` when it is over the live-log limit. These paths are outside `/opt/<service>` (agent console logs often live in `/root/.pm2/logs`).
8. **`/var/log`** (default on) — per directory, keep the newest rotated archives (`*.gz`, `*.old`, `*.log.1`, rsyslog `messages-YYYYMMDD`, and similar). Shrink oversized live text logs in place (including `messages`, `secure`, `*.log` such as SSM and audit). Journal files are left to `journalctl --vacuum-size`. Empties `btmp` when it is over the live-log limit (failed-login records; `tail` does not apply). Does not walk `/var/log/journal`.
9. **`/var/tmp`** — delete files older than `VAR_TMP_MAX_AGE_HOURS` (default 72). Skips files a process still has open, and skips a directory that is some process's cwd. `/var/tmp` is on the root volume; `/tmp` is usually tmpfs.
10. **Coredumps** — delete files in `/var/lib/systemd/coredump` and `/var/crash` older than `COREDUMP_MAX_AGE_HOURS` (default 24). Also deletes old ELF `core` / `core.<pid>` under `/opt`, `/var/tmp`, `/root`, and `/home` (bare `core` only when it is at least 10 MiB). Skips `uploads/`, `node_modules/`, and open files.
11. **System caches** (default on) — `npm cache clean --force`, per-user `.npm/_cacache`, `.cache/pip`, and `.cache/yarn`, `dnf clean all`, `apt-get clean` when apt is installed, `journalctl --vacuum-size=…`. Removes old kernel RPMs beyond `KEEP_KERNELS` (default 2) from the local rpmdb. The booted kernel is never selected. Deletes leftover `/usr/lib/locale/locale-archive.real` when the live `locale-archive` is present (a second copy from `localedef`, often ~200 MiB).
12. **uploads report** — lists `uploads/` files larger than 50 MiB. Those files stay; they are application data. Deleted-but-open zips are a different case and are released by the PM2 reload above.
13. **Open deleted files** — `lsof -b -nP +L1` (inode-unique), giving up after 25 seconds so a wedged mount cannot stall the job. Print each path, **TOTAL ghost**, and PM2 name, user, and `PM2_HOME`. Default **`pm2 reload`** apps holding at least `MIN_RECLAIM_BYTES` (32 MiB). Typical VirtualOTT case: operator deleted `uploads/*.zip` while Node still had them mapped — `du` looks fine, `df` stays full until reload.
14. **On-disk `/tmp` hidden by tmpfs** — AL2023 mounts tmpfs on `/tmp`. Files on the XFS directory under that mount still occupy `/`. Probe via `unshare -m` (private namespace, no leftover `/mnt/rootfs`) and delete files older than `JOB_MAX_AGE_HOURS`.

**Never deletes** `uploads/` (application data), `shared/.env`, `.npmrc`, `service-config`, or control-plane `shared/data`.

## Package layout

| Path | Purpose |
|------|---------|
| `build.ps1` | Build repo-root `commands/disk-cleanup.zip` |
| `scripts/cleanup-disk.sh` | Entry script |
| `scripts/commands.json` | Manifest |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\packages\disk-cleanup
.\build.ps1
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
| `MAX_LIVE_LOG_BYTES` | `10485760` | Shrink live `*.log` above this size; `0` disables |
| `KEEP_LIVE_LOG_LINES` | `100` | Lines to keep at the end of a shrunk live log; `0` empties the file |
| `JOB_MAX_AGE_HOURS` | `24` | Delete finished job workdirs (and hidden on-disk `/tmp` files) older than this; `0` disables |
| `CLEAN_SYSTEM` | `1` | npm / per-user caches / dnf / apt / journal vacuum / old kernels |
| `CLEAN_VAR_LOG` | `1` | Prune rotated `/var/log` and shrink oversized live logs. `0` skips |
| `VAR_TMP_MAX_AGE_HOURS` | `72` | Delete `/var/tmp` files older than this; `0` disables |
| `COREDUMP_MAX_AGE_HOURS` | `24` | Delete coredumps older than this; `0` disables |
| `CLEAN_OLD_KERNELS` | `1` | Remove kernel RPMs beyond `KEEP_KERNELS`. Runs only when `CLEAN_SYSTEM=1`. `0` skips |
| `KEEP_KERNELS` | `2` | Newest kernel builds to keep (booted kernel is always kept) |
| `JOURNAL_VACUUM_SIZE` | `50M` | Passed to `journalctl --vacuum-size` |
| `RECLAIM_OPEN_DELETED` | `1` | `pm2 reload` apps holding large deleted files; `0` = report only |
| `MIN_RECLAIM_BYTES` | `33554432` | Do not reload an app for less than 32 MiB of deleted-but-open files |
| `RECLAIM_WAIT_SECONDS` | `2` | Wait after reload before the after-snapshot |
| `DRY_RUN` | `0` | Set `1` to print actions without deleting |

### Example: report only (no PM2 reload)

```bash
RECLAIM_OPEN_DELETED=0
# then run disk-cleanup/clean
```
