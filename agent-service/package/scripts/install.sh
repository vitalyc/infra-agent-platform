#!/usr/bin/env bash
# Install or update agent-service under /opt/infra-agent and register PM2 service "infra-agent-service".
# Run from package_command extract root (agent cwd = package root).
set -euo pipefail

# Fixed PM2 process name — do not use APP_NAME from the environment (agent sets APP_NAME=infra-agent-service).
PM2_APP_NAME="infra-agent-service"
BASE_DIR="/opt/infra-agent"
RELEASES_DIR="$BASE_DIR/releases"
SHARED_DIR="$BASE_DIR/shared"
SERVICE_DIR="agent-service"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

RELEASE_VERSION="$(date -u +%Y%m%d.%H%M%S)"
if [[ -n "${RUN_ID:-}" ]]; then
  RELEASE_VERSION="${RELEASE_VERSION}-${RUN_ID}"
fi
KEEP_RELEASES="${KEEP_RELEASES:-10}"
HEALTH_URL="${HEALTH_URL:-}"
PIPELINE="${PIPELINE:-infra-agent-package-command}"

NEW_DIR="$RELEASES_DIR/$RELEASE_VERSION"
SERVICE_ROOT="$NEW_DIR/$SERVICE_DIR"

echo "Installing agent-service $RELEASE_VERSION -> $NEW_DIR"

mkdir -p "$RELEASES_DIR" "$SHARED_DIR/logs"

if [[ ! -f "$SHARED_DIR/.env" ]]; then
  if [[ -f "$ROOT/$SERVICE_DIR/.env.example" ]]; then
    echo "[WARN] No $SHARED_DIR/.env — copy $ROOT/$SERVICE_DIR/.env.example to $SHARED_DIR/.env when ready."
  else
    echo "[WARN] No $SHARED_DIR/.env — package installed without env file."
  fi
fi

PREV=""
if [[ -L "$BASE_DIR/current" ]]; then
  PREV="$(readlink -f "$BASE_DIR/current" || true)"
fi
echo "Previous: ${PREV:-<none>}"

if [[ -e "$NEW_DIR" ]]; then
  echo "[WARN] Release already exists, removing: $NEW_DIR"
  rm -rf "$NEW_DIR"
fi

mkdir -p "$NEW_DIR"
rsync -a \
  --exclude install.sh \
  --exclude install.ps1 \
  --exclude commands.json \
  --exclude ecosystem.config.cjs \
  --exclude agent-ui \
  --exclude '.env' \
  --exclude 'node_modules' \
  "$ROOT/" "$NEW_DIR/"

if [[ ! -d "$SERVICE_ROOT" ]]; then
  echo "[ERROR] Missing $SERVICE_DIR/ in package root."
  exit 1
fi

if [[ -f "$SHARED_DIR/.env" ]]; then
  ln -sfn "$SHARED_DIR/.env" "$SERVICE_ROOT/.env"
fi
if [[ -f "$SHARED_DIR/.npmrc" ]]; then
  ln -sfn "$SHARED_DIR/.npmrc" "$SERVICE_ROOT/.npmrc"
else
  echo "[ERROR] Missing $SHARED_DIR/.npmrc (GitHub Packages auth for @tgitech/*)."
  echo "        Create it with @tgitech:registry and //npm.pkg.github.com/:_authToken=..."
  exit 1
fi

echo "Running npm ci --omit=dev in $SERVICE_ROOT ..."
(
  cd "$SERVICE_ROOT"
  npm ci --omit=dev --no-audit --no-fund
)

if [[ ! -f "$SERVICE_ROOT/node_modules/@tgitech/config/package.json" ]]; then
  echo "[ERROR] @tgitech/config missing after npm ci."
  echo "        Check $SHARED_DIR/.npmrc and that package-lock.json resolves @tgitech/* from npm.pkg.github.com."
  exit 1
fi

cat > "$SHARED_DIR/ecosystem.config.cjs" <<EOF
module.exports = {
  apps: [
    {
      name: "$PM2_APP_NAME",
      cwd: "$BASE_DIR/current/$SERVICE_DIR",
      script: "src/server.js",
      autorestart: true,
      watch: false,
      time: true,
      out_file: "$SHARED_DIR/logs/out.log",
      error_file: "$SHARED_DIR/logs/err.log",
      merge_logs: true,
    },
  ],
};
EOF

cat > "$NEW_DIR/release.json" <<EOF
{
  "product": "agent-service",
  "version": "$RELEASE_VERSION",
  "deployedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")",
  "pipeline": "$PIPELINE"
}
EOF

ln -sfn "$NEW_DIR" "$BASE_DIR/current"

echo "PM2: register or reload $PM2_APP_NAME (cwd $BASE_DIR/current/$SERVICE_DIR) ..."
if pm2 describe "$PM2_APP_NAME" >/dev/null 2>&1; then
  pm2 reload "$PM2_APP_NAME" --update-env
else
  pm2 start "$SHARED_DIR/ecosystem.config.cjs" --only "$PM2_APP_NAME"
fi
pm2 save
echo "[OK] PM2 $PM2_APP_NAME updated"

if [[ -f "$SHARED_DIR/.env" ]]; then
  if [[ -z "$HEALTH_URL" ]]; then
    PORT="$(grep -E '^AGENT_LOCAL_PORT=' "$SHARED_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
    PORT="${PORT:-42873}"
    HEALTH_URL="http://127.0.0.1:${PORT}/health"
  fi

  if [[ -n "$HEALTH_URL" ]]; then
    echo "Health check: $HEALTH_URL"
    ok=0
    for i in $(seq 1 20); do
      if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null; then
        ok=1
        break
      fi
      echo "[WARN] Attempt $i/20 — not ready, waiting..."
      sleep 1
    done
    if [[ "$ok" -ne 1 ]]; then
      echo "[ERROR] Health check failed"
      if [[ -n "$PREV" && -d "$PREV" ]]; then
        ln -sfn "$PREV" "$BASE_DIR/current"
        pm2 reload "$PM2_APP_NAME" --update-env || true
        pm2 save || true
        echo "[OK] Rolled back to: $PREV"
      fi
      exit 1
    fi
    echo "[OK] Health check passed"
  fi
else
  echo "[WARN] Skipping health check (no $SHARED_DIR/.env)."
fi

if [[ "$KEEP_RELEASES" =~ ^[0-9]+$ ]] && (( KEEP_RELEASES > 0 )); then
  echo "Cleanup: keeping last $KEEP_RELEASES releases"
  ls -1dt "$RELEASES_DIR"/* 2>/dev/null \
    | tail -n +"$((KEEP_RELEASES + 1))" \
    | xargs -r rm -rf
fi

echo "[OK] $PM2_APP_NAME $RELEASE_VERSION deployed at $BASE_DIR/current"
