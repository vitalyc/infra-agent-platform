#!/usr/bin/env bash
# Free disk under /opt/<service>: prune old releases and rotated *.gz logs.
# Env:
#   OPT_ROOT       default /opt
#   KEEP_RELEASES  default 2 (never deletes the release linked by current)
#   KEEP_GZ        default 1 (newest *.gz kept per logs directory)
#   DRY_RUN        if 1, print actions only
set -euo pipefail

OPT_ROOT="${OPT_ROOT:-/opt}"
KEEP_RELEASES="${KEEP_RELEASES:-2}"
KEEP_GZ="${KEEP_GZ:-1}"
DRY_RUN="${DRY_RUN:-0}"

if [[ ! "$KEEP_RELEASES" =~ ^[0-9]+$ ]] || (( KEEP_RELEASES < 1 )); then
  echo "[ERR] KEEP_RELEASES must be a positive integer (got: $KEEP_RELEASES)" >&2
  exit 1
fi
if [[ ! "$KEEP_GZ" =~ ^[0-9]+$ ]] || (( KEEP_GZ < 0 )); then
  echo "[ERR] KEEP_GZ must be a non-negative integer (got: $KEEP_GZ)" >&2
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

bytes_human() {
  local b="${1:-0}"
  if command -v numfmt >/dev/null 2>&1; then
    numfmt --to=iec --suffix=B "$b" 2>/dev/null || echo "${b}B"
  else
    echo "${b}B"
  fi
}

prune_releases() {
  local service_dir="$1"
  local releases_dir="$service_dir/releases"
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

    # Keep N newest by mtime, and never remove the live current symlink target.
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

prune_gz_logs() {
  local logs_dir="$1"

  if [[ ! -d "$logs_dir" ]]; then
    return 0
  fi

  local -a gz_files=()
  local path
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    gz_files+=("$path")
  done < <(ls -1t "$logs_dir"/*.gz 2>/dev/null || true)

  if ((${#gz_files[@]} == 0)); then
    echo "==> Logs: $logs_dir (no *.gz)"
    return 0
  fi

  echo "==> Logs: $logs_dir (keep $KEEP_GZ newest *.gz of ${#gz_files[@]})"
  local i=0
  for path in "${gz_files[@]}"; do
    i=$((i + 1))
    if (( i <= KEEP_GZ )); then
      echo "    keep: $path"
      continue
    fi
    echo "    delete: $path"
    run_rm "$path"
  done
}

cleanup_service() {
  local service_dir="$1"
  local name
  name="$(basename "$service_dir")"

  if [[ ! -d "$service_dir/releases" && ! -d "$service_dir/shared/logs" && ! -d "$service_dir/current/logs" ]]; then
    return 0
  fi

  echo ""
  echo "######## /opt service: $name ($service_dir)"
  prune_releases "$service_dir"
  prune_gz_logs "$service_dir/shared/logs"
  prune_gz_logs "$service_dir/current/logs"
}

echo "disk-cleanup starting"
echo "  OPT_ROOT=$OPT_ROOT KEEP_RELEASES=$KEEP_RELEASES KEEP_GZ=$KEEP_GZ DRY_RUN=$DRY_RUN"

df_before="$(df -Pk "$OPT_ROOT" 2>/dev/null | awk 'NR==2 {print $4}')" || df_before=""

shopt -s nullglob
for service_dir in "$OPT_ROOT"/*; do
  [[ -d "$service_dir" ]] || continue
  cleanup_service "$service_dir"
done
shopt -u nullglob

df_after="$(df -Pk "$OPT_ROOT" 2>/dev/null | awk 'NR==2 {print $4}')" || df_after=""
if [[ -n "$df_before" && -n "$df_after" ]]; then
  freed_kb=$((df_after - df_before))
  if (( freed_kb < 0 )); then freed_kb=0; fi
  echo ""
  echo "[OK] disk-cleanup finished; free space delta ~$(bytes_human $((freed_kb * 1024))) on $OPT_ROOT"
else
  echo ""
  echo "[OK] disk-cleanup finished"
fi
