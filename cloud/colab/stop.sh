#!/usr/bin/env bash
set -uo pipefail

# Desligamento ordenado da VM: encerra o codebit-server, faz o backup final no Google
# Drive e só então libera a VM no Colab (fim do consumo de Compute Units).
#
# Uso: stop.sh [motivo]   motivo = idle | usuario | cliente (padrão)
#   CODEBIT_SKIP_UNASSIGN=1  quem chamou (Desktop/APK) fará o unassign pela API do Colab.
#
# Nenhuma etapa aborta o script: o backup e a liberação da VM precisam sempre ser tentados.

APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
STATE_DIR="${CODEBIT_STATE_DIR:-/tmp}"
SCRIPTS_DIR="${CODEBIT_SCRIPTS_DIR:-$APP_DIR/cloud/colab}"
VM_ENV="${CODEBIT_VM_ENV:-$STATE_DIR/codebit-vm.env}"
JOURNAL="${CODEBIT_VM_JOURNAL:-$STATE_DIR/codebit-vm-journal.log}"
STOP_FLAG="${CODEBIT_STOP_FLAG:-$STATE_DIR/codebit-stopping}"
LOCK_DIR="$STATE_DIR/codebit-stop.lock"
REASON="${1:-${CODEBIT_STOP_REASON:-cliente}}"

# `sudo` zera o ambiente; o bootstrap grava aqui o endereço do serviço de runtime do Colab.
if [ -z "${TBE_RUNTIME_ADDR:-}" ] && [ -f "$VM_ENV" ]; then
  TBE_RUNTIME_ADDR="$(sed -n 's/^TBE_RUNTIME_ADDR=//p' "$VM_ENV" | head -n 1)"
fi
TBE_RUNTIME_ADDR="${TBE_RUNTIME_ADDR:-172.28.0.1:8011}"

journal() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$JOURNAL" 2>/dev/null || true
}

kill_pidfile() {
  local file="$1" pid
  [ -f "$file" ] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$file"
}

# Mesmo endpoint local usado por google.colab.runtime.unassign(): não precisa de OAuth.
tbe_unassign() {
  local code
  code="$(curl -s -o /dev/null -m 20 -w '%{http_code}' -X POST "http://${TBE_RUNTIME_ADDR}/unassign" 2>/dev/null || true)"
  [ "$code" = "200" ]
}

# Um segundo stop.sh simultâneo (ex.: botão do Codebit + Desktop) só espera o primeiro terminar.
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  OWNER="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [ -n "$OWNER" ] && kill -0 "$OWNER" 2>/dev/null; then
    echo "[stop] Outro desligamento já está em andamento (pid $OWNER); aguardando o backup terminar..."
    # Cobre o pior caso do primeiro: salvamento em Git + backup + espera dos envios ao Drive.
    for _ in $(seq 1 4400); do
      kill -0 "$OWNER" 2>/dev/null || break
      sleep 0.5
    done
    exit 0
  fi
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR" 2>/dev/null || true
fi
echo "$$" >"$LOCK_DIR/pid" 2>/dev/null || true

date -Iseconds >"$STOP_FLAG" 2>/dev/null || true
journal "stop-begin reason=$REASON skip_unassign=${CODEBIT_SKIP_UNASSIGN:-0}"

echo "[stop] Motivo: $REASON. Encerrando watchdog e toolchain em segundo plano..."
kill_pidfile "$STATE_DIR/codebit-watchdog.pid"
kill_pidfile "$STATE_DIR/codebit-toolchain.pid"

# Com o servidor ainda de pé: alterações sem commit e commits sem push morreriam com o disco.
# Um agente faz o commit + push; o que sobrar vai para uma branch codebit-autosave/<branch>.
# O limite externo só existe para um servidor travado não segurar o desligamento.
echo "[stop] Conferindo trabalho em Git que ainda não foi enviado..."
timeout 660 python3 "$SCRIPTS_DIR/prepare_shutdown.py" || true

echo "[stop] Encerrando o codebit-server..."

