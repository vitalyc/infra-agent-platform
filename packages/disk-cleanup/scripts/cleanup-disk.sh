#!/usr/bin/env bash
# Free disk on AL2023 hosts: /opt releases & logs, job workdirs, caches,
# leftover diagnostic mounts, and space held by deleted-but-open files
# (typical: VirtualOTT uploads/*.zip already unlinked, Node still mapping them).
#
# Env:
#   OPT_ROOT              default /opt
#   KEEP_RELEASES         default 2 (never deletes the release linked by current)
#   KEEP_ROTATED / KEEP_GZ  default 1 (newest rotated logs kept per logs dir)
#   MAX_LIVE_LOG_BYTES    default 10485760 (10MiB); 0 = skip live-log shrink
#   KEEP_LIVE_LOG_LINES   default 100; 0 = empty the file (pm2 flush style)
#   JOB_MAX_AGE_HOURS     default 24; 0 = skip job workdir purge
#   CLEAN_SYSTEM          default 1 (npm cache, dnf/apt clean, journal vacuum, old kernels)
#   JOURNAL_VACUUM_SIZE   default 50M
#   CLEAN_VAR_LOG         default 1; prune /var/log archives and shrink oversized live logs
#   VAR_TMP_MAX_AGE_HOURS default 72; delete stale /var/tmp files; 0 = skip
#   COREDUMP_MAX_AGE_HOURS default 24; delete old coredumps; 0 = skip
#   CLEAN_OLD_KERNELS     default 1; dnf remove installonly packages beyond KEEP_KERNELS
#   KEEP_KERNELS          default 2 (running kernel stays; dnf will not remove it)
#   RECLAIM_OPEN_DELETED  default 1; pm2 reload apps holding large deleted files
#   MIN_RECLAIM_BYTES     default 33554432 (32MiB); skip reload below this
#   RECLAIM_WAIT_SECONDS  default 2; wait after reload before re-measuring df
#   DRY_RUN               if 1, print actions only
#
# Does NOT touch application uploads/ (app data), shared/.env, or .npmrc.
# Never pm2-reloads the agent that is running this job.
# Keep in sync with scripts/commands.json package_version.
PACKAGE_VERSION="1.3.2"
set -euo pipefail

OPT_ROOT="${OPT_ROOT:-/opt}"
KEEP_RELEASES="${KEEP_RELEASES:-2}"
KEEP_ROTATED="${KEEP_ROTATED:-${KEEP_GZ:-1}}"
MAX_LIVE_LOG_BYTES="${MAX_LIVE_LOG_BYTES:-10485760}"
KEEP_LIVE_LOG_LINES="${KEEP_LIVE_LOG_LINES:-100}"
JOB_MAX_AGE_HOURS="${JOB_MAX_AGE_HOURS:-24}"
CLEAN_SYSTEM="${CLEAN_SYSTEM:-1}"
JOURNAL_VACUUM_SIZE="${JOURNAL_VACUUM_SIZE:-50M}"
CLEAN_VAR_LOG="${CLEAN_VAR_LOG:-1}"
VAR_TMP_MAX_AGE_HOURS="${VAR_TMP_MAX_AGE_HOURS:-72}"
COREDUMP_MAX_AGE_HOURS="${COREDUMP_MAX_AGE_HOURS:-24}"
CLEAN_OLD_KERNELS="${CLEAN_OLD_KERNELS:-1}"
KEEP_KERNELS="${KEEP_KERNELS:-2}"
RECLAIM_OPEN_DELETED="${RECLAIM_OPEN_DELETED:-1}"
MIN_RECLAIM_BYTES="${MIN_RECLAIM_BYTES:-33554432}"
RECLAIM_WAIT_SECONDS="${RECLAIM_WAIT_SECONDS:-2}"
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
if [[ ! "$KEEP_LIVE_LOG_LINES" =~ ^[0-9]+$ ]]; then
  echo "[ERR] KEEP_LIVE_LOG_LINES must be a non-negative integer (got: $KEEP_LIVE_LOG_LINES)" >&2
  exit 1
fi
if [[ ! "$JOB_MAX_AGE_HOURS" =~ ^[0-9]+$ ]]; then
  echo "[ERR] JOB_MAX_AGE_HOURS must be a non-negative integer (got: $JOB_MAX_AGE_HOURS)" >&2
  exit 1
fi
if [[ ! "$VAR_TMP_MAX_AGE_HOURS" =~ ^[0-9]+$ ]]; then
  echo "[ERR] VAR_TMP_MAX_AGE_HOURS must be a non-negative integer (got: $VAR_TMP_MAX_AGE_HOURS)" >&2
  exit 1
fi
if [[ ! "$COREDUMP_MAX_AGE_HOURS" =~ ^[0-9]+$ ]]; then
  echo "[ERR] COREDUMP_MAX_AGE_HOURS must be a non-negative integer (got: $COREDUMP_MAX_AGE_HOURS)" >&2
  exit 1
fi
if [[ ! "$KEEP_KERNELS" =~ ^[0-9]+$ ]] || (( KEEP_KERNELS < 1 )); then
  echo "[ERR] KEEP_KERNELS must be a positive integer (got: $KEEP_KERNELS)" >&2
  exit 1
fi
if [[ ! "$MIN_RECLAIM_BYTES" =~ ^[0-9]+$ ]]; then
  echo "[ERR] MIN_RECLAIM_BYTES must be a non-negative integer (got: $MIN_RECLAIM_BYTES)" >&2
  exit 1
