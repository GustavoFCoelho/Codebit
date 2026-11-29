#!/usr/bin/env bash
set -euo pipefail

# Watchdog:
# 1. Envia keep-alive ao Tunnel Frontend do Colab a cada 60s para a VM não cair sem o celular/PC aberto;
# 2. Sincroniza o banco leve (codebit.sqlite) com o Google Drive a cada 5 min;
# 3. Monitora o disco efêmero (/tmp) e limpa scratches antigos se passar de 80%;
# 4. Aciona stop.sh (com unassign da GPU) após IDLE_MINUTES sem tarefas ativas.

IDLE_LIMIT="${1:-25}"
APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
SCRATCH_ROOT="${CODEBIT_SCRATCH_ROOT:-/tmp/codebit-scratch}"
PORT="${CODEBIT_SERVER_PORT:-4789}"
IDLE_MIN=0
SYNC_COUNTER=0

# Ping inicial imediato no Colab TFE para atualizar LastActiveTime logo após o boot
if [ -f "$APP_DIR/cloud/colab/keepalive.py" ]; then
  python3 "$APP_DIR/cloud/colab/keepalive.py" ping || true
fi

while true; do
  sleep 60
  SYNC_COUNTER=$((SYNC_COUNTER + 1))

  if [ -f "$APP_DIR/cloud/colab/keepalive.py" ]; then
    python3 "$APP_DIR/cloud/colab/keepalive.py" ping || true
  fi

  if [ "$SYNC_COUNTER" -ge 5 ]; then
    bash "$APP_DIR/cloud/colab/sync-drive.sh" || true
    SYNC_COUNTER=0
  fi

  # Proteção de disco: se o SSD efêmero passar de 80%, remove scratches ociosos (>30 min)
  if [ -d "$SCRATCH_ROOT" ]; then
    DISK_PCT="$(df -P "$SCRATCH_ROOT" | awk 'NR==2 {gsub("%",""); print $5}' || echo 0)"
    if [ "${DISK_PCT:-0}" -ge 80 ]; then
      echo "[watchdog] Disco efêmero em ${DISK_PCT}%. Limpando scratches com >30 min..."
      find "$SCRATCH_ROOT" -mindepth 1 -maxdepth 1 -type d -mmin +30 -exec rm -rf {} + 2>/dev/null || true
    fi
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
