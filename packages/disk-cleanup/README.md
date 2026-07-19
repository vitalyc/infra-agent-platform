# disk-cleanup command package (Linux)

Operator command to free disk under `/opt/<service>` on AL2023 hosts.

## What it does

For each directory under `/opt` that looks like a service layout:

1. **Releases** — under `releases/`, keep the **2 newest** directories (by mtime). Never deletes the release pointed to by `current`.
2. **Logs** — delete rotated `*.gz` under `shared/logs/` and `current/logs/` if those dirs exist, keeping the **1 newest** `.gz` per directory.

## Package layout

| Path | Purpose |
|------|---------|
| `build-package.ps1` / `.sh` | Build `dist/disk-cleanup.zip` |
| `publish-package.ps1` / `.sh` | Copy zip to repo-root `commands/AL2023/disk-cleanup.zip` |
| `scripts/cleanup-disk.sh` | Entry script |
| `scripts/commands.json` | Manifest |

## Typical flow (Windows)

```powershell
cd C:\work\infra-agent-platform\packages\disk-cleanup
.\build-package.ps1
.\publish-package.ps1
```

Restart or refresh control-plane so it picks up `commands/AL2023/disk-cleanup.zip`.

## Package command

- `disk-cleanup/clean` — prune old releases and `*.gz` logs under `/opt/*`

### Optional env (on agent host / job env)

| Variable | Default | Meaning |
|----------|---------|---------|
| `OPT_ROOT` | `/opt` | Root to scan |
| `KEEP_RELEASES` | `2` | Newest release dirs to keep (`current` is always kept) |
| `KEEP_GZ` | `1` | Newest `*.gz` files to keep per logs directory |
| `DRY_RUN` | `0` | Set `1` to print actions without deleting |
