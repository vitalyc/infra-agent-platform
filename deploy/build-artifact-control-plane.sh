#!/usr/bin/env bash
# Production tarball: control-plane + shared lib/ (and optional commands/).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGING="${STAGING_DIR:-$ROOT/.deploy-staging-control-plane}"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
OUT_FORMAT="${OUT_FORMAT:-tgz}"
RELEASE_VERSION="${RELEASE_VERSION:-}"

rm -rf "$STAGING"
mkdir -p "$OUT_DIR" "$STAGING/control-plane" "$STAGING/lib" "$STAGING/commands"

rsync -a \
  --exclude node_modules \
  --exclude .env \
  --exclude '**/.env' \
  --exclude portal/node_modules \
  --exclude 'products/*/node_modules' \
  "$ROOT/control-plane/" "$STAGING/control-plane/"

rsync -a "$ROOT/lib/" "$STAGING/lib/"

if [ -d "$ROOT/commands" ] && [ "$(ls -A "$ROOT/commands" 2>/dev/null)" ]; then
  rsync -a "$ROOT/commands/" "$STAGING/commands/"
else
  touch "$STAGING/commands/.gitkeep"
fi

echo "Installing control-plane dependencies..."
(
  cd "$STAGING/control-plane"
  npm ci --no-audit --no-fund
)

echo "Building portal bundle..."
(
  cd "$STAGING/control-plane/portal"
  npm ci --no-audit --no-fund
  npm run build
)

echo "Building product bundles..."
(
  cd "$STAGING/control-plane/products/hbs-hosts"
  npm ci --no-audit --no-fund
  npm run build
)

mkdir -p "$STAGING/control-plane/public/products/s3-files"
cp "$ROOT/s3-files/public/js/s3-files-page.js" "$STAGING/control-plane/public/products/s3-files/index.js"

echo "Pruning dev dependencies from control-plane runtime tree..."
(
  cd "$STAGING/control-plane"
  rm -rf portal/node_modules products/hbs-hosts/node_modules
  npm ci --omit=dev --no-audit --no-fund
)

if [[ "$OUT_FORMAT" == "tgz" ]]; then
  ARTIFACT="$OUT_DIR/release-control-plane.tgz"
  tar -czf "$ARTIFACT" -C "$STAGING" control-plane lib commands
else
  GIT_SHA="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)}"
  ARTIFACT="$OUT_DIR/infra-control-plane-${GIT_SHA:0:12}.zip"
  (cd "$STAGING" && zip -rq "$ARTIFACT" control-plane lib commands)
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "artifact_path=$ARTIFACT" >> "$GITHUB_OUTPUT"
  [[ -n "$RELEASE_VERSION" ]] && echo "release_version=$RELEASE_VERSION" >> "$GITHUB_OUTPUT"
fi

echo "Built $ARTIFACT (control-plane + lib + commands)"