fi
if [[ ! "$RECLAIM_WAIT_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "[ERR] RECLAIM_WAIT_SECONDS must be a non-negative integer (got: $RECLAIM_WAIT_SECONDS)" >&2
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
    maybe_sudo rm -rf -- "$path" || echo "    [WARN] could not delete $path"
  fi
}

run_cmd() {
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] $*"
    return 0
  fi
  "$@"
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

df_used_bytes() {
  df -B1 / 2>/dev/null | awk 'NR==2 {print $3}'
}

df_avail_bytes() {
  df -B1 / 2>/dev/null | awk 'NR==2 {print $4}'
}

# du -x stays on the root XFS volume (skips tmpfs /tmp /run).
du_visible_bytes() {
  maybe_sudo du -xsb / 2>/dev/null | awk '{print $1}'
}

report_df_du() {
  local label="$1"
  local used vis ghost
  used="$(df_used_bytes || echo 0)"
  vis="$(du_visible_bytes || echo 0)"
  [[ "$used" =~ ^[0-9]+$ ]] || used=0
  [[ "$vis" =~ ^[0-9]+$ ]] || vis=0
  ghost=$((used > vis ? used - vis : 0))
  echo "==> $label df_used=$(bytes_human "$used") du_visible=$(bytes_human "$vis") ghost=$(bytes_human "$ghost") avail=$(bytes_human "$(df_avail_bytes || echo 0)")"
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
  if [[ ! -e "$path" && ! -L "$path" ]]; then
    echo 0
    return
  fi
  local sz=""
  sz="$(stat -c%s -- "$path" 2>/dev/null || stat -f%z -- "$path" 2>/dev/null || true)"
  if [[ ! "$sz" =~ ^[0-9]+$ ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sz="$(sudo stat -c%s -- "$path" 2>/dev/null || true)"
  fi
  [[ "$sz" =~ ^[0-9]+$ ]] || sz=0
  echo "$sz"
}

# Truncate or rewrite a root-owned log when this job is not root.
empty_file() {
  local path="$1"
  if [[ -w "$path" ]]; then
    : >"$path"
    return 0
  fi
  if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo sh -c ': > "$1"' _ "$path"
    return 0
  fi
  : >"$path"
}

rewrite_file() {
  local src="$1"
  local dest="$2"
  if [[ -w "$dest" ]]; then
    cat "$src" >"$dest"
    return 0
  fi
  if [[ "$(id -u)" -ne 0 ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo sh -c 'cat "$1" > "$2"' _ "$src" "$dest"
    return 0
  fi
  cat "$src" >"$dest"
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
    find "$logs_dir" -maxdepth 1 -type f \( \
        -name '*.gz' -o -name '*.old' -o -name '*__*.log' \
        -o -name '*.log.[0-9]' -o -name '*.log.[0-9][0-9]' \
      \) \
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

# Shrink a live log in place (same inode) so PM2 O_APPEND still writes here
# and space returns even if the FD is open. Unlike `pm2 flush`, can keep a tail.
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
  if (( KEEP_LIVE_LOG_LINES == 0 )); then
    echo "==> Truncate live log: $path ($(bytes_human "$sz") > $(bytes_human "$MAX_LIVE_LOG_BYTES"), empty)"
  else
    echo "==> Truncate live log: $path ($(bytes_human "$sz") > $(bytes_human "$MAX_LIVE_LOG_BYTES"), keep last ${KEEP_LIVE_LOG_LINES} lines)"
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    if (( KEEP_LIVE_LOG_LINES == 0 )); then
      echo "[dry-run] truncate -s 0 $path"
    else
      echo "[dry-run] tail -n $KEEP_LIVE_LOG_LINES $path | rewrite in-place"
    fi
    return 0
  fi
  if (( KEEP_LIVE_LOG_LINES == 0 )); then
    empty_file "$path"
    return 0
  fi
  local tmp ok=0
  tmp="$(mktemp)"
  if [[ -r "$path" ]]; then
    tail -n "$KEEP_LIVE_LOG_LINES" "$path" >"$tmp" && ok=1
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo tail -n "$KEEP_LIVE_LOG_LINES" "$path" >"$tmp" && ok=1
  fi
  if (( ok == 0 )); then
    echo "    [WARN] could not read $path; left unchanged"
    rm -f -- "$tmp"
    return 0
  fi
  # O_TRUNC on the same inode (not rm+recreate) so open FDs see the new size.
  rewrite_file "$tmp" "$path"
  rm -f -- "$tmp"
}

# Binary logs (btmp): tailing them is useless, so empty the file when it is huge.
shrink_binary_log() {
  local path="$1"
  if [[ ! -e "$path" ]]; then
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
  echo "==> Truncate binary log: $path ($(bytes_human "$sz") > $(bytes_human "$MAX_LIVE_LOG_BYTES"), empty)"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] truncate -s 0 $path"
    return 0
  fi
  empty_file "$path"
}

truncate_live_logs() {
  local logs_dir="$1"
  [[ -d "$logs_dir" ]] || return 0
  local path base
  shopt -s nullglob
  for path in "$logs_dir"/*.log; do
    [[ -f "$path" ]] || continue
    base="$(basename "$path")"
    # Skip pm2-logrotate archives; those are pruned separately.
    [[ "$base" == *__*.log ]] && continue
    truncate_live_log "$path"
  done
  shopt -u nullglob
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
  # current -> release/.../logs (VirtualOTT keeps error-*.log next to the app, not only under shared/logs)
  local current_real=""
  if [[ -e "$service_dir/current" ]]; then
    current_real="$(readlink -f "$service_dir/current" 2>/dev/null || true)"
  fi
  if [[ -n "$current_real" && -d "$current_real/logs" ]]; then
    prune_rotated_logs "$current_real/logs"
    truncate_live_logs "$current_real/logs"
  fi
  if [[ -d "$service_dir/shared/jobs" ]]; then
    prune_job_tree "$service_dir/shared/jobs"
  fi
}

# PM2 is per-user. On these hosts virtualott runs as ec2-user (/home/ec2-user/.pm2)
# while this job often runs as root (/root/.pm2 is empty). `pm2 jlist` with no
# PM2_HOME only sees the current user, so the ghost files stay held.
#
# Identity is "user|PM2_HOME|app-name". Empty string means not a PM2 app.
declare -A PM2_PID_META=()
PM2_PID_META_LOADED=0

pm2_bin() {
  local c
  c="$(command -v pm2 2>/dev/null || true)"
  if [[ -n "$c" ]]; then
    echo "$c"
    return 0
  fi
  local p
  for p in /usr/local/bin/pm2 /usr/bin/pm2; do
    if [[ -x "$p" ]]; then
      echo "$p"
      return 0
    fi
  done
  echo ""
}

read_proc_environ() {
  local pid="$1"
  if [[ -r "/proc/$pid/environ" ]]; then
    tr '\0' '\n' <"/proc/$pid/environ" 2>/dev/null || true
    return 0
  fi
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo cat "/proc/$pid/environ" 2>/dev/null | tr '\0' '\n' || true
  fi
}

proc_user() {
  local pid="$1"
  local uid
  uid="$(awk '/^Uid:/{print $2}' "/proc/$pid/status" 2>/dev/null || true)"
  if [[ ! "$uid" =~ ^[0-9]+$ ]]; then
    echo ""
    return 0
  fi
  if [[ "$uid" == "0" ]]; then
    echo "root"
    return 0
  fi
  getent passwd "$uid" 2>/dev/null | cut -d: -f1
}

default_pm2_home() {
  local user="$1"
  if [[ "$user" == "root" ]]; then
    echo "/root/.pm2"
  elif [[ -n "$user" ]]; then
    echo "/home/$user/.pm2"
  fi
}

# Print "pid name" lines from a jlist JSON blob on stdin.
pm2_jlist_pid_names() {
  if ! command -v node >/dev/null 2>&1; then
    return 0
  fi
  node -e '
const fs = require("fs");
let apps;
try {
  apps = JSON.parse(fs.readFileSync(0, "utf8"));
} catch (_) {
  process.exit(0);
}
if (!Array.isArray(apps)) process.exit(0);
for (const a of apps) {
  if (!a || !a.name || !Number.isFinite(Number(a.pid))) continue;
  process.stdout.write(String(a.pid) + " " + String(a.name).replace(/[\r\n|]/g, "") + "\n");
}
' 2>/dev/null || true
}

load_pm2_pid_meta() {
  if (( PM2_PID_META_LOADED == 1 )); then
    return 0
  fi
  PM2_PID_META_LOADED=1
  local bin
  bin="$(pm2_bin)"
  [[ -n "$bin" ]] || return 0

  local -a homes=()
  local d user home
  if [[ -n "${PM2_HOME:-}" && -d "$PM2_HOME" ]]; then
    homes+=("$(id -un)|$PM2_HOME")
  fi
  if [[ -d /root/.pm2 ]]; then
    homes+=("root|/root/.pm2")
  fi
  shopt -s nullglob
  for d in /home/*/.pm2; do
    [[ -d "$d" ]] || continue
    user="$(basename "$(dirname "$d")")"
    homes+=("$user|$d")
  done
  shopt -u nullglob

  local -A seen_home=()
  local spec json line pid name
  for spec in "${homes[@]+"${homes[@]}"}"; do
    user="${spec%%|*}"
    home="${spec#*|}"
    [[ -n "$user" && -d "$home" ]] || continue
    if [[ -n "${seen_home[$home]+x}" ]]; then
      continue
    fi
    seen_home["$home"]=1
    if [[ "$(id -un)" == "$user" ]]; then
      json="$(run_bounded 15 env PM2_HOME="$home" "$bin" jlist)"
    elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      json="$(run_bounded 15 sudo -u "$user" env PATH="$PATH" PM2_HOME="$home" "$bin" jlist)"
    else
      continue
    fi
    [[ -n "$json" ]] || continue
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      pid="${line%% *}"
      name="${line#* }"
      [[ "$pid" =~ ^[0-9]+$ && -n "$name" ]] || continue
      PM2_PID_META["$pid"]="$user|$home|$name"
    done < <(pm2_jlist_pid_names <<<"$json")
  done
}

# user|PM2_HOME|name, or empty.
pm2_meta_for_pid() {
  local pid="$1"
  local env name home user pm_id
  env="$(read_proc_environ "$pid")"
  name="$(printf '%s\n' "$env" | sed -n 's/^name=//p' | head -n 1)"
  home="$(printf '%s\n' "$env" | sed -n 's/^PM2_HOME=//p' | head -n 1)"
  pm_id="$(printf '%s\n' "$env" | sed -n 's/^pm_id=//p' | head -n 1)"
  name="${name//$'|'/}"
  if [[ -n "$name" && ( -n "$pm_id" || -n "$home" ) ]]; then
    user="$(proc_user "$pid")"
    if [[ -z "$home" ]]; then
      home="$(default_pm2_home "$user")"
    fi
    if [[ -n "$user" && -n "$home" ]]; then
      printf '%s|%s|%s\n' "$user" "$home" "$name"
      return 0
    fi
  fi
  load_pm2_pid_meta
  printf '%s\n' "${PM2_PID_META[$pid]:-}"
}

pm2_name_for_pid() {
  local meta
  meta="$(pm2_meta_for_pid "$1")"
  if [[ -z "$meta" ]]; then
    echo ""
    return 0
  fi
  # user|home|name — name is the last field and may not contain '|'
  echo "${meta##*|}"
}

run_pm2() {
  local user="$1"
  local home="$2"
  shift 2
  local bin
  bin="$(pm2_bin)"
  if [[ -z "$bin" ]]; then
    echo "    [WARN] pm2 not found; cannot run: $*"
    return 1
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] (user=$user PM2_HOME=$home) $bin $*"
    return 0
  fi
  if [[ "$(id -un)" == "$user" ]]; then
    PM2_HOME="$home" "$bin" "$@"
    return $?
  fi
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo -u "$user" env PATH="$PATH" PM2_HOME="$home" "$bin" "$@"
    return $?
  fi
  echo "    [WARN] cannot switch to $user to run pm2 (need root or passwordless sudo)"
  return 1
}

# Run a command and return its stdout. After `secs`, stop waiting.
# A child stuck in uninterruptible sleep (hung mount) is left behind;
# `wait` on it would freeze the job the way bare `lsof` did.
run_bounded() {
  local secs="$1"
  shift
  local out pid i=0 state grouped=0
  out="$(mktemp)"
  # Own process group so a timeout can kill lsof/sudo, not this script.
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" >"$out" 2>/dev/null &
    grouped=1
  else
    "$@" >"$out" 2>/dev/null &
  fi
  pid=$!
  while (( i < secs )); do
    if [[ ! -d "/proc/$pid" ]]; then
      wait "$pid" 2>/dev/null || true
      cat "$out" 2>/dev/null || true
      rm -f -- "$out"
      return 0
    fi
    state="$(awk '/^State:/{print $2}' "/proc/$pid/status" 2>/dev/null || echo gone)"
    if [[ "$state" == "Z" || "$state" == "gone" ]]; then
      wait "$pid" 2>/dev/null || true
      cat "$out" 2>/dev/null || true
      rm -f -- "$out"
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  echo "    [WARN] gave up after ${secs}s: $*" >&2
  if (( grouped == 1 )); then
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  else
    kill -TERM "$pid" 2>/dev/null || true
  fi
  sleep 1
  state="$(awk '/^State:/{print $2}' "/proc/$pid/status" 2>/dev/null || echo gone)"
  if [[ "$state" != "gone" && "$state" != "Z" ]]; then
    if (( grouped == 1 )); then
      kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    else
      kill -KILL "$pid" 2>/dev/null || true
    fi
    sleep 1
    state="$(awk '/^State:/{print $2}' "/proc/$pid/status" 2>/dev/null || echo gone)"
  fi
  if [[ "$state" == "Z" || "$state" == "gone" ]]; then
    wait "$pid" 2>/dev/null || true
  else
    echo "    [WARN] pid $pid did not exit (uninterruptible sleep); continuing" >&2
  fi
  cat "$out" 2>/dev/null || true
  rm -f -- "$out"
  return 0
}

run_lsof() {
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo lsof "$@"
  else
    lsof "$@"
  fi
}

# Lines: size pid inode path  (one line per inode; two FDs on the same file do not double-count).
collect_open_deleted_lines() {
  if command -v lsof >/dev/null 2>&1; then
    local raw
    # -b skips stat/readlink calls that block forever on a wedged mount.
    echo "    scanning deleted-but-open files (lsof -b, up to 25s)" >&2
    raw="$(run_bounded 25 run_lsof -nP -b +L1)"
    if [[ -n "$raw" ]]; then
      awk '
        $5 == "REG" && $8 == "0" {
          size = $7
          pid = $2
          node = $9
          if (size !~ /^[0-9]+$/ || pid !~ /^[0-9]+$/ || node == "") next
          if (size < 4096) next
          key = $6 ":" node
          if (seen[key]++) next
          path = ""
          for (i = 10; i <= NF; i++) {
            if ($i == "(deleted)") break
            path = (path == "" ? $i : path " " $i)
          }
          if (path == "" || path ~ /^\/memfd:/) next
          printf "%s %s %s %s\n", size, pid, node, path
        }
      ' <<<"$raw"
      return 0
    fi
    echo "    [WARN] lsof produced no list; walking /proc instead" >&2
  fi

  # No lsof output: walk /proc per-pid so the fd glob cannot hit ARG_MAX.
  # -L does not follow the descriptor. stat of the fd is bounded so one wedged mount cannot stall the job.
  local proc pid fd link size inode
  for proc in /proc/[0-9]*; do
    pid="${proc#/proc/}"
    [[ "$pid" =~ ^[0-9]+$ ]] || continue
    for fd in "$proc"/fd/*; do
      [[ -L "$fd" ]] || continue
      link="$(readlink "$fd" 2>/dev/null || true)"
      case "$link" in
        *"(deleted)") ;;
        *) continue ;;
      esac
      size="$(run_bounded 2 stat -c%s -- "$fd")"
      inode="$(run_bounded 2 stat -c%i -- "$fd")"
      [[ "$size" =~ ^[0-9]+$ ]] || continue
      (( size >= 4096 )) || continue
      [[ -n "$inode" ]] || continue
      path="${link% (deleted)}"
      [[ "$path" == /memfd:* ]] && continue
      printf "%s %s %s %s\n" "$size" "$pid" "$inode" "$path"
    done
  done | awk '{ key=$3; if (seen[key]++) next; print }'
}

declare -a SKIP_PM2_RELOAD=()

collect_skip_pm2_reload() {
  SKIP_PM2_RELOAD=(infra-agent-service pm2-logrotate)
  local pid=$$ n ppid
  while [[ "$pid" =~ ^[0-9]+$ ]] && (( pid > 1 )); do
    n="$(pm2_name_for_pid "$pid")"
    if [[ -n "$n" ]]; then
      SKIP_PM2_RELOAD+=("$n")
    fi
    ppid="$(awk '/^PPid:/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 1)"
    [[ "$ppid" == "$pid" ]] && break
    pid="$ppid"
  done
}

pm2_reload_allowed() {
  local name="$1"
  local s
  for s in "${SKIP_PM2_RELOAD[@]+"${SKIP_PM2_RELOAD[@]}"}"; do
    if [[ "$name" == "$s" ]]; then
      return 1
    fi
  done
  return 0
}

report_and_maybe_reclaim_open_deleted() {
  echo ""
  echo "######## Open deleted files (space held until process exits)"

  local -a lines=()
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    lines+=("$line")
  done < <(collect_open_deleted_lines | sort -n)

  if ((${#lines[@]} == 0)); then
    echo "    (none of significant size)"
    return 0
  fi

  local -A pid_bytes=()
  local -A pid_sample=()
  local size pid inode path rest total=0
  for line in "${lines[@]}"; do
    size="${line%% *}"
    rest="${line#* }"
    pid="${rest%% *}"
    rest="${rest#* }"
    inode="${rest%% *}"
    path="${rest#* }"
    total=$((total + size))
    pid_bytes["$pid"]=$((${pid_bytes["$pid"]:-0} + size))
    pid_sample["$pid"]="$path"
    echo "    held $(bytes_human "$size") pid=$pid path=$path"
  done

  echo "    TOTAL ghost (deleted-but-open): $(bytes_human "$total")"

  local -a reload_targets=()
  local meta name user home already n
  for pid in "${!pid_bytes[@]}"; do
    meta="$(pm2_meta_for_pid "$pid")"
    if [[ -z "$meta" ]]; then
      echo "    summary pid=$pid held=$(bytes_human "${pid_bytes[$pid]}") pm2=(not pm2) sample=${pid_sample[$pid]}"
      continue
    fi
    user="${meta%%|*}"
    home="${meta#*|}"
    home="${home%|*}"
    name="${meta##*|}"
    echo "    summary pid=$pid held=$(bytes_human "${pid_bytes[$pid]}") pm2=$name user=$user PM2_HOME=$home sample=${pid_sample[$pid]}"
    if ! pm2_reload_allowed "$name"; then
      echo "    skip reload (self or module): $name"
      continue
    fi
    if (( ${pid_bytes[$pid]} < MIN_RECLAIM_BYTES )); then
      echo "    skip reload (below MIN_RECLAIM_BYTES=$(bytes_human "$MIN_RECLAIM_BYTES")): $name"
      continue
    fi
    already=0
    for n in "${reload_targets[@]+"${reload_targets[@]}"}"; do
      if [[ "$n" == "$meta" ]]; then
        already=1
        break
      fi
    done
    if (( already == 0 )); then
      reload_targets+=("$meta")
    fi
  done

  if [[ "$RECLAIM_OPEN_DELETED" != "1" ]]; then
    if ((${#reload_targets[@]} > 0)); then
      echo "    hint: files are already gone from disk; space returns only after the process closes FDs"
      echo "    hint: set RECLAIM_OPEN_DELETED=1 to pm2 reload: ${reload_targets[*]}"
    fi
    return 0
  fi

  if ((${#reload_targets[@]} == 0)); then
    echo "    no PM2 apps to reload (none above threshold, or only skipped names)"
    return 0
  fi

  for meta in "${reload_targets[@]}"; do
    user="${meta%%|*}"
    home="${meta#*|}"
    home="${home%|*}"
    name="${meta##*|}"
    echo "    reclaim: pm2 reload $name (user=$user PM2_HOME=$home)"
    run_pm2 "$user" "$home" reload "$name" || echo "    [WARN] pm2 reload $name failed"
  done

  if [[ "$DRY_RUN" != "1" ]] && (( RECLAIM_WAIT_SECONDS > 0 )); then
    sleep "$RECLAIM_WAIT_SECONDS"
  fi
}

# Second mount of the root volume (e.g. /mnt/rootfs from debugging) makes du
# double-count the disk and is leftover work — never leave it.
drop_leftover_root_mounts() {
  echo ""
  echo "######## Leftover diagnostic mounts of /"
  if ! command -v findmnt >/dev/null 2>&1; then
    echo "    (findmnt not installed; skip)"
    return 0
  fi
  local root_src mnt src
  root_src="$(findmnt -n -o SOURCE / 2>/dev/null || true)"
  if [[ -z "$root_src" ]]; then
    echo "    (could not resolve SOURCE of /)"
    return 0
  fi
  local found=0
  for mnt in /mnt/rootfs /mnt/root; do
    src="$(findmnt -n -o SOURCE "$mnt" 2>/dev/null || true)"
    [[ -n "$src" ]] || continue
    if [[ "$src" == "$root_src" ]]; then
      found=1
      echo "==> umount $mnt (same device as /: $src)"
      if [[ "$DRY_RUN" == "1" ]]; then
        echo "[dry-run] umount $mnt"
      else
        maybe_sudo umount "$mnt" || echo "    [WARN] umount $mnt failed"
      fi
    fi
  done
  if (( found == 0 )); then
    echo "    (none)"
  fi
}

# /tmp is tmpfs on AL2023. Files written on the XFS directory before that mount
# (or revealed via a second mount of the root volume) still occupy / and are
# invisible to `du /tmp`. Probe inside a private mount namespace so we never
# leave /mnt/rootfs behind.
clean_hidden_under_tmpfs() {
  echo ""
  echo "######## On-disk files hidden under tmpfs /tmp"
  if ! command -v findmnt >/dev/null 2>&1; then
    echo "    (findmnt not installed; skip)"
    return 0
  fi
  local fstype
  fstype="$(findmnt -n -o FSTYPE /tmp 2>/dev/null || true)"
  if [[ "$fstype" != "tmpfs" ]]; then
    echo "    /tmp fstype=${fstype:-none} (not tmpfs overlay; skip)"
    return 0
  fi
  if ! command -v unshare >/dev/null 2>&1; then
    echo "    (unshare not available; skip)"
    return 0
  fi

  local bytes
  bytes="$(maybe_sudo unshare -m -- sh -c 'umount /tmp >/dev/null 2>&1 || exit 0; du -sb /tmp 2>/dev/null | awk "{print \$1}"' 2>/dev/null || echo 0)"
  [[ "$bytes" =~ ^[0-9]+$ ]] || bytes=0
  echo "    on-disk /tmp (under tmpfs): $(bytes_human "$bytes")"
  if (( bytes < 1048576 )); then
    echo "    (nothing significant)"
    return 0
  fi

  if (( JOB_MAX_AGE_HOURS == 0 )); then
    echo "    skip delete (JOB_MAX_AGE_HOURS=0); listing only"
    maybe_sudo unshare -m -- sh -c 'umount /tmp >/dev/null 2>&1 || exit 0; du -xh --max-depth=2 /tmp 2>/dev/null | sort -h | tail -n 20' || true
    return 0
  fi

  echo "==> delete on-disk /tmp files older than ${JOB_MAX_AGE_HOURS}h"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] unshare -m; umount /tmp; find /tmp -xdev -type f -mmin +$((JOB_MAX_AGE_HOURS * 60)) -print -delete"
    return 0
  fi
  maybe_sudo unshare -m -- sh -c "
    umount /tmp >/dev/null 2>&1 || exit 0
    find /tmp -xdev -type f -mmin +$((JOB_MAX_AGE_HOURS * 60)) -print -delete
    find /tmp -xdev -type d -empty -mindepth 1 -delete
  " 2>/dev/null || echo "    [WARN] hidden /tmp cleanup failed (need root?)"
}

# Paths currently held open (so /var/tmp cleanup does not unlink a live temp file).
declare -A OPEN_PATHS=()
OPEN_PATHS_LOADED=0

load_open_paths() {
  if (( OPEN_PATHS_LOADED == 1 )); then
    return 0
  fi
  OPEN_PATHS_LOADED=1
  local proc fd link
  for proc in /proc/[0-9]*; do
    for fd in "$proc"/fd/*; do
      [[ -L "$fd" ]] || continue
      link="$(readlink "$fd" 2>/dev/null || true)"
      [[ -n "$link" ]] || continue
      link="${link% (deleted)}"
      OPEN_PATHS["$link"]=1
    done
  done
}

path_is_open() {
  load_open_paths
  [[ -n "${OPEN_PATHS[$1]+x}" ]]
}

# Linux core dumps are ELF. Used so a large file that is merely named "core" is left alone.
is_elf_file() {
  local path="$1"
  local sig=""
  if ! command -v od >/dev/null 2>&1; then
    return 1
  fi
  if [[ -r "$path" ]]; then
    sig="$(od -An -t x1 -N 4 -- "$path" 2>/dev/null | tr -d ' \n' || true)"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sig="$(sudo od -An -t x1 -N 4 -- "$path" 2>/dev/null | tr -d ' \n' || true)"
  fi
  [[ "$sig" == "7f454c46" ]]
}

# PM2's own log dir is often /root/.pm2/logs (or $PM2_HOME), not /opt/<service>/shared/logs.
cleanup_pm2_homes() {
  echo ""
  echo "######## PM2 home logs"
  local -a homes=()
  local d real
  if [[ -n "${PM2_HOME:-}" && -d "$PM2_HOME" ]]; then
    homes+=("$PM2_HOME")
  fi
  if [[ -d /root/.pm2 ]]; then
    homes+=("/root/.pm2")
  fi
  shopt -s nullglob
  for d in /home/*/.pm2; do
    [[ -d "$d" ]] && homes+=("$d")
  done
  shopt -u nullglob

  if ((${#homes[@]} == 0)); then
    echo "    (none)"
    return 0
  fi

  local -A seen=()
  for d in "${homes[@]}"; do
    real="$(readlink -f "$d" 2>/dev/null || echo "$d")"
    if [[ -n "${seen[$real]+x}" ]]; then
      continue
    fi
    seen["$real"]=1
    echo "==> $d"
    if [[ -d "$d/logs" ]]; then
      prune_rotated_logs "$d/logs"
      truncate_live_logs "$d/logs"
    else
      echo "    (no logs dir)"
    fi
    truncate_live_log "$d/pm2.log"
  done
}

prune_var_log_dir() {
  local logs_dir="$1"
  local -a rotated=()
  local path
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    rotated+=("$path")
  done < <(
    find "$logs_dir" -maxdepth 1 -type f \( \
        -name '*.gz' -o -name '*.old' -o -name '*.[0-9]' -o -name '*.[0-9][0-9]' \
        -o -name '*-20[0-9][0-9][0-9][0-9][0-9][0-9]' \
      \) -printf '%T@\t%p\n' 2>/dev/null \
      | sort -rn \
      | cut -f2-
  )
  if ((${#rotated[@]} == 0)); then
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

# journald is vacuumed separately. This covers rsyslog/ssm/audit text logs.
cleanup_var_log() {
  echo ""
  echo "######## /var/log"
  if [[ "$CLEAN_VAR_LOG" != "1" ]]; then
    echo "    skipped (CLEAN_VAR_LOG=$CLEAN_VAR_LOG)"
    return 0
  fi
  if [[ ! -d /var/log ]]; then
    echo "    (missing)"
    return 0
  fi

  local dir path base
  while IFS= read -r dir; do
    [[ -n "$dir" && -d "$dir" ]] || continue
    prune_var_log_dir "$dir"
  done < <(
    find /var/log -xdev \( -path /var/log/journal -o -path '/var/log/journal/*' \) -prune -o -type d -print \
      2>/dev/null || true
  )

  local -a named=(
    /var/log/messages
    /var/log/secure
    /var/log/cron
    /var/log/maillog
    /var/log/spooler
  )
  for path in "${named[@]}"; do
    truncate_live_log "$path"
  done

  while IFS= read -r path; do
    [[ -n "$path" && -f "$path" ]] || continue
    base="$(basename "$path")"
    [[ "$base" == *__*.log ]] && continue
    truncate_live_log "$path"
  done < <(
    find /var/log -xdev \( -path /var/log/journal -o -path '/var/log/journal/*' \) -prune -o -type f -name '*.log' -print \
      2>/dev/null || true
  )

  shrink_binary_log /var/log/btmp

  # sysstat binaries (saDD / sarDD) do not match the rotated-log globs.
  if [[ -d /var/log/sa ]]; then
    local -a sa_files=()
    while IFS= read -r path; do
      [[ -n "$path" ]] || continue
      sa_files+=("$path")
    done < <(
      find /var/log/sa -maxdepth 1 -type f \( -name 'sa[0-9]*' -o -name 'sar[0-9]*' \) \
        -printf '%T@\t%p\n' 2>/dev/null | sort -rn | cut -f2-
    )
    if ((${#sa_files[@]} > KEEP_ROTATED)); then
      echo "==> sysstat: /var/log/sa (keep $KEEP_ROTATED newest of ${#sa_files[@]})"
      local i=0
      for path in "${sa_files[@]}"; do
        i=$((i + 1))
        if (( i <= KEEP_ROTATED )); then
          echo "    keep: $path"
          continue
        fi
        echo "    delete: $path"
        run_rm "$path"
      done
    fi
  fi
}

# /var/tmp is on the root volume (unlike tmpfs /tmp). systemd's own age is ~30d;
# 72h drops stale files sooner on small root disks, and skips anything still open.
cleanup_var_tmp() {
  echo ""
  echo "######## /var/tmp"
  if [[ ! -d /var/tmp ]]; then
    echo "    (missing)"
    return 0
  fi
  if (( VAR_TMP_MAX_AGE_HOURS == 0 )); then
    echo "    skipped (VAR_TMP_MAX_AGE_HOURS=0)"
    return 0
  fi

  echo "==> delete files older than ${VAR_TMP_MAX_AGE_HOURS}h (skip open files)"
  local path found=0
  while IFS= read -r path; do
    [[ -n "$path" && -f "$path" ]] || continue
    case "$path" in
      /var/tmp|/var/tmp/*) ;;
      *) continue ;;
    esac
    if path_is_open "$path"; then
      echo "    keep (open): $path"
      continue
    fi
    found=1
    echo "    delete: $path"
    run_rm "$path"
  done < <(find /var/tmp -xdev -type f -mmin +"$((VAR_TMP_MAX_AGE_HOURS * 60))" -print 2>/dev/null || true)

  local dir
  while IFS= read -r dir; do
    [[ -n "$dir" && "$dir" != /var/tmp && -d "$dir" ]] || continue
    if dir_has_cwd_user "$dir"; then
      echo "    keep (in use): $dir"
      continue
    fi
    if [[ -z "$(ls -A "$dir" 2>/dev/null || true)" ]]; then
      run_rm "$dir"
    fi
  done < <(find /var/tmp -xdev -mindepth 1 -depth -type d -empty -print 2>/dev/null || true)

  if (( found == 0 )); then
    echo "    (nothing older than ${VAR_TMP_MAX_AGE_HOURS}h)"
  fi
}

cleanup_coredumps() {
  echo ""
  echo "######## Coredumps"
  if (( COREDUMP_MAX_AGE_HOURS == 0 )); then
    echo "    skipped (COREDUMP_MAX_AGE_HOURS=0)"
    return 0
  fi

  local root path base sz found=0
  for root in /var/lib/systemd/coredump /var/crash; do
    [[ -d "$root" ]] || continue
    while IFS= read -r path; do
      [[ -n "$path" && -f "$path" ]] || continue
      found=1
      echo "    delete: $path ($(bytes_human "$(file_size "$path")"))"
      run_rm "$path"
    done < <(find "$root" -xdev -type f -mmin +"$((COREDUMP_MAX_AGE_HOURS * 60))" -print 2>/dev/null || true)
  done

  local -a roots=()
  [[ -d "$OPT_ROOT" ]] && roots+=("$OPT_ROOT")
  [[ -d /var/tmp ]] && roots+=("/var/tmp")
  [[ -d /root ]] && roots+=("/root")
  shopt -s nullglob
  for root in /home/*; do
    [[ -d "$root" ]] && roots+=("$root")
  done
  shopt -u nullglob

  if ((${#roots[@]} > 0)); then
    while IFS= read -r path; do
      [[ -n "$path" && -f "$path" ]] || continue
      case "$path" in
        */uploads/*|*/node_modules/*|*/.git/*) continue ;;
      esac
      base="$(basename "$path")"
      if [[ "$base" == "core" ]]; then
        sz="$(file_size "$path")"
        # Bare "core" is only removed when it is large; tiny files with that name stay.
        (( sz >= 10485760 )) || continue
      fi
      if ! is_elf_file "$path"; then
        continue
      fi
      if path_is_open "$path"; then
        echo "    keep (open): $path"
        continue
      fi
      found=1
      echo "    delete: $path ($(bytes_human "$(file_size "$path")"))"
      run_rm "$path"
    done < <(
      find "${roots[@]}" -xdev \
        \( -path '*/node_modules' -o -path '*/node_modules/*' \
           -o -path '*/uploads' -o -path '*/uploads/*' \
           -o -path '*/.git' -o -path '*/.git/*' \) -prune \
        -o -type f \( -name 'core.[0-9]*' -o -name 'core' \) \
        -mmin +"$((COREDUMP_MAX_AGE_HOURS * 60))" -print \
        2>/dev/null || true
    )
  fi

  if (( found == 0 )); then
    echo "    (none older than ${COREDUMP_MAX_AGE_HOURS}h)"
  fi
}

# Offline: read the rpmdb. Do not dnf-repoquery (that can refresh metadata).
# Always keep the booted kernel even when it is not among the newest.
cleanup_old_kernels() {
  if [[ "$CLEAN_OLD_KERNELS" != "1" ]]; then
    echo "==> old kernels (skipped, CLEAN_OLD_KERNELS=$CLEAN_OLD_KERNELS)"
    return 0
  fi
  if ! command -v rpm >/dev/null 2>&1; then
    echo "==> old kernels (rpm not installed)"
    return 0
  fi

  local running=""
  running="$(uname -r 2>/dev/null || true)"
  local -a pkgs=()
  local name line
  local -a names=(kernel kernel-core kernel-modules kernel-modules-extra kernel-devel kernel-headers)
  for name in "${names[@]}"; do
    local -a vers=()
    while IFS= read -r line; do
      [[ "$line" =~ ^[A-Za-z0-9._+:-]+$ ]] || continue
      vers+=("$line")
    done < <(rpm -q "$name" --qf '%{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}\n' 2>/dev/null || true)
    if ((${#vers[@]} <= KEEP_KERNELS)); then
      continue
    fi
    local -a ordered=()
    while IFS= read -r line; do
      [[ -n "$line" ]] && ordered+=("$line")
    done < <(printf '%s\n' "${vers[@]}" | sort -V)
    local keep_from=$((${#ordered[@]} - KEEP_KERNELS))
    local i=0
    for line in "${ordered[@]}"; do
      i=$((i + 1))
      if (( i > keep_from )); then
        continue
      fi
      if [[ -n "$running" && "$line" == *"-${running}" ]]; then
        echo "    keep (running): $line"
        continue
      fi
      pkgs+=("$line")
    done
  done

  if ((${#pkgs[@]} == 0)); then
    echo "==> old kernels (none beyond keep $KEEP_KERNELS)"
    return 0
  fi

  echo "==> remove old kernel packages (keep $KEEP_KERNELS newest; running kernel stays)"
  local p
  for p in "${pkgs[@]}"; do
    echo "    $p"
  done
  if [[ "$DRY_RUN" == "1" ]]; then
    if command -v dnf >/dev/null 2>&1; then
      echo "[dry-run] dnf -y remove ${pkgs[*]}"
    else
      echo "[dry-run] rpm -e ${pkgs[*]}"
    fi
    return 0
  fi
  if command -v dnf >/dev/null 2>&1; then
    maybe_sudo dnf -y remove "${pkgs[@]}" || echo "    [WARN] old kernel removal failed"
  else
    maybe_sudo rpm -e "${pkgs[@]}" || echo "    [WARN] old kernel removal failed"
  fi
}

cleanup_user_caches() {
  echo "==> per-user caches (.npm/_cacache, .cache/pip, .cache/yarn)"
  local home rel target any=0
  shopt -s nullglob
  local -a homes=(/root)
  for home in /home/*; do
    [[ -d "$home" ]] && homes+=("$home")
  done
  shopt -u nullglob
  for home in "${homes[@]}"; do
    [[ -d "$home" ]] || continue
    for rel in .npm/_cacache .npm/_logs .cache/pip .cache/yarn .cache/npm; do
      target="$home/$rel"
      if [[ -e "$target" ]]; then
        any=1
        echo "    delete: $target"
        run_rm "$target"
      fi
    done
  done
  if (( any == 0 )); then
    echo "    (none)"
  fi
}

# glibc localedef leaves a full second copy next to the live archive (~200MiB).
cleanup_locale_archive_copy() {
  local live="/usr/lib/locale/locale-archive"
  local copy="/usr/lib/locale/locale-archive.real"
  if [[ ! -f "$copy" || ! -f "$live" ]]; then
    return 0
  fi
  echo "==> delete leftover $copy ($(bytes_human "$(file_size "$copy")"); live archive stays)"
  run_rm "$copy"
}

# uploads/ are application data. Print the big ones so a full disk is explainable
# after ghost files are gone. Never deletes them.
report_large_uploads() {
  echo ""
  echo "######## uploads still on disk (not deleted)"
  local path sz found=0
  while IFS= read -r path; do
    [[ -n "$path" && -f "$path" ]] || continue
    sz="$(file_size "$path")"
    found=1
    echo "    keep: $path ($(bytes_human "$sz"))"
  done < <(find "$OPT_ROOT" -xdev -type f -path '*/uploads/*' -size +50M -printf '%s\t%p\n' 2>/dev/null | sort -n | cut -f2- || true)
  if (( found == 0 )); then
    echo "    (no uploads larger than 50MiB)"
  fi
}

cleanup_system() {
  if [[ "$CLEAN_SYSTEM" != "1" ]]; then
    echo ""
    echo "######## System caches (skipped, CLEAN_SYSTEM=$CLEAN_SYSTEM)"
    return 0
  fi

  echo ""
  echo "######## System caches"

  cleanup_old_kernels
  cleanup_locale_archive_copy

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

  cleanup_user_caches

  if command -v apt-get >/dev/null 2>&1; then
    echo "==> apt-get clean"
    if [[ "$DRY_RUN" == "1" ]]; then
      echo "[dry-run] apt-get clean"
    else
      maybe_sudo apt-get clean || echo "    [WARN] apt-get clean failed (need root?)"
    fi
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

echo "disk-cleanup $PACKAGE_VERSION starting"
echo "  OPT_ROOT=$OPT_ROOT KEEP_RELEASES=$KEEP_RELEASES KEEP_ROTATED=$KEEP_ROTATED"
echo "  MAX_LIVE_LOG_BYTES=$MAX_LIVE_LOG_BYTES KEEP_LIVE_LOG_LINES=$KEEP_LIVE_LOG_LINES JOB_MAX_AGE_HOURS=$JOB_MAX_AGE_HOURS"
echo "  CLEAN_SYSTEM=$CLEAN_SYSTEM JOURNAL_VACUUM_SIZE=$JOURNAL_VACUUM_SIZE CLEAN_VAR_LOG=$CLEAN_VAR_LOG"
echo "  VAR_TMP_MAX_AGE_HOURS=$VAR_TMP_MAX_AGE_HOURS COREDUMP_MAX_AGE_HOURS=$COREDUMP_MAX_AGE_HOURS"
echo "  CLEAN_OLD_KERNELS=$CLEAN_OLD_KERNELS KEEP_KERNELS=$KEEP_KERNELS"
echo "  RECLAIM_OPEN_DELETED=$RECLAIM_OPEN_DELETED MIN_RECLAIM_BYTES=$MIN_RECLAIM_BYTES RECLAIM_WAIT_SECONDS=$RECLAIM_WAIT_SECONDS"
echo "  DRY_RUN=$DRY_RUN"
echo "  note: uploads/ are never deleted by this tool"

collect_skip_pm2_reload
drop_leftover_root_mounts

echo ""
echo "######## Disk snapshot (before)"
report_df_du "before"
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
cleanup_pm2_homes
cleanup_var_log
cleanup_var_tmp
cleanup_coredumps

cleanup_system
report_large_uploads
report_and_maybe_reclaim_open_deleted
clean_hidden_under_tmpfs

echo ""
echo "######## Disk snapshot (after)"
report_df_du "after"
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
