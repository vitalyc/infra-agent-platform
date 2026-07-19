#!/usr/bin/env bash
# Schedule a host reboot after a short delay so the agent can report job success first.
set -euo pipefail

DELAY_SEC="${RESTART_HOST_DELAY_SECONDS:-60}"
case "$DELAY_SEC" in
  ''|*[!0-9]*) DELAY_SEC=60 ;;
esac
if [ "$DELAY_SEC" -lt 5 ] || [ "$DELAY_SEC" -gt 600 ]; then
  DELAY_SEC=60
fi

# shutdown -r +N uses minutes; convert seconds to at least 1 minute when >= 60.
DELAY_MIN=$(( (DELAY_SEC + 59) / 60 ))
if [ "$DELAY_MIN" -lt 1 ]; then
  DELAY_MIN=1
fi

echo "[restart-host] Scheduling Linux reboot in ~${DELAY_SEC}s (${DELAY_MIN} min via shutdown, or systemd-run fallback)"
echo "[restart-host] Job will exit 0 after schedule so control-plane can record succeeded before shutdown."

MSG="infra-agent: restart-host"

if command -v shutdown >/dev/null 2>&1; then
  if shutdown -r "+${DELAY_MIN}" "$MSG"; then
    echo "[restart-host] Reboot scheduled via shutdown -r +${DELAY_MIN}. Exiting successfully."
    exit 0
  fi
  echo "[restart-host] shutdown -r failed; trying systemd-run fallback..." >&2
fi

if command -v systemd-run >/dev/null 2>&1 && command -v systemctl >/dev/null 2>&1; then
  systemd-run --on-active="${DELAY_SEC}s" --timer-property=AccuracySec=1s /bin/systemctl reboot
  echo "[restart-host] Reboot scheduled via systemd-run --on-active=${DELAY_SEC}s. Exiting successfully."
  exit 0
fi

echo "[restart-host] ERROR: neither shutdown nor systemd-run/systemctl available" >&2
exit 1
