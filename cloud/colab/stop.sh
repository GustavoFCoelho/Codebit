#!/usr/bin/env bash
set -euo pipefail

# Encerra o codebit-server graciosamente, faz backup final no Google Drive
# e sinaliza ao notebook do Colab para desligar a instância (parar consumo de CUs).

APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"

echo "[stop] Encerrando watchdog, toolchain em segundo plano e codebit-server..."
if [ -f /tmp/codebit-watchdog.pid ]; then
  kill "$(cat /tmp/codebit-watchdog.pid)" 2>/dev/null || true
  rm -f /tmp/codebit-watchdog.pid
fi
if [ -f /tmp/codebit-toolchain.pid ]; then
  kill "$(cat /tmp/codebit-toolchain.pid)" 2>/dev/null || true
  rm -f /tmp/codebit-toolchain.pid
fi

if [ -f /tmp/codebit-server.pid ]; then
  PID="$(cat /tmp/codebit-server.pid)"
  if kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$PID" 2>/dev/null || break
      sleep 0.5
    done
    kill -KILL "$PID" 2>/dev/null || true
  fi
  rm -f /tmp/codebit-server.pid
fi

echo "[stop] Limpando arquivos temporários efêmeros (scratch e caches de modelos)..."
SCRATCH_ROOT="${CODEBIT_SCRATCH_ROOT:-/tmp/codebit-scratch}"
if [ -d "$SCRATCH_ROOT" ]; then
  rm -rf "${SCRATCH_ROOT:?}"/* 2>/dev/null || true
fi
rm -rf /tmp/hf-cache /tmp/torch-cache 2>/dev/null || true

echo "[stop] Atualizando cofre criptografado de sessões dos CLIs (tokens renovados)..."
bash "$APP_DIR/cloud/colab/save-auth.sh" || true
rm -f /run/codebit-vault.pass

echo "[stop] Executando backup final (somente metadados leves) para o Google Drive..."
bash "$APP_DIR/cloud/colab/sync-drive.sh"

# Sinaliza para a célula monitora do Colab chamar runtime.unassign()
date -Iseconds >/tmp/codebit-stop-requested
echo "[stop] Backup concluído. Sinal de desligamento gravado em /tmp/codebit-stop-requested."
