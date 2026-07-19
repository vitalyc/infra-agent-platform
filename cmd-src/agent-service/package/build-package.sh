#!/usr/bin/env bash
# Build dist/agent-service.zip for infra-agent package_command (install scripts + agent-service source).
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_ROOT="$(cd "$PACKAGE_DIR/.." && pwd)"   # cmd-src/agent-service
CMD_SRC_ROOT="$(cd "$PACKAGE_ROOT/.." && pwd)"  # cmd-src
REPO_ROOT="$(cd "$CMD_SRC_ROOT/.." && pwd)"     # repo root
AGENT_SERVICE_ROOT="$REPO_ROOT/agent-service"
AGENT_UI_ROOT="$REPO_ROOT/agent-ui"
SCRIPTS_DIR="$PACKAGE_DIR/scripts"
DIST_DIR="$PACKAGE_ROOT/dist"
STAGING="$DIST_DIR/.package-staging"
OUT_ZIP="$DIST_DIR/agent-service.zip"
SOURCE_DIR="$AGENT_SERVICE_ROOT"

cleanup_package_build_temp() {
  rm -rf "$STAGING"
}
trap cleanup_package_build_temp EXIT

if [[ ! -f "$SOURCE_DIR/package.json" ]]; then
  echo "agent-service not found at $SOURCE_DIR" >&2
  exit 1
fi
if [[ ! -d "$SCRIPTS_DIR" ]]; then
  echo "Package scripts not found at $SCRIPTS_DIR" >&2
  exit 1
fi
if [[ ! -f "$AGENT_UI_ROOT/package.json" ]]; then
  echo "agent-ui not found at $AGENT_UI_ROOT" >&2
  exit 1
fi

cleanup_package_build_temp
mkdir -p "$STAGING/agent-service" "$DIST_DIR"

echo "==> Stage agent-service source + package scripts"
rsync -a \
  --exclude node_modules \
  --exclude dist \
  --exclude .env \
  --exclude .npmrc \
  --exclude '*.log' \
  "$SOURCE_DIR/" "$STAGING/agent-service/"

echo "==> Stage agent-ui (Windows install)"
rsync -a \
  --exclude node_modules \
  --exclude .env \
  --exclude '*.log' \
  "$AGENT_UI_ROOT/" "$STAGING/agent-ui/"

NPMRC_SRC="$PACKAGE_DIR/.npmrc"
if [[ ! -f "$NPMRC_SRC" ]]; then
  NPMRC_SRC="$SOURCE_DIR/.npmrc"
fi
if [[ ! -f "$NPMRC_SRC" ]]; then
  echo "Missing package/.npmrc (or agent-service/.npmrc) for @tgitech/* GitHub Packages auth." >&2
  exit 1
fi
mkdir -p "$STAGING/shared"
cp "$NPMRC_SRC" "$STAGING/shared/.npmrc"

cp "$SCRIPTS_DIR/install.sh" "$STAGING/install.sh"
cp "$SCRIPTS_DIR/install.ps1" "$STAGING/install.ps1"
cp "$SCRIPTS_DIR/ecosystem.config.cjs" "$STAGING/"
cp "$SCRIPTS_DIR/commands.json" "$STAGING/"
chmod +x "$STAGING/install.sh"

echo "==> Create $OUT_ZIP"
rm -f "$OUT_ZIP"
(
  cd "$STAGING"
  zip -rq "$OUT_ZIP" . -x "*.git*"
)

SHA="$(sha256sum "$OUT_ZIP" | awk '{print $1}')"
SIZE="$(wc -c < "$OUT_ZIP" | tr -d ' ')"

echo ""
echo "Built: $OUT_ZIP"
echo "SHA256: $SHA"
echo "Size:   $SIZE bytes"
echo ""
echo "Publish to control plane: package/publish-package.sh"
echo "Package commands: agent-service/install-linux | agent-service/install-windows"

trap - EXIT
cleanup_package_build_temp
