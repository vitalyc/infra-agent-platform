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
  --exclude '.npmrc.ci' \
  "$ROOT/s3-files/" "$STAGING/s3-files/"

# s3-files/.npmrc only points at GitHub Packages; it has no token.
# GITHUB_TOKEN cannot read @tgitech/* published from other repos (403 read_package).
# Prefer CI-generated .npmrc.ci, else the same Packages auth agent-service/control-plane already use.
NPMRC_AUTH=""
if [[ -f "$ROOT/s3-files/.npmrc.ci" ]] && grep -q '_authToken=' "$ROOT/s3-files/.npmrc.ci"; then
  NPMRC_AUTH="$ROOT/s3-files/.npmrc.ci"
elif [[ -f "$ROOT/agent-service/.npmrc" ]] && grep -q '_authToken=' "$ROOT/agent-service/.npmrc"; then
  NPMRC_AUTH="$ROOT/agent-service/.npmrc"
elif [[ -f "$ROOT/control-plane/.npmrc" ]] && grep -q '_authToken=' "$ROOT/control-plane/.npmrc"; then
  NPMRC_AUTH="$ROOT/control-plane/.npmrc"
fi
if [[ -z "$NPMRC_AUTH" ]]; then
  echo "ERROR: GitHub Packages auth missing for @tgitech/*." >&2
  echo "       Add //npm.pkg.github.com/:_authToken=... (see agent-service/.npmrc)." >&2
  exit 1
fi
cp "$NPMRC_AUTH" "$STAGING/s3-files/.npmrc"

echo "Installing s3-files dependencies..."
(
  cd "$STAGING/s3-files"
  npm ci --omit=dev --no-audit --no-fund
)
rm -f "$STAGING/s3-files/.npmrc" "$STAGING/s3-files/.npmrc.ci"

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
