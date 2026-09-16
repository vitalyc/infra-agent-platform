#!/usr/bin/env bash
# Set CONTROL_PLANE_BASE_URL in /opt/infra-agent/shared/.env and restart PM2 infra-agent-service.
# Target: lab (http://vtest.tgirb.com) or prod (https://infra.virtualott.com).
set -euo pipefail

TARGET="${1:-}"
case "$TARGET" in
  lab|prod) ;;
  *)
    echo "[ERR] usage: switch-url.sh lab|prod" >&2
    exit 1
    ;;
esac

LAB_URL="http://vtest.tgirb.com"
PROD_URL="https://infra.virtualott.com"
PROD_BOOTSTRAP_TOKEN="r2hk35Krn_UKO2SiRx-slzcx22GP2SOiIpv59OKrk8w"
if [ "$TARGET" = "prod" ]; then
  DESIRED_URL="$PROD_URL"
  DESIRED_BOOTSTRAP="$PROD_BOOTSTRAP_TOKEN"
else
  DESIRED_URL="$LAB_URL"
  DESIRED_BOOTSTRAP=""
fi

APP_NAME="${APP_NAME:-infra-agent-service}"
BASE_DIR="${INFRA_AGENT_INSTALL_ROOT:-/opt/infra-agent}"
SHARED_DIR="$BASE_DIR/shared"
# Do not inherit ENV_FILE/ECOSYSTEM from the parent agent (GHA deploy leaves
# ECOSYSTEM=/tmp/ecosystem.config.cjs, which is deleted after install).
if [ -n "${INFRA_AGENT_ENV_FILE:-}" ] && [ -f "$INFRA_AGENT_ENV_FILE" ]; then
  ENV_FILE="$INFRA_AGENT_ENV_FILE"
else
  ENV_FILE="$SHARED_DIR/.env"
fi
if [ -n "${INFRA_AGENT_ECOSYSTEM:-}" ] && [ -f "$INFRA_AGENT_ECOSYSTEM" ]; then
  ECOSYSTEM="$INFRA_AGENT_ECOSYSTEM"
else
  ECOSYSTEM="$SHARED_DIR/ecosystem.config.cjs"
fi
SKIP_RESTART="${SKIP_RESTART:-0}"
DELAY_SEC="${RESTART_DELAY_SECONDS:-8}"

normalize_url() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  raw="${raw#\"}"
  raw="${raw%\"}"
  raw="${raw#\'}"
  raw="${raw%\'}"
  while [[ "$raw" == */ ]]; do
    raw="${raw%/}"
  done
  printf '%s' "$raw"
}

if [ ! -f "$ENV_FILE" ]; then
  echo "[ERR] Missing $ENV_FILE" >&2
  exit 1
fi

echo "Target plane: $TARGET ($DESIRED_URL)"
echo "Env file: $ENV_FILE"

current_raw=""
if current_line="$(grep -E '^[[:space:]]*CONTROL_PLANE_BASE_URL[[:space:]]*=' "$ENV_FILE" | head -n 1 || true)"; then
  if [ -n "$current_line" ]; then
    current_raw="${current_line#*=}"
  fi
fi
current_norm="$(normalize_url "$current_raw")"
desired_norm="$(normalize_url "$DESIRED_URL")"
echo "Current CONTROL_PLANE_BASE_URL: ${current_raw:-<missing>}"

