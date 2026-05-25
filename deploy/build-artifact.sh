#!/usr/bin/env bash
# Build a production agent-service + agent-ui tarball for SSM deploy.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGING="${STAGING_DIR:-$ROOT/.deploy-staging}"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
OUT_FORMAT="${OUT_FORMAT:-tgz}"
CONFIG_SRC="${TGITECH_CONFIG_SRC:-}"
RELEASE_VERSION="${RELEASE_VERSION:-}"

rm -rf "$STAGING"
mkdir -p "$STAGING/vendor" "$OUT_DIR"

resolve_config_src() {
  if [[ -n "$CONFIG_SRC" && -d "$CONFIG_SRC" ]]; then
    echo "$CONFIG_SRC"
    return
  fi
  local vendored="$ROOT/vendor/@tgitech/config"
  if [[ -d "$vendored" ]]; then
    echo "$vendored"
    return
  fi
  local sibling="$ROOT/../tgitech-backend-kit/packages/config"
  if [[ -d "$sibling" ]]; then
    echo "$sibling"
    return
  fi
  echo "Missing @tgitech/config. Expected vendor/@tgitech/config in this repo." >&2
  exit 1
}

CONFIG_SRC="$(resolve_config_src)"
cp -R "$CONFIG_SRC" "$STAGING/vendor/config"

copy_tree() {
  local name="$1"
  rsync -a --exclude node_modules --exclude .env "$ROOT/$name/" "$STAGING/$name/"
}

copy_tree agent-service
copy_tree agent-ui
if [[ -d "$ROOT/lib" ]]; then
  mkdir -p "$STAGING/lib"
  rsync -a "$ROOT/lib/" "$STAGING/lib/"
fi

node -e "
const fs = require('fs');
const path = require('path');
const root = process.argv[1];
const pkgPath = path.join(root, 'agent-service', 'package.json');
const lockPath = path.join(root, 'agent-service', 'package-lock.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.dependencies['@tgitech/config'] = 'file:../vendor/config';
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
// Lock file still points at tgitech-backend-kit; refresh for vendored path.
if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
" "$STAGING"

echo "Running npm install in agent-service (vendored @tgitech/config)..."
(
  cd "$STAGING/agent-service"
  npm install --omit=dev --no-audit --no-fund
)

if [[ "$OUT_FORMAT" == "tgz" ]]; then
  ARTIFACT="$OUT_DIR/release.tgz"
  tar -czf "$ARTIFACT" -C "$STAGING" agent-service agent-ui lib vendor
else
  GIT_SHA="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)}"
  ARTIFACT="$OUT_DIR/infra-agent-agent-${GIT_SHA:0:12}.zip"
  (
    cd "$STAGING"
    zip -rq "$ARTIFACT" agent-service agent-ui lib vendor
  )
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "artifact_path=$ARTIFACT" >> "$GITHUB_OUTPUT"
  [[ -n "$RELEASE_VERSION" ]] && echo "release_version=$RELEASE_VERSION" >> "$GITHUB_OUTPUT"
fi

echo "Built $ARTIFACT"