if [ -f "$STATE_DIR/codebit-server.pid" ]; then
  PID="$(cat "$STATE_DIR/codebit-server.pid" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$PID" 2>/dev/null || break
      sleep 0.5
    done
    kill -KILL "$PID" 2>/dev/null || true
  fi
  rm -f "$STATE_DIR/codebit-server.pid"
fi
pkill -f "dist/server/index.cjs" 2>/dev/null || true

echo "[stop] Limpando arquivos temporários efêmeros (scratch e caches de modelos)..."
SCRATCH_ROOT="${CODEBIT_SCRATCH_ROOT:-/tmp/codebit-scratch}"
if [ -d "$SCRATCH_ROOT" ]; then
  rm -rf "${SCRATCH_ROOT:?}"/* 2>/dev/null || true
fi
rm -rf /tmp/hf-cache /tmp/torch-cache 2>/dev/null || true

echo "[stop] Atualizando cofre criptografado de sessões dos CLIs (tokens renovados)..."
timeout 120 bash "$SCRIPTS_DIR/save-auth.sh" || true
rm -f /run/codebit-vault.pass

echo "[stop] Executando backup final (somente metadados leves) para o Google Drive..."
if timeout 300 bash "$SCRIPTS_DIR/sync-drive.sh"; then
  journal "stop-backup ok"
else
  journal "stop-backup falhou"
  echo "[stop] Aviso: o backup final não terminou corretamente."
fi

# Drive montado via rclone: copiar para a pasta do Drive só grava no cache local, e o envio
# acontece depois. Desmontar não espera esse envio, então o que ainda não subiu (entregas
# grandes, o próprio backup acima) morreria com a VM. drive_flush.py espera a fila zerar e
# registra o resultado no diário.
DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
if grep -q "fuse.rclone" /proc/mounts 2>/dev/null; then
  echo "[stop] Esperando o rclone terminar de enviar os arquivos ao Google Drive..."
  sync
  if ! python3 "$SCRIPTS_DIR/drive_flush.py"; then
    echo "[stop] Aviso: nem todos os arquivos terminaram de subir para o Google Drive."
  fi
  fusermount -u "$DRIVE_ROOT" 2>/dev/null || umount "$DRIVE_ROOT" 2>/dev/null || true
  for _ in $(seq 1 30); do
    pgrep -f "rclone mount" >/dev/null 2>&1 || break
    sleep 0.5
  done
fi
rm -f /run/codebit-rclone.conf
# Token do túnel desta VM e a credencial OAuth que o keeper usava para renová-lo.
rm -f /tmp/codebit-colab-proxy.json /run/codebit-colab-keepalive.json
# Token do GitHub que os agentes usavam para o push (o salvamento em Git já aconteceu).
rm -f /home/codebit/.config/codebit/github-token

# Compatibilidade com o notebook manual (a Célula 1 monitora este arquivo).
date -Iseconds >"$STATE_DIR/codebit-stop-requested" 2>/dev/null || true
echo "[stop] Backup concluído."

UNASSIGNED=0
if [ "${CODEBIT_SKIP_UNASSIGN:-0}" != "1" ]; then
  echo "[stop] Liberando a VM no Google Colab (fim do consumo de Compute Units)..."
  for attempt in 1 2 3; do
    if tbe_unassign; then
      UNASSIGNED=1
      break
    fi
    sleep 3
  done
  if [ "$UNASSIGNED" -eq 1 ]; then
    journal "stop-unassign ok"
    echo "[stop] VM liberada no Google Colab."
  else
    journal "stop-unassign falhou"
    echo "[stop] Aviso: o Colab não confirmou a liberação; a VM será recolhida por ociosidade."
  fi
fi

# Sem o keeper a VM fica ociosa para o Colab, que a recolhe sozinho em poucos minutos:
# mesmo se a liberação acima falhar (ou quem chamou não concluir o unassign), ela não fica
# presa consumindo Compute Units.
kill_pidfile "$STATE_DIR/codebit-keeper.pid"
pkill -f "cloud/colab/keeper.py" 2>/dev/null || true
journal "stop-end reason=$REASON unassigned=$UNASSIGNED"
rm -rf "$LOCK_DIR"
exit 0