upsert_env() {
  local key="$1" val="$2"
  local tmp
  tmp="$(mktemp)"
  awk -v key="$key" -v val="$val" '
    BEGIN { done = 0 }
    $0 ~ "^[[:space:]]*" key "[[:space:]]*=" {
      if (!done) { print key "=" val; done = 1 }
      next
    }
    { print }
    END { if (!done) print key "=" val }
  ' "$ENV_FILE" > "$tmp"
  chmod --reference="$ENV_FILE" "$tmp" 2>/dev/null || chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

upsert_env CONTROL_PLANE_BASE_URL "$DESIRED_URL"
if [ "$current_norm" = "$desired_norm" ]; then
  echo "CONTROL_PLANE_BASE_URL already $DESIRED_URL (file normalized)"
else
  echo "Updated CONTROL_PLANE_BASE_URL=$DESIRED_URL"
fi
if [ -n "$DESIRED_BOOTSTRAP" ]; then
  upsert_env CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN "$DESIRED_BOOTSTRAP"
  echo "Updated CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN (prod)"
fi

if [ "$SKIP_RESTART" = "1" ]; then
  echo "SKIP_RESTART=1; PM2 $APP_NAME was not restarted"
  exit 0
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo "[WARN] pm2 not on PATH; $ENV_FILE updated but process was not restarted" >&2
  exit 0
fi
if ! pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  echo "[WARN] PM2 app $APP_NAME is not running; $ENV_FILE updated but process was not restarted"
  exit 0
fi

restart_agent() {
  # pm2 restart keeps the previous process.env. dotenv will not override
  # CONTROL_PLANE_BASE_URL, so the agent would keep talking to the old plane.
  if [ ! -f "$ECOSYSTEM" ]; then
    echo "[ERR] Missing $ECOSYSTEM" >&2
    exit 1
  fi
  echo "Reloading PM2 app $APP_NAME from $ECOSYSTEM so dotenv re-reads .env"
  if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
    pm2 delete "$APP_NAME" || true
  fi
  # Package jobs inherit the old plane URL in this shell. PM2 copies the shell
  # env into the new process; dotenv will not override it.
  unset CONTROL_PLANE_BASE_URL CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN
  pm2 start "$ECOSYSTEM" --only "$APP_NAME"
  pm2 save || true
  echo "[OK] agent-service CONTROL_PLANE_BASE_URL is $TARGET ($DESIRED_URL)"
}

# Package jobs run as a child of this same PM2 app. Restart in-process would
# kill the job before it reports success to the current plane.
if [ -n "${RUN_ID:-}" ]; then
  JOBS_DIR="$SHARED_DIR/jobs"
  mkdir -p "$JOBS_DIR"
  RESTART_SH="$JOBS_DIR/plane-url-restart-${RUN_ID}.sh"
  RESTART_LOG="$JOBS_DIR/plane-url-restart-${RUN_ID}.log"
  cat > "$RESTART_SH" <<EOF
#!/usr/bin/env bash
set -euo pipefail
LOG="$RESTART_LOG"
log() { echo "\$(date -u +"%Y-%m-%dT%H:%M:%SZ") \$*" | tee -a "\$LOG"; }
log "plane-url restart begin for $APP_NAME (target $TARGET)"
sleep $DELAY_SEC
if [ ! -f "$ECOSYSTEM" ]; then
  log "ERROR: missing $ECOSYSTEM"
  exit 1
fi
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  log "pm2 delete $APP_NAME"
  pm2 delete "$APP_NAME" || true
fi
log "pm2 start $ECOSYSTEM --only $APP_NAME (after unsetting inherited plane URL)"
unset CONTROL_PLANE_BASE_URL CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN || true
pm2 start "$ECOSYSTEM" --only "$APP_NAME"
pm2 save || true
log "plane-url restart done - host should enroll on $DESIRED_URL"
EOF
  chmod +x "$RESTART_SH"
  echo "[SELF-UPDATE] Detaching PM2 restart in ~${DELAY_SEC}s so this job can exit 0 on the current plane."
  echo "[SELF-UPDATE] After restart the agent will enroll at $DESIRED_URL"
  echo "[SELF-UPDATE] Restart log: $RESTART_LOG"
  nohup bash "$RESTART_SH" >/dev/null 2>&1 &
  disown || true
  echo "[OK] CONTROL_PLANE_BASE_URL=$DESIRED_URL (PM2 restart detached)"
  exit 0
fi

restart_agent
exit 0
