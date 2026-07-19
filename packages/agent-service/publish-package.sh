#!/usr/bin/env bash
# Copy dist/agent-service.zip to infra-agent-platform commands/ for control-plane catalog.
set -euo pipefail

PACKAGE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"  # packages/agent-service
PACKAGES_ROOT="$(cd "$PACKAGE_ROOT/.." && pwd)"               # packages
REPO_ROOT="$(cd "$PACKAGES_ROOT/.." && pwd)"                  # repo root
SRC_ZIP="${1:-$PACKAGE_ROOT/dist/agent-service.zip}"
DEST="${2:-$REPO_ROOT/commands/agent-service.zip}"

if [[ ! -f "$SRC_ZIP" ]]; then
  echo "Build artifact not found: $SRC_ZIP — run build-package.sh first" >&2
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
cp "$SRC_ZIP" "$DEST"
SHA="$(sha256sum "$DEST" | awk '{print $1}')"
echo "Published: $DEST"
echo "SHA256: $SHA"
