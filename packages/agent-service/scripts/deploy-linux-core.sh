#!/usr/bin/env bash
# Shared finalize steps for Linux agent-service deploy (Git tarball or package_command install).
# Required env: APP_NAME BASE_DIR SHARED_DIR NEW_DIR SERVICE_DIR RELEASE_VERSION PIPELINE ECOSYSTEM_FILE
# Optional: HEALTH_URL KEEP_RELEASES PREV
set -euo pipefail

: "${APP_NAME:?APP_NAME is required}"
: "${BASE_DIR:?BASE_DIR is required}"
: "${SHARED_DIR:?SHARED_DIR is required}"
: "${NEW_DIR:?NEW_DIR is required}"
: "${SERVICE_DIR:?SERVICE_DIR is required}"
: "${RELEASE_VERSION:?RELEASE_VERSION is required}"
: "${PIPELINE:?PIPELINE is required}"
: "${ECOSYSTEM_FILE:?ECOSYSTEM_FILE is required}"

KEEP_RELEASES="${KEEP_RELEASES:-10}"
HEALTH_URL="${HEALTH_URL:-}"
PREV="${PREV:-}"

mkdir -p "$SHARED_DIR/logs" "$SHARED_DIR/service-config"

ln -sfn "$SHARED_DIR/.env" "$NEW_DIR/$SERVICE_DIR/.env" || true

cp "$ECOSYSTEM_FILE" "$SHARED_DIR/ecosystem.config.cjs"

cat > "$NEW_DIR/release.json" <<EOF
{
  "product": "infra-agent-platform",
  "version": "$RELEASE_VERSION",
  "deployedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "pipeline": "$PIPELINE"
}
EOF

ln -sfn "$NEW_DIR" "$BASE_DIR/current"

pm2_restart_in_process() {
  # reload does not apply ecosystem cwd/script changes; delete+start ensures config is picked up
  if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    pm2 delete "$APP_NAME" || true
  fi
  pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME"
  pm2 save
}

run_health_check_or_rollback() {
  if [ -z "$HEALTH_URL" ]; then
    return 0
  fi
  echo "Health check: $HEALTH_URL"
  ok=0
  for i in {1..20}; do
    if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null; then
      ok=1
      break
    fi
    echo "[WARN] Attempt $i/20 - not ready, waiting..."
    sleep 1
  done

  if [ "$ok" -ne 1 ]; then
    echo "[ERROR] Health check failed - rolling back"
    if [ -n "$PREV" ] && [ -d "$PREV" ]; then
      ln -sfn "$PREV" "$BASE_DIR/current"
      pm2 delete "$APP_NAME" 2>/dev/null || true
      pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME" || true
      pm2 save || true
      echo "[OK] Rolled back to: $PREV"
    else
      echo "[WARN] No previous release to roll back to"
    fi
    return 1
  fi
  echo "[OK] Health check passed"
  return 0
}

cleanup_old_releases() {
  if [[ "$KEEP_RELEASES" =~ ^[0-9]+$ ]] && (( KEEP_RELEASES > 0 )); then
    echo "Cleanup: keeping last $KEEP_RELEASES releases"
    ls -1dt "$BASE_DIR/releases"/* 2>/dev/null \
      | tail -n +"$((KEEP_RELEASES + 1))" \
      | xargs -r rm -rf
  fi
}

# Exceptional self-update: package jobs run under this same PM2 app.
# In-process pm2 delete would kill the job; Plane would show failure after a successful stage.
# When RUN_ID is set, detach PM2 restart so the agent can report job success first.
if [[ -n "${RUN_ID:-}" ]]; then
  DELAY_SEC=8
  JOBS_DIR="$SHARED_DIR/jobs"
  mkdir -p "$JOBS_DIR"
  RESTART_SH="$JOBS_DIR/self-restart-${RELEASE_VERSION}.sh"
  RESTART_LOG="$JOBS_DIR/self-restart-${RELEASE_VERSION}.log"

  cat > "$RESTART_SH" <<EOF
#!/usr/bin/env bash
set -euo pipefail
LOG="$RESTART_LOG"
log() { echo "\$(date -u +"%Y-%m-%dT%H:%M:%SZ") \$*" | tee -a "\$LOG"; }
log "self-restart begin for $APP_NAME (release $RELEASE_VERSION)"
sleep $DELAY_SEC
export APP_NAME="$APP_NAME"
export SHARED_DIR="$SHARED_DIR"
export HEALTH_URL="$HEALTH_URL"
export PREV="$PREV"
export BASE_DIR="$BASE_DIR"
if pm2 describe "\$APP_NAME" >/dev/null 2>&1; then
  log "pm2 delete \$APP_NAME"
  pm2 delete "\$APP_NAME" || true
fi
log "pm2 start \$SHARED_DIR/ecosystem.config.cjs --only \$APP_NAME"
pm2 start "\$SHARED_DIR/ecosystem.config.cjs" --only "\$APP_NAME"
pm2 save
if [ -n "\$HEALTH_URL" ]; then
  ok=0
  for i in {1..20}; do
    if curl -fsS --max-time 2 "\$HEALTH_URL" >/dev/null; then
      ok=1
      break
    fi
    log "[WARN] health attempt \$i/20"
    sleep 1
  done
  if [ "\$ok" -ne 1 ]; then
    log "[ERROR] health check failed - rolling back"
    if [ -n "\$PREV" ] && [ -d "\$PREV" ]; then
      ln -sfn "\$PREV" "\$BASE_DIR/current"
      pm2 delete "\$APP_NAME" 2>/dev/null || true
      pm2 start "\$SHARED_DIR/ecosystem.config.cjs" --only "\$APP_NAME" || true
      pm2 save || true
      log "[OK] rolled back to \$PREV"
    fi
    exit 1
  fi
  log "[OK] health check passed"
fi
log "self-restart done - host should return GREEN if agent heartbeats again"
EOF
  chmod +x "$RESTART_SH"

  echo ""
  echo "[SELF-UPDATE] This package job updates $APP_NAME while that same PM2 process is running the job."
  echo "[SELF-UPDATE] Calling 'pm2 delete $APP_NAME' in-process would kill this install mid-flight;"
  echo "[SELF-UPDATE] Plane would then show failure even though staging already succeeded."
  echo "[SELF-UPDATE] Release is staged at $BASE_DIR/current ($RELEASE_VERSION)."
  echo "[SELF-UPDATE] Detaching PM2 restart in ~${DELAY_SEC}s so this job can exit 0 and report success first."
  echo "[SELF-UPDATE] Success signal: host returns GREEN (agent heartbeats again)."
  echo "[SELF-UPDATE] Restart script: $RESTART_SH"
  echo "[SELF-UPDATE] Restart log:    $RESTART_LOG"
  echo ""

  nohup bash "$RESTART_SH" >/dev/null 2>&1 &
  disown || true

  cleanup_old_releases
  echo "[OK] $APP_NAME $RELEASE_VERSION staged at $BASE_DIR/current (PM2 restart detached)"
  echo "[OK] Self-update: job exiting 0 - watch host go GREEN after restart"
  exit 0
fi

pm2_restart_in_process
run_health_check_or_rollback || exit 1
cleanup_old_releases

echo "[OK] $APP_NAME $RELEASE_VERSION deployed"
