#!/usr/bin/env bash
# Free disk on AL2023 hosts: /opt releases & logs, job workdirs, caches,
# and optionally reclaim space held by deleted-but-open files via PM2 reload.
#
# Env:
#   OPT_ROOT              default /opt
#   KEEP_RELEASES         default 2 (never deletes the release linked by current)
#   KEEP_ROTATED / KEEP_GZ  default 1 (newest rotated logs kept per logs dir)
#   MAX_LIVE_LOG_BYTES    default 10485760 (10MiB); 0 = skip truncate of out.log/err.log
#   JOB_MAX_AGE_HOURS     default 24; 0 = skip job workdir purge
#   CLEAN_SYSTEM          default 1 (npm cache, dnf clean, journal vacuum)
#   JOURNAL_VACUUM_SIZE   default 50M
#   RECLAIM_OPEN_DELETED  default 0; if 1, pm2 reload apps holding deleted files
#   DRY_RUN               if 1, print actions only
#
# Does NOT touch application uploads/ (app data) without an explicit future policy.
set -euo pipefail

OPT_ROOT="${OPT_ROOT:-/opt}"
KEEP_RELEASES="${KEEP_RELEASES:-2}"
KEEP_ROTATED="${KEEP_ROTATED:-${KEEP_GZ:-1}}"
MAX_LIVE_LOG_BYTES="${MAX_LIVE_LOG_BYTES:-10485760}"
JOB_MAX_AGE_HOURS="${JOB_MAX_AGE_HOURS:-24}"
CLEAN_SYSTEM="${CLEAN_SYSTEM:-1}"
JOURNAL_VACUUM_SIZE="${JOURNAL_VACUUM_SIZE:-50M}"
RECLAIM_OPEN_DELETED="${RECLAIM_OPEN_DELETED:-0}"
DRY_RUN="${DRY_RUN:-0}"

if [[ ! "$KEEP_RELEASES" =~ ^[0-9]+$ ]] || (( KEEP_RELEASES < 1 )); then
  echo "[ERR] KEEP_RELEASES must be a positive integer (got: $KEEP_RELEASES)" >&2
  exit 1
fi
if [[ ! "$KEEP_ROTATED" =~ ^[0-9]+$ ]] || (( KEEP_ROTATED < 0 )); then
  echo "[ERR] KEEP_ROTATED must be a non-negative integer (got: $KEEP_ROTATED)" >&2
  exit 1
fi
if [[ ! "$MAX_LIVE_LOG_BYTES" =~ ^[0-9]+$ ]]; then
  echo "[ERR] MAX_LIVE_LOG_BYTES must be a non-negative integer (got: $MAX_LIVE_LOG_BYTES)" >&2
  exit 1
fi
if [[ ! "$JOB_MAX_AGE_HOURS" =~ ^[0-9]+$ ]]; then
  echo "[ERR] JOB_MAX_AGE_HOURS must be a non-negative integer (got: $JOB_MAX_AGE_HOURS)" >&2
  exit 1
fi
if [[ ! -d "$OPT_ROOT" ]]; then
  echo "[ERR] OPT_ROOT does not exist: $OPT_ROOT" >&2
  exit 1
fi

run_rm() {
  local path="$1"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] rm -rf $path"
  else
    rm -rf -- "$path"
  fi
}

run_cmd() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] $*"
    return 0
  fi
  "$@"
}

bytes_human() {
  local b="${1:-0}"
  if command -v numfmt >/dev/null 2>&1; then
    numfmt --to=iec --suffix=B "$b" 2>/dev/null || echo "${b}B"
  else
    echo "${b}B"
  fi
}

file_size() {
  local path="$1"
  if [[ ! -f "$path" ]]; then
    echo 0
    return
  fi
  stat -c%s -- "$path" 2>/dev/null || stat -f%z -- "$path" 2>/dev/null || echo 0
}

