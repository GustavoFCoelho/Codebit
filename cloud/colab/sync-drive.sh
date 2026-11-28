#!/usr/bin/env bash
set -euo pipefail

# Backup atômico seguro do banco SQLite leve + entregas finais prontas (SSD local -> Google Drive).
# Evita corrupção WAL e nunca copia arquivos temporários de /tmp/codebit-scratch.

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
DELIVERABLES_STAGE="${CODEBIT_DELIVERABLES_STAGE:-/tmp/codebit-deliverables}"

mkdir -p "$DRIVE_ROOT/data" "$DRIVE_ROOT/deliverables"

if [ -f "$LOCAL_DATA/codebit.sqlite" ]; then
  TMP_BAK="/tmp/codebit-backup.sqlite"
  rm -f "$TMP_BAK"
  sqlite3 "$LOCAL_DATA/codebit.sqlite" ".backup '$TMP_BAK'"
  cp -f "$TMP_BAK" "$DRIVE_ROOT/data/codebit.sqlite.tmp"
  mv -f "$DRIVE_ROOT/data/codebit.sqlite.tmp" "$DRIVE_ROOT/data/codebit.sqlite"
  rm -f "$TMP_BAK"
fi

for f in master.key server.token; do
  if [ -f "$LOCAL_DATA/$f" ]; then
    cp -f "$LOCAL_DATA/$f" "$DRIVE_ROOT/data/$f"
    chmod 600 "$DRIVE_ROOT/data/$f" 2>/dev/null || true
  fi
done

if [ -d "$LOCAL_DATA/skills" ]; then
  mkdir -p "$DRIVE_ROOT/data/skills"
  cp -ru "$LOCAL_DATA/skills/." "$DRIVE_ROOT/data/skills/" 2>/dev/null || true
fi

# Copia apenas entregas finais prontas para MyDrive/CodebitCloud/deliverables
if [ -d "$DELIVERABLES_STAGE" ] && [ -n "$(ls -A "$DELIVERABLES_STAGE" 2>/dev/null)" ]; then
  cp -ru "$DELIVERABLES_STAGE/." "$DRIVE_ROOT/deliverables/" 2>/dev/null || true
fi

echo "[sync-drive] Backup sincronizado em $(date -Iseconds)"
