#!/usr/bin/env bash
# Shared finalize steps for Linux agent-service deploy (Git tarball or package_command install).
# Required env: APP_NAME BASE_DIR SHARED_DIR NEW_DIR SERVICE_DIR RELEASE_VERSION PIPELINE ECOSYSTEM_FILE
# Optional: HEALTH_URL KEEP_RELEASES PREV ENSURE_DOTENV (KEY=value upserted into SHARED_DIR/.env)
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

if [ ! -f "$SHARED_DIR/.env" ]; then
  DEFAULT_ENV="$NEW_DIR/$SERVICE_DIR/env.default"
  if [ -f "$DEFAULT_ENV" ]; then
    cp "$DEFAULT_ENV" "$SHARED_DIR/.env"
    echo "[OK] Seeded $SHARED_DIR/.env from env.default"
  else
    echo "[WARN] No $SHARED_DIR/.env and no env.default in this release"
  fi
fi

ln -sfn "$SHARED_DIR/.env" "$NEW_DIR/$SERVICE_DIR/.env" || true

if [ -n "${ENSURE_DOTENV:-}" ]; then
  key="${ENSURE_DOTENV%%=*}"
  val="${ENSURE_DOTENV#*=}"
  if [ -z "$key" ] || [ "$key" = "$ENSURE_DOTENV" ]; then
    echo "[ERROR] ENSURE_DOTENV must be KEY=value, got: $ENSURE_DOTENV"
    exit 1
  fi
  if [ ! -f "$SHARED_DIR/.env" ]; then
    echo "[WARN] No $SHARED_DIR/.env; skip ENSURE_DOTENV $key=$val"
  else
    if grep -Eq "^${key}=" "$SHARED_DIR/.env"; then
      sed -i "s|^${key}=.*|${key}=${val}|" "$SHARED_DIR/.env"
    else
      printf '%s=%s\n' "$key" "$val" >> "$SHARED_DIR/.env"
    fi
    echo "[OK] Registered $key=$val in $SHARED_DIR/.env"
  fi
fi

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

# reload does not apply ecosystem cwd/script changes; delete+start ensures config is picked up
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 delete "$APP_NAME" || true
fi
pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME"
pm2 save

if [ -n "$HEALTH_URL" ]; then
  echo "Health check: $HEALTH_URL"
  ok=0
  for i in {1..20}; do
    if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null; then
      ok=1
      break
    fi
    echo "[WARN] Attempt $i/20 — not ready, waiting..."
    sleep 1
  done

  if [ "$ok" -ne 1 ]; then
    echo "[ERROR] Health check failed — rolling back"
    if [ -n "$PREV" ] && [ -d "$PREV" ]; then
      ln -sfn "$PREV" "$BASE_DIR/current"
      pm2 delete "$APP_NAME" 2>/dev/null || true
      pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME" || true
      pm2 save || true
      echo "[OK] Rolled back to: $PREV"
    else
      echo "[WARN] No previous release to roll back to"
    fi
    exit 1
  fi
  echo "[OK] Health check passed"
fi

if [[ "$KEEP_RELEASES" =~ ^[0-9]+$ ]] && (( KEEP_RELEASES > 0 )); then
  echo "Cleanup: keeping last $KEEP_RELEASES releases"
  ls -1dt "$BASE_DIR/releases"/* 2>/dev/null \
    | tail -n +"$((KEEP_RELEASES + 1))" \
    | xargs -r rm -rf
fi

echo "[OK] $APP_NAME $RELEASE_VERSION deployed"