# True if any process has cwd under dir (running job / service work).
dir_has_cwd_user() {
  local dir="$1"
  local dir_real
  dir_real="$(readlink -f "$dir" 2>/dev/null || echo "$dir")"
  local proc cwd
  for proc in /proc/[0-9]*; do
    cwd="$(readlink "$proc/cwd" 2>/dev/null || true)"
    [[ -n "$cwd" ]] || continue
    case "$cwd" in
      "$dir_real"|"$dir_real"/*) return 0 ;;
    esac
  done
  return 1
}

prune_releases_dir() {
  local service_dir="$1"
  local releases_dir="$2"
  local current_link="$service_dir/current"
  local current_target=""

  if [[ ! -d "$releases_dir" ]]; then
    return 0
  fi

  if [[ -L "$current_link" ]]; then
    current_target="$(readlink -f "$current_link" 2>/dev/null || true)"
  fi

  echo "==> Releases: $releases_dir (keep $KEEP_RELEASES)"
  if [[ -n "$current_target" ]]; then
    echo "    current -> $current_target"
  fi

  local -a ordered=()
  local path
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    [[ -d "$path" || -L "$path" ]] || continue
    ordered+=("$path")
  done < <(ls -1dt "$releases_dir"/* 2>/dev/null || true)

  if ((${#ordered[@]} == 0)); then
    echo "    (empty)"
    return 0
  fi

  local idx=0
  for path in "${ordered[@]}"; do
    idx=$((idx + 1))
    local real
    real="$(readlink -f "$path" 2>/dev/null || echo "$path")"
    local is_current=0
    if [[ -n "$current_target" && "$real" == "$current_target" ]]; then
      is_current=1
    fi

    if (( idx <= KEEP_RELEASES || is_current == 1 )); then
      if (( is_current == 1 )); then
        echo "    keep (current): $path"
      else
        echo "    keep: $path"
      fi
      continue
    fi

    echo "    delete: $path"
    run_rm "$path"
  done
}

prune_releases() {
  local service_dir="$1"
  local releases_dir
  shopt -s nullglob
  local -a release_dirs=("$service_dir"/releases "$service_dir"/releases-*)
  shopt -u nullglob

  # Deduplicate while preserving order (releases and releases-* may overlap).
  local -a seen=()
  local d real
  for d in "${release_dirs[@]}"; do
    [[ -d "$d" ]] || continue
    real="$(readlink -f "$d" 2>/dev/null || echo "$d")"
    local already=0 s
    for s in "${seen[@]+"${seen[@]}"}"; do
      if [[ "$s" == "$real" ]]; then
        already=1
        break
      fi
    done
    if (( already == 0 )); then
      seen+=("$real")
      prune_releases_dir "$service_dir" "$d"
    fi
  done
}

# Rotated archives: *.gz and PM2-logrotate style *__*.log (not live out.log/err.log).
prune_rotated_logs() {
  local logs_dir="$1"

  if [[ ! -d "$logs_dir" ]]; then
    return 0
  fi

  local -a rotated=()
  local path
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    rotated+=("$path")
  done < <(
    find "$logs_dir" -maxdepth 1 -type f \( -name '*.gz' -o -name '*__*.log' \) \
      -printf '%T@\t%p\n' 2>/dev/null \
      | sort -rn \
      | cut -f2-
  )

  if ((${#rotated[@]} == 0)); then
    echo "==> Rotated logs: $logs_dir (none)"
    return 0
  fi

  echo "==> Rotated logs: $logs_dir (keep $KEEP_ROTATED newest of ${#rotated[@]})"
  local i=0
  for path in "${rotated[@]}"; do
    i=$((i + 1))
    if (( i <= KEEP_ROTATED )); then
      echo "    keep: $path"
      continue
    fi
    echo "    delete: $path"
    run_rm "$path"
  done
}

truncate_live_log() {
  local path="$1"
  if [[ ! -f "$path" ]]; then
    return 0
  fi
  if (( MAX_LIVE_LOG_BYTES == 0 )); then
    return 0
  fi
  local sz
  sz="$(file_size "$path")"
  if (( sz <= MAX_LIVE_LOG_BYTES )); then
    return 0
  fi
  echo "==> Truncate live log: $path ($(bytes_human "$sz") > $(bytes_human "$MAX_LIVE_LOG_BYTES"))"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] truncate -s 0 $path"
  else
    : >"$path"
  fi
}

truncate_live_logs() {
  local logs_dir="$1"
  [[ -d "$logs_dir" ]] || return 0
  truncate_live_log "$logs_dir/out.log"
  truncate_live_log "$logs_dir/err.log"
}

prune_job_tree() {
  local root="$1"
  if [[ ! -d "$root" ]]; then
    return 0
  fi
  if (( JOB_MAX_AGE_HOURS == 0 )); then
    echo "==> Job workdirs: $root (skipped, JOB_MAX_AGE_HOURS=0)"
    return 0
  fi

  echo "==> Job workdirs: $root (delete older than ${JOB_MAX_AGE_HOURS}h, skip in-use)"
  local cutoff_epoch
  cutoff_epoch="$(($(date +%s) - JOB_MAX_AGE_HOURS * 3600))"

  local job_dir mtime
  # Layout: <root>/<agentId>/<jobId>/
  shopt -s nullglob
  local agent_dir
  for agent_dir in "$root"/*; do
    [[ -d "$agent_dir" ]] || continue
    for job_dir in "$agent_dir"/*; do
      [[ -d "$job_dir" ]] || continue
      mtime="$(stat -c%Y -- "$job_dir" 2>/dev/null || stat -f%m -- "$job_dir" 2>/dev/null || echo 0)"
      if (( mtime > cutoff_epoch )); then
        echo "    keep (fresh): $job_dir"
        continue
      fi
      if dir_has_cwd_user "$job_dir"; then
        echo "    keep (in use): $job_dir"
        continue
      fi
      echo "    delete: $job_dir"
      run_rm "$job_dir"
    done
    # Drop empty agent dirs.
    if [[ -d "$agent_dir" ]] && [[ -z "$(ls -A "$agent_dir" 2>/dev/null || true)" ]]; then
      run_rm "$agent_dir"
    fi
  done
  shopt -u nullglob
}

# /tmp/infra-agent-jobs/<scope>/<agentId>/<jobId>
prune_tmp_infra_agent_jobs() {
  local root="/tmp/infra-agent-jobs"
  if [[ ! -d "$root" ]]; then
    return 0
  fi
  if (( JOB_MAX_AGE_HOURS == 0 )); then
    return 0
  fi
  echo "==> Job workdirs: $root (delete older than ${JOB_MAX_AGE_HOURS}h, skip in-use)"
  local cutoff_epoch
  cutoff_epoch="$(($(date +%s) - JOB_MAX_AGE_HOURS * 3600))"
  local scope_dir agent_dir job_dir mtime
  shopt -s nullglob
  for scope_dir in "$root"/*; do
    [[ -d "$scope_dir" ]] || continue
    for agent_dir in "$scope_dir"/*; do
      [[ -d "$agent_dir" ]] || continue
      for job_dir in "$agent_dir"/*; do
        [[ -d "$job_dir" ]] || continue
        mtime="$(stat -c%Y -- "$job_dir" 2>/dev/null || stat -f%m -- "$job_dir" 2>/dev/null || echo 0)"
        if (( mtime > cutoff_epoch )); then
          echo "    keep (fresh): $job_dir"
          continue
        fi
        if dir_has_cwd_user "$job_dir"; then
          echo "    keep (in use): $job_dir"
          continue
        fi
        echo "    delete: $job_dir"
        run_rm "$job_dir"
      done
      if [[ -d "$agent_dir" ]] && [[ -z "$(ls -A "$agent_dir" 2>/dev/null || true)" ]]; then
        run_rm "$agent_dir"
      fi
    done
    if [[ -d "$scope_dir" ]] && [[ -z "$(ls -A "$scope_dir" 2>/dev/null || true)" ]]; then
      run_rm "$scope_dir"
    fi
  done
  shopt -u nullglob
}

service_looks_managed() {
  local service_dir="$1"
  [[ -d "$service_dir/shared/logs" || -d "$service_dir/current/logs" || -d "$service_dir/shared/jobs" ]] && return 0
  local d
  shopt -s nullglob
  for d in "$service_dir"/releases "$service_dir"/releases-*; do
    if [[ -d "$d" ]]; then
      shopt -u nullglob
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

cleanup_service() {
  local service_dir="$1"
  local name
  name="$(basename "$service_dir")"

  if ! service_looks_managed "$service_dir"; then
    return 0
  fi

  echo ""
  echo "######## service: $name ($service_dir)"
  prune_releases "$service_dir"
  prune_rotated_logs "$service_dir/shared/logs"
  prune_rotated_logs "$service_dir/current/logs"
  truncate_live_logs "$service_dir/shared/logs"
  truncate_live_logs "$service_dir/current/logs"
  if [[ -d "$service_dir/shared/jobs" ]]; then
    prune_job_tree "$service_dir/shared/jobs"
  fi
}

# Resolve PM2 app name for a PID (empty if not a PM2 app).
pm2_name_for_pid() {
  local pid="$1"
  if ! command -v pm2 >/dev/null 2>&1; then
    echo ""
    return 0
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo ""
    return 0
  fi
  node -e '
const { execSync } = require("child_process");
const pid = Number(process.argv[1]);
let apps;
try {
  apps = JSON.parse(execSync("pm2 jlist", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
} catch (_) {
  process.exit(0);
}
if (!Array.isArray(apps)) process.exit(0);
const hit = apps.find((a) => Number(a.pid) === pid);
if (hit && hit.name) process.stdout.write(String(hit.name));
' "$pid" 2>/dev/null || true
}

report_and_maybe_reclaim_open_deleted() {
  echo ""
  echo "######## Open deleted files (space held until process exits)"

  if ! command -v lsof >/dev/null 2>&1; then
    echo "    (lsof not installed; skip)"
    return 0
  fi

  # size pid path — only REG deleted files with a real path
  local -a lines=()
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    lines+=("$line")
  done < <(
    # Prefer root so we see all users' FDs when permitted.
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo lsof -nP 2>/dev/null || true
    else
      lsof -nP 2>/dev/null || true
    fi | awk '
      /deleted/ && $5 == "REG" {
        size = $7
        if (size !~ /^[0-9]+$/) next
        if (size < 4096) next
        pid = $2
        path = ""
        for (i = 9; i <= NF; i++) {
          if ($i == "(deleted)") break
          path = (path == "" ? $i : path " " $i)
        }
        if (path == "" || path ~ /^\/memfd:/) next
        printf "%s %s %s\n", size, pid, path
      }
    ' | sort -n
  )

  if ((${#lines[@]} == 0)); then
    echo "    (none of significant size)"
    return 0
  fi

  local -A pid_bytes=()
  local -A pid_sample=()
  local size pid path rest
  for line in "${lines[@]}"; do
    size="${line%% *}"
    rest="${line#* }"
    pid="${rest%% *}"
    path="${rest#* }"
    pid_bytes["$pid"]=$((${pid_bytes["$pid"]:-0} + size))
    pid_sample["$pid"]="$path"
    echo "    held $(bytes_human "$size") pid=$pid path=$path"
  done

  local -a reload_names=()
  local name already n
  for pid in "${!pid_bytes[@]}"; do
    name="$(pm2_name_for_pid "$pid")"
    echo "    summary pid=$pid held=$(bytes_human "${pid_bytes[$pid]}") pm2=${name:-"(not pm2)"} sample=${pid_sample[$pid]}"
    if [[ -n "$name" ]]; then
      already=0
      for n in "${reload_names[@]+"${reload_names[@]}"}"; do
        if [[ "$n" == "$name" ]]; then
          already=1
          break
        fi
      done
      if (( already == 0 )); then
        reload_names+=("$name")
      fi
    fi
  done

  if [[ "$RECLAIM_OPEN_DELETED" != "1" ]]; then
    if ((${#reload_names[@]} > 0)); then
      echo "    hint: set RECLAIM_OPEN_DELETED=1 to pm2 reload: ${reload_names[*]}"
    fi
    return 0
  fi

  if ((${#reload_names[@]} == 0)); then
    echo "    RECLAIM_OPEN_DELETED=1 but no PM2 apps hold deleted files"
    return 0
  fi

  if ! command -v pm2 >/dev/null 2>&1; then
    echo "    [WARN] pm2 not found; cannot reclaim"
    return 0
  fi

  for name in "${reload_names[@]}"; do
    echo "    reclaim: pm2 reload $name"
    run_cmd pm2 reload "$name"
  done
}

maybe_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
    return $?
  fi
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo "$@"
    return $?
  fi
  "$@"
}

cleanup_system() {
  if [[ "$CLEAN_SYSTEM" != "1" ]]; then
    echo ""
    echo "######## System caches (skipped, CLEAN_SYSTEM=$CLEAN_SYSTEM)"
    return 0
  fi

  echo ""
  echo "######## System caches"

  if command -v npm >/dev/null 2>&1; then
    echo "==> npm cache clean --force (current user)"
    run_cmd npm cache clean --force || echo "    [WARN] npm cache clean failed"
    if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      echo "==> npm cache clean --force (root)"
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "[dry-run] sudo npm cache clean --force"
      else
        sudo npm cache clean --force || echo "    [WARN] root npm cache clean failed"
      fi
    fi
  else
    echo "==> npm (not installed)"
  fi

  if command -v dnf >/dev/null 2>&1; then
    echo "==> dnf clean all"
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "[dry-run] dnf clean all"
    else
      maybe_sudo dnf clean all || echo "    [WARN] dnf clean failed (need root?)"
    fi
  else
    echo "==> dnf (not installed)"
  fi

  if command -v journalctl >/dev/null 2>&1; then
    echo "==> journalctl --vacuum-size=$JOURNAL_VACUUM_SIZE"
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "[dry-run] journalctl --vacuum-size=$JOURNAL_VACUUM_SIZE"
    else
      maybe_sudo journalctl --vacuum-size="$JOURNAL_VACUUM_SIZE" || echo "    [WARN] journal vacuum failed (need root?)"
    fi
  else
    echo "==> journalctl (not installed)"
  fi
}

echo "disk-cleanup starting"
echo "  OPT_ROOT=$OPT_ROOT KEEP_RELEASES=$KEEP_RELEASES KEEP_ROTATED=$KEEP_ROTATED"
echo "  MAX_LIVE_LOG_BYTES=$MAX_LIVE_LOG_BYTES JOB_MAX_AGE_HOURS=$JOB_MAX_AGE_HOURS"
echo "  CLEAN_SYSTEM=$CLEAN_SYSTEM JOURNAL_VACUUM_SIZE=$JOURNAL_VACUUM_SIZE"
echo "  RECLAIM_OPEN_DELETED=$RECLAIM_OPEN_DELETED DRY_RUN=$DRY_RUN"
echo "  note: uploads/ are never deleted by this tool"

df_before="$(df -Pk / 2>/dev/null | awk 'NR==2 {print $4}')" || df_before=""

shopt -s nullglob
for service_dir in "$OPT_ROOT"/*; do
  [[ -d "$service_dir" ]] || continue
  cleanup_service "$service_dir"
done
shopt -u nullglob

echo ""
echo "######## Cross-cutting"
prune_tmp_infra_agent_jobs

cleanup_system
report_and_maybe_reclaim_open_deleted

df_after="$(df -Pk / 2>/dev/null | awk 'NR==2 {print $4}')" || df_after=""
if [[ -n "$df_before" && -n "$df_after" ]]; then
  freed_kb=$((df_after - df_before))
  if (( freed_kb < 0 )); then freed_kb=0; fi
  echo ""
  echo "[OK] disk-cleanup finished; free space delta ~$(bytes_human $((freed_kb * 1024))) on /"
else
  echo ""
  echo "[OK] disk-cleanup finished"
fi
