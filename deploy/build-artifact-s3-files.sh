#!/usr/bin/env bash
# Production tarball: s3-files (operator S3 browser).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGING="${STAGING_DIR:-$ROOT/.deploy-staging-s3-files}"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
OUT_FORMAT="${OUT_FORMAT:-tgz}"
RELEASE_VERSION="${RELEASE_VERSION:-}"

rm -rf "$STAGING"
mkdir -p "$OUT_DIR" "$STAGING/s3-files"

rsync -a \
  --exclude node_modules \
  --exclude .env \
  --exclude '**/.env' \
  "$ROOT/s3-files/" "$STAGING/s3-files/"

echo "Installing s3-files dependencies..."
(
  cd "$STAGING/s3-files"
  npm ci --omit=dev --no-audit --no-fund
)

if [[ "$OUT_FORMAT" == "tgz" ]]; then
  ARTIFACT="$OUT_DIR/release-s3-files.tgz"
  tar -czf "$ARTIFACT" -C "$STAGING" s3-files
else
  GIT_SHA="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)}"
  ARTIFACT="$OUT_DIR/infra-s3-files-${GIT_SHA:0:12}.zip"
  (cd "$STAGING" && zip -rq "$ARTIFACT" s3-files)
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "artifact_path=$ARTIFACT" >> "$GITHUB_OUTPUT"
  [[ -n "$RELEASE_VERSION" ]] && echo "release_version=$RELEASE_VERSION" >> "$GITHUB_OUTPUT"
fi

echo "Built $ARTIFACT (s3-files)"
