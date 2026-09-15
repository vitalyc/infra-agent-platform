#!/usr/bin/env bash
set -euo pipefail
curl -sS --max-time 600 http://127.0.0.1:42873/v1/debug/log-upload
echo
