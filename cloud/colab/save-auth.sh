#!/usr/bin/env bash
set -euo pipefail

# Empacota e criptografa as sessões autenticadas de Claude Code, Codex e Antigravity
# para o Google Drive, evitando relogar a cada sessão do Colab.

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
VAULT_FILE="$DRIVE_ROOT/vault/cli-auth.tar.gz.enc"

if [ -z "${CODEBIT_VAULT_PASSPHRASE:-}" ]; then
  echo "Defina CODEBIT_VAULT_PASSPHRASE antes de executar save-auth.sh." >&2
  exit 1
fi

mkdir -p "$DRIVE_ROOT/vault"

CANDIDATES=(
  ".claude"
  ".claude.json"
  ".codex"
  ".gemini"
  ".config/agy"
  ".config/antigravity"
)

EXISTING=()
for rel in "${CANDIDATES[@]}"; do
  if [ -e "$HOME/$rel" ]; then
    EXISTING+=("$rel")
  fi
done

if [ "${#EXISTING[@]}" -eq 0 ]; then
  echo "Nenhuma pasta de autenticação encontrada em $HOME. Faça login nos CLIs primeiro." >&2
  exit 1
fi

echo "Salvando credenciais criptografadas de: ${EXISTING[*]}"
tar -czf - -C "$HOME" "${EXISTING[@]}" \
  | openssl enc -aes-256-cbc -salt -pbkdf2 -iter 200000 \
      -pass env:CODEBIT_VAULT_PASSPHRASE \
      -out "$VAULT_FILE.tmp"
mv -f "$VAULT_FILE.tmp" "$VAULT_FILE"
chmod 600 "$VAULT_FILE"
echo "Cofre salvo com sucesso em: $VAULT_FILE"
