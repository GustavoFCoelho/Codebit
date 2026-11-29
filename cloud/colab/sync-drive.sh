#!/usr/bin/env bash
set -euo pipefail

# Backup atômico seguro do banco SQLite leve + entregas finais prontas (SSD local -> Google Drive).
# Evita corrupção WAL e nunca copia arquivos temporários de /tmp/codebit-scratch.

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
DELIVERABLES_STAGE="${CODEBIT_DELIVERABLES_STAGE:-/tmp/codebit-deliverables}"

# Não grava backups em cima de uma pasta local vazia caso o Google Drive não esteja montado.
if ! mountpoint -q "$DRIVE_ROOT" 2>/dev/null && ! mountpoint -q /content/drive 2>/dev/null; then
  echo "[sync-drive] Aviso: Google Drive não está montado; pulando sync para evitar perda de dados."
  exit 0
fi

mkdir -p "$DRIVE_ROOT/data" "$DRIVE_ROOT/deliverables"

sqlite_count() {
  local db="$1"
  [ -f "$db" ] || { echo 0; return; }
  sqlite3 "$db" "SELECT COUNT(*) FROM records;" 2>/dev/null || echo 0
}

if [ -f "$LOCAL_DATA/codebit.sqlite" ]; then
  LOCAL_ROWS="$(sqlite_count "$LOCAL_DATA/codebit.sqlite")"
  DRIVE_ROWS="$(sqlite_count "$DRIVE_ROOT/data/codebit.sqlite")"
  if [ "$DRIVE_ROWS" -gt 3 ] && [ "$LOCAL_ROWS" -le 3 ]; then
    echo "[sync-drive] Proteção ativada: banco local vazio ($LOCAL_ROWS) NÃO sobrescreveu banco do Drive ($DRIVE_ROWS)."
  else
    TMP_BAK="/tmp/codebit-backup.sqlite"
    rm -f "$TMP_BAK"
    sqlite3 "$LOCAL_DATA/codebit.sqlite" ".backup '$TMP_BAK'"
    if [ -f "$DRIVE_ROOT/data/codebit.sqlite" ]; then
      cp -f "$DRIVE_ROOT/data/codebit.sqlite" "$DRIVE_ROOT/data/codebit.sqlite.prev" 2>/dev/null || true
    fi
    cp -f "$TMP_BAK" "$DRIVE_ROOT/data/codebit.sqlite.tmp"
    mv -f "$DRIVE_ROOT/data/codebit.sqlite.tmp" "$DRIVE_ROOT/data/codebit.sqlite"
    rm -f "$TMP_BAK"
  fi
fi

# Nunca sobrescreve master.key já existente no Drive (preserva segredos/OAuth cifrados).
for f in master.key server.token; do
  if [ -f "$LOCAL_DATA/$f" ] && [ ! -f "$DRIVE_ROOT/data/$f" ]; then
    cp -f "$LOCAL_DATA/$f" "$DRIVE_ROOT/data/$f"
    chmod 600 "$DRIVE_ROOT/data/$f" 2>/dev/null || true
  fi
done

for sub in skills studio; do
  if [ -d "$LOCAL_DATA/$sub" ] && [ -n "$(ls -A "$LOCAL_DATA/$sub" 2>/dev/null)" ]; then
    mkdir -p "$DRIVE_ROOT/data/$sub"
    cp -ru "$LOCAL_DATA/$sub/." "$DRIVE_ROOT/data/$sub/" 2>/dev/null || true
  fi
done

# Diário de ciclo de vida da VM (boot, batidas, desligamentos): no boot seguinte ele
# mostra se a VM anterior foi desligada pelo Codebit ou recolhida pelo Colab.
JOURNAL="${CODEBIT_VM_JOURNAL:-/tmp/codebit-vm-journal.log}"
if [ -f "$JOURNAL" ]; then
  if cp -f "$JOURNAL" "$DRIVE_ROOT/data/vm-journal.log.tmp" 2>/dev/null; then
    mv -f "$DRIVE_ROOT/data/vm-journal.log.tmp" "$DRIVE_ROOT/data/vm-journal.log" 2>/dev/null || true
  fi
fi

# Copia apenas entregas finais prontas para MyDrive/CodebitCloud/deliverables
if [ -d "$DELIVERABLES_STAGE" ] && [ -n "$(ls -A "$DELIVERABLES_STAGE" 2>/dev/null)" ]; then
  cp -ru "$DELIVERABLES_STAGE/." "$DRIVE_ROOT/deliverables/" 2>/dev/null || true
fi

echo "[sync-drive] Backup sincronizado em $(date -Iseconds)"
