#!/usr/bin/env bash
set -euo pipefail

APP_NAME="${APP_NAME:-infra-agent-service}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/infra-agent}"
SERVICE_DIR="${SERVICE_DIR:-agent-service}"
BASE_DIR="$INSTALL_ROOT"
RELEASES_DIR="$BASE_DIR/releases"
SHARED_DIR="$BASE_DIR/shared"

TARBALL_PATH="${TARBALL_PATH:-/tmp/release.tgz}"
TARBALL_SHA="${TARBALL_SHA:-/tmp/release.tgz.sha256}"
ECOSYSTEM="${ECOSYSTEM:-/tmp/ecosystem.config.cjs}"

RELEASE_VERSION="${RELEASE_VERSION:?RELEASE_VERSION is required}"
KEEP_RELEASES="${KEEP_RELEASES:-10}"
HEALTH_URL="${HEALTH_URL:-}"
PIPELINE="${PIPELINE:-actions}"

NEW_DIR="$RELEASES_DIR/$RELEASE_VERSION"

if test -e "$NEW_DIR"; then
  echo "[ERROR] Release already exists: $NEW_DIR"
  exit 1
fi

echo "Deploying $APP_NAME $RELEASE_VERSION -> $NEW_DIR"
mkdir -p "$NEW_DIR"

PREV=""
if [ -L "$BASE_DIR/current" ]; then
  PREV="$(readlink -f "$BASE_DIR/current" || true)"
fi
echo "Previous: ${PREV:-<none>}"

if [ -f "$TARBALL_SHA" ]; then
  (cd /tmp && sha256sum -c "$(basename "$TARBALL_SHA")")
else
  echo "[WARN] No checksum file at $TARBALL_SHA"
fi

tar -xzf "$TARBALL_PATH" -C "$NEW_DIR" --no-same-owner

mkdir -p "$SHARED_DIR/logs"

ln -sfn "$SHARED_DIR/.env" "$NEW_DIR/$SERVICE_DIR/.env" || true

cp "$ECOSYSTEM" "$SHARED_DIR/ecosystem.config.cjs"

cat > "$NEW_DIR/release.json" <<EOF
{
  "product": "infra-agent-platform",
  "version": "$RELEASE_VERSION",
  "deployedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "pipeline": "$PIPELINE"
}
EOF

ln -sfn "$NEW_DIR" "$BASE_DIR/current"

if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 reload "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME"
else
  pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME"
fi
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
      pm2 reload "$SHARED_DIR/ecosystem.config.cjs" --only "$APP_NAME" || true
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
  ls -1dt "$RELEASES_DIR"/* 2>/dev/null \
    | tail -n +"$((KEEP_RELEASES + 1))" \
    | xargs -r rm -rf
fi

echo "[OK] $APP_NAME $RELEASE_VERSION deployed"
