#!/usr/bin/env bash
# Minimal production tarball: agent-service only (includes src/logs-s3.js; no repo lib/ or agent-ui).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAGING="${STAGING_DIR:-$ROOT/.deploy-staging}"
OUT_DIR="${OUT_DIR:-$ROOT/dist}"
OUT_FORMAT="${OUT_FORMAT:-tgz}"
RELEASE_VERSION="${RELEASE_VERSION:-}"

rm -rf "$STAGING"
mkdir -p "$OUT_DIR" "$STAGING/agent-service"

rsync -a \
  --exclude node_modules \
  --exclude .env \
  --exclude '**/.env' \
  "$ROOT/agent-service/" "$STAGING/agent-service/"

echo "Running npm ci in agent-service..."
(
  cd "$STAGING/agent-service"
  npm ci --omit=dev --no-audit --no-fund
)

if [[ "$OUT_FORMAT" == "tgz" ]]; then
  ARTIFACT="$OUT_DIR/release.tgz"
  tar -czf "$ARTIFACT" -C "$STAGING" agent-service
else
  GIT_SHA="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo local)}"
  ARTIFACT="$OUT_DIR/infra-agent-agent-${GIT_SHA:0:12}.zip"
  (cd "$STAGING" && zip -rq "$ARTIFACT" agent-service)
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  echo "artifact_path=$ARTIFACT" >> "$GITHUB_OUTPUT"
  [[ -n "$RELEASE_VERSION" ]] && echo "release_version=$RELEASE_VERSION" >> "$GITHUB_OUTPUT"
fi

echo "Built $ARTIFACT (agent-service only)"
