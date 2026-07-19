#!/usr/bin/env bash
# Copy dist/disk-cleanup.zip to infra-agent-platform commands/AL2023/ for control-plane catalog.
set -euo pipefail

PACKAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_ROOT="$(cd "$PACKAGE_DIR/.." && pwd)"   # cmd-src/disk-cleanup
CMD_SRC_ROOT="$(cd "$PACKAGE_ROOT/.." && pwd)"  # cmd-src
REPO_ROOT="$(cd "$CMD_SRC_ROOT/.." && pwd)"     # repo root
SRC_ZIP="${1:-$PACKAGE_ROOT/dist/disk-cleanup.zip}"
DEST="${2:-$REPO_ROOT/commands/AL2023/disk-cleanup.zip}"

if [[ ! -f "$SRC_ZIP" ]]; then
  echo "Build artifact not found: $SRC_ZIP — run package/build-package.sh first" >&2
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
cp "$SRC_ZIP" "$DEST"
SHA="$(sha256sum "$DEST" | awk '{print $1}')"
echo "Published: $DEST"
echo "SHA256: $SHA"
