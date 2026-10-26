#!/usr/bin/env bash
# Package-command install: same layout and finalize steps as .github/scripts/deploy_ec2.sh (Git deploy).
# Difference: stages agent-service/ from the extracted package zip and runs npm ci on the host.
set -euo pipefail

APP_NAME="${APP_NAME:-infra-agent-service}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/infra-agent}"
SERVICE_DIR="${SERVICE_DIR:-agent-service}"
BASE_DIR="$INSTALL_ROOT"
RELEASES_DIR="$BASE_DIR/releases"
SHARED_DIR="$BASE_DIR/shared"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$ROOT/$SERVICE_DIR"
ECOSYSTEM="$ROOT/ecosystem.config.cjs"

RELEASE_VERSION="$(date -u +%Y%m%d.%H%M%S)"
if [[ -n "${RUN_ID:-}" ]]; then
  RELEASE_VERSION="${RELEASE_VERSION}-${RUN_ID}"
fi
KEEP_RELEASES="${KEEP_RELEASES:-10}"
HEALTH_URL="${HEALTH_URL:-}"
PIPELINE="${PIPELINE:-infra-agent-package-command}"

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

if [ ! -d "$SOURCE_DIR" ]; then
  echo "[ERROR] Missing $SERVICE_DIR/ in package root."
  exit 1
fi

mkdir -p "$NEW_DIR/$SERVICE_DIR"

rsync -a \
  --exclude node_modules \
  --exclude '.env' \
  --exclude '.npmrc' \
  --exclude '*.log' \
  "$SOURCE_DIR/" "$NEW_DIR/$SERVICE_DIR/"

if [[ ! -f "$NEW_DIR/$SERVICE_DIR/package.json" ]]; then
  echo "[ERROR] Missing package.json in staged release ($NEW_DIR/$SERVICE_DIR)."
  exit 1
fi

BUNDLED_NPMRC="$ROOT/shared/.npmrc"
mkdir -p "$SHARED_DIR"
if [[ ! -f "$SHARED_DIR/.npmrc" ]]; then
  if [[ ! -f "$BUNDLED_NPMRC" ]]; then
    echo "[ERROR] Missing $SHARED_DIR/.npmrc and no bundled shared/.npmrc in package."
    echo "        Create $SHARED_DIR/.npmrc with @tgitech:registry and //npm.pkg.github.com/:_authToken=..."
    exit 1
  fi
  cp "$BUNDLED_NPMRC" "$SHARED_DIR/.npmrc"
  chmod 600 "$SHARED_DIR/.npmrc"
  echo "Seeded $SHARED_DIR/.npmrc from package."
fi
ln -sfn "$SHARED_DIR/.npmrc" "$NEW_DIR/$SERVICE_DIR/.npmrc"

echo "Running npm ci --omit=dev --loglevel verbose in $NEW_DIR/$SERVICE_DIR ..."
echo "node: $(command -v node || true) $(node -v 2>/dev/null || true)"
echo "npm: $(command -v npm || true) $(npm -v 2>/dev/null || true)"
if [[ -f "$SHARED_DIR/.npmrc" ]]; then
  echo "npmrc $SHARED_DIR/.npmrc (tokens redacted):"
  sed -E 's/(_authToken|_password|_auth)=.*/\1=***/I' "$SHARED_DIR/.npmrc"
fi
(
  cd "$NEW_DIR/$SERVICE_DIR"
  npm ci --omit=dev --no-audit --no-fund --loglevel verbose --progress=false
)

if [[ ! -f "$NEW_DIR/$SERVICE_DIR/node_modules/@tgitech/config/package.json" ]]; then
  echo "[ERROR] @tgitech/config missing after npm ci."
  echo "        Check $SHARED_DIR/.npmrc and that package-lock.json resolves @tgitech/* from npm.pkg.github.com."
  exit 1
fi

if [[ -z "$HEALTH_URL" && -f "$SHARED_DIR/.env" ]]; then
  PORT="$(grep -E '^AGENT_LOCAL_PORT=' "$SHARED_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
  PORT="${PORT:-42873}"
  HEALTH_URL="http://127.0.0.1:${PORT}/health"
fi

export APP_NAME BASE_DIR SHARED_DIR NEW_DIR SERVICE_DIR RELEASE_VERSION PIPELINE KEEP_RELEASES HEALTH_URL PREV
export ECOSYSTEM_FILE="$ECOSYSTEM"
bash "$ROOT/deploy-linux-core.sh"
