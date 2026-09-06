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

export APP_NAME BASE_DIR SHARED_DIR NEW_DIR SERVICE_DIR RELEASE_VERSION PIPELINE KEEP_RELEASES HEALTH_URL PREV
export ECOSYSTEM_FILE="$ECOSYSTEM"
export ENSURE_DOTENV="${ENSURE_DOTENV:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$SCRIPT_DIR/deploy-linux-core.sh"
