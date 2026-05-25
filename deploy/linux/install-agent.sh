#!/usr/bin/env bash
# Install or update agent-service on Amazon Linux / RHEL-style hosts via systemd.
set -euo pipefail

S3_ARTIFACT_URI="${1:-}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/infra-agent}"
SERVICE_NAME="${SERVICE_NAME:-infra-agent.service}"
CONTROL_PLANE_BASE_URL="${CONTROL_PLANE_BASE_URL:-}"
AGENT_BOOTSTRAP_TOKEN="${AGENT_BOOTSTRAP_TOKEN:-}"
LOGS_S3_BUCKET="${LOGS_S3_BUCKET:-}"
LOGS_S3_REGION="${LOGS_S3_REGION:-us-east-1}"

if [[ -z "$S3_ARTIFACT_URI" ]]; then
  echo "Usage: $0 s3://bucket/key.zip" >&2
  exit 1
fi

if ! command -v aws >/dev/null 2>&1; then
  echo "aws CLI required" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18+ required" >&2
  exit 1
fi

STAMP="$(date -u +%Y%m%d%H%M%S)"
RELEASE_DIR="$INSTALL_ROOT/releases/$STAMP"
mkdir -p "$INSTALL_ROOT/releases" "$INSTALL_ROOT/logs"

TMP_ZIP="$(mktemp)"
aws s3 cp "$S3_ARTIFACT_URI" "$TMP_ZIP"
mkdir -p "$RELEASE_DIR"
unzip -q "$TMP_ZIP" -d "$RELEASE_DIR"
rm -f "$TMP_ZIP"

ln -sfn "$RELEASE_DIR" "$INSTALL_ROOT/current"

ENV_FILE="$INSTALL_ROOT/current/agent-service/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  cp "$INSTALL_ROOT/current/agent-service/.env.example" "$ENV_FILE"
fi

upsert_env() {
  local key="$1"
  local val="$2"
  [[ -z "$val" ]] && return 0
  if grep -q "^${key}=" "$ENV_FILE" 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
  else
    echo "${key}=${val}" >>"$ENV_FILE"
  fi
}

upsert_env CONTROL_PLANE_BASE_URL "$CONTROL_PLANE_BASE_URL"
upsert_env CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN "$AGENT_BOOTSTRAP_TOKEN"
upsert_env LOG_UPLOAD_S3_BUCKET "$LOGS_S3_BUCKET"
upsert_env LOG_UPLOAD_S3_REGION "$LOGS_S3_REGION"
upsert_env LOG_UPLOAD_MODE s3

UNIT_PATH="/etc/systemd/system/$SERVICE_NAME"
cat >"$UNIT_PATH" <<EOF
[Unit]
Description=Infra Agent Service
After=network.target

[Service]
Type=simple
User=ec2-user
WorkingDirectory=$INSTALL_ROOT/current/agent-service
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl restart "$SERVICE_NAME"
systemctl --no-pager status "$SERVICE_NAME" || true

echo "Deploy complete: $RELEASE_DIR"
echo "Health: http://127.0.0.1:42873/health"
