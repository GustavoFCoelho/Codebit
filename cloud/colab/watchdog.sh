#!/usr/bin/env bash
set -euo pipefail

# Watchdog: sincroniza o banco com o Google Drive a cada 5 min e desliga
# automaticamente a VM Colab se não houver tarefas ativas por IDLE_MINUTES.

IDLE_LIMIT="${1:-25}"
APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
PORT="${CODEBIT_SERVER_PORT:-4789}"
IDLE_MIN=0
SYNC_COUNTER=0

while true; do
  sleep 60
  SYNC_COUNTER=$((SYNC_COUNTER + 1))

  if [ "$SYNC_COUNTER" -ge 5 ]; then
    bash "$APP_DIR/cloud/colab/sync-drive.sh" || true
    SYNC_COUNTER=0
  fi

  if [ "${IDLE_LIMIT:-0}" -le 0 ]; then
    continue
  fi

  TOKEN="$(cat "$LOCAL_DATA/server.token" 2>/dev/null || true)"
  if [ -z "$TOKEN" ]; then
    continue
  fi

  ACTIVE="$(curl -fsS -X POST "http://127.0.0.1:${PORT}/api/call" \
    -H "Authorization: Bearer ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d '{"method":"server.info","args":{}}' 2>/dev/null \
    | jq -r '.result.activeTasks // 0' 2>/dev/null || echo 0)"

  if [ "${ACTIVE:-0}" -gt 0 ]; then
    IDLE_MIN=0
  else
    IDLE_MIN=$((IDLE_MIN + 1))
    if [ "$IDLE_MIN" -ge "$IDLE_LIMIT" ]; then
      echo "[watchdog] Ocioso há ${IDLE_MIN} min sem tarefas ativas. Acionando stop.sh..."
      bash "$APP_DIR/cloud/colab/stop.sh"
      exit 0
    fi
  fi
done
