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

# Se o Drive estiver montado via rclone FUSE, garante flush completo antes de encerrar o runtime
DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
if grep -q "fuse.rclone" /proc/mounts 2>/dev/null; then
  echo "[stop] Sincronizando cache de escrita do rclone para o Google Drive..."
  sync
  sleep 2
  fusermount -u "$DRIVE_ROOT" 2>/dev/null || umount "$DRIVE_ROOT" 2>/dev/null || true
  for _ in $(seq 1 30); do
    pgrep -f "rclone mount" >/dev/null 2>&1 || break
    sleep 0.5
  done
fi
rm -f /run/codebit-rclone.conf

# Sinaliza para a célula monitora do Colab chamar runtime.unassign()
date -Iseconds >/tmp/codebit-stop-requested
echo "[stop] Backup concluído. Sinal de desligamento gravado em /tmp/codebit-stop-requested."

# Quando desligado pelo watchdog de ociosidade ou pelo botão interno do Codebit (sem chamador externo),
# encerra a alocação da GPU diretamente na API do Colab para parar a cobrança de Compute Units.
if [ "${CODEBIT_SKIP_UNASSIGN:-0}" != "1" ] && [ -f "$APP_DIR/cloud/colab/keepalive.py" ] && [ -f /run/codebit-colab-keepalive.json ]; then
  echo "[stop] Solicitando encerramento (unassign) da GPU no Google Colab..."
  python3 "$APP_DIR/cloud/colab/keepalive.py" unassign || true
fi
rm -f /run/codebit-colab-keepalive.json
