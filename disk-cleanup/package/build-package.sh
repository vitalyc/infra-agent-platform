#!/usr/bin/env bash
# Build dist/disk-cleanup.zip for infra-agent package_command (Linux disk cleanup).
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_ROOT="$(cd "$PACKAGE_DIR/.." && pwd)"
SCRIPTS_DIR="$PACKAGE_DIR/scripts"
DIST_DIR="$PACKAGE_ROOT/dist"
STAGING="$DIST_DIR/.package-staging"
OUT_ZIP="$DIST_DIR/disk-cleanup.zip"

cleanup_package_build_temp() {
  rm -rf "$STAGING"
}
trap cleanup_package_build_temp EXIT

if [[ ! -d "$SCRIPTS_DIR" ]]; then
  echo "Package scripts not found at $SCRIPTS_DIR" >&2
  exit 1
fi

cleanup_package_build_temp
mkdir -p "$STAGING" "$DIST_DIR"

echo "==> Stage disk-cleanup package scripts"
cp "$SCRIPTS_DIR/cleanup-disk.sh" "$STAGING/cleanup-disk.sh"
cp "$SCRIPTS_DIR/commands.json" "$STAGING/commands.json"
chmod +x "$STAGING/cleanup-disk.sh"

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
echo "Package command: disk-cleanup/clean"

trap - EXIT
cleanup_package_build_temp
