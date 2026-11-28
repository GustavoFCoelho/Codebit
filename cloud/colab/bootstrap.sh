#!/usr/bin/env bash
set -euo pipefail
umask 022

# Codebit Cloud — Bootstrap para VM Google Colab G4 (RTX PRO 6000 Blackwell 96 GB)
# Sobe Node 22+, Claude Code CLI, Codex CLI, Antigravity CLI (agy), Tailscale
# e o codebit-server rodando sob usuário não-root (codebit) com persistência
# segura no Google Drive.

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
CODEBIT_REPO="${CODEBIT_REPO:-https://github.com/GustavoFCoelho/Codebit.git}"
CODEBIT_BRANCH="${CODEBIT_BRANCH:-main}"
APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
SCRATCH_ROOT="${CODEBIT_SCRATCH_ROOT:-/tmp/codebit-scratch}"
DELIVERABLES_STAGE="${CODEBIT_DELIVERABLES_STAGE:-/tmp/codebit-deliverables}"
WORKSPACE_DIR="${CODEBIT_WORKSPACE_DIR:-/content/workspace}"
SERVER_PORT="${CODEBIT_SERVER_PORT:-4789}"
TS_HOSTNAME="${CODEBIT_TS_HOSTNAME:-codebit-colab}"
IDLE_MINUTES="${CODEBIT_IDLE_MINUTES:-25}"
VAULT_FILE="$DRIVE_ROOT/vault/cli-auth.tar.gz.enc"
RUN_USER="codebit"
RUN_HOME="/home/$RUN_USER"

mkdir -p "$DRIVE_ROOT"/{data,vault,deliverables,cache} \
  "$LOCAL_DATA" "$SCRATCH_ROOT" "$DELIVERABLES_STAGE" "$WORKSPACE_DIR"

# Cria usuário não-root (Claude Code bloqueia --dangerously-skip-permissions como root)
if ! id -u "$RUN_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$RUN_USER"
fi
if [ -d /etc/sudoers.d ]; then
  echo "$RUN_USER ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/"$RUN_USER"
  chmod 440 /etc/sudoers.d/"$RUN_USER"
fi

echo "=== [1/7] Hardware detectado ==="
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader 2>/dev/null || echo "Sem GPU NVIDIA detectada (modo CPU)."
nproc && free -h | sed -n '1,2p'

echo "=== [2/7] Dependências base e Node.js 22+ ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git jq tmux ffmpeg sqlite3 openssl sudo ca-certificates >/dev/null

NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "${NODE_MAJOR:-0}" -ge 22 ]; then
    NEED_NODE=0
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "Node: $(node -v) | npm: $(npm -v)"

echo "=== [3/7] Instalando CLIs (Claude Code, Codex e Antigravity) ==="
export PATH="$RUN_HOME/.local/bin:/root/.local/bin:/usr/local/bin:$PATH"
npm install -g --no-audit --no-fund @anthropic-ai/claude-code @openai/codex >/dev/null

if ! command -v agy >/dev/null 2>&1; then
  if [ -x "$DRIVE_ROOT/cache/agy/bin/agy" ]; then
    ln -sf "$DRIVE_ROOT/cache/agy/bin/agy" /usr/local/bin/agy
  elif [ -n "${CODEBIT_AGY_INSTALL_CMD:-}" ]; then
    eval "$CODEBIT_AGY_INSTALL_CMD"
  else
    echo "Instalando Antigravity CLI (agy) oficial..."
    su -s /bin/bash "$RUN_USER" -c 'curl -fsSL https://antigravity.google/cli/install.sh | bash' || \
      echo "[Aviso] Falha ao instalar agy automaticamente."
  fi
fi
# Garante que agy instalado em /root/.local/bin ou /home/codebit/.local/bin fique acessível globalmente
if [ ! -e /usr/local/bin/agy ]; then
  if [ -x "$RUN_HOME/.local/bin/agy" ]; then
    ln -sf "$RUN_HOME/.local/bin/agy" /usr/local/bin/agy
  elif [ -x /root/.local/bin/agy ]; then
    cp -f /root/.local/bin/agy /usr/local/bin/agy
    chmod 755 /usr/local/bin/agy
  fi
fi

echo "CLIs detectados:"
for bin in claude codex agy; do
  if command -v "$bin" >/dev/null 2>&1; then
    echo "  - $bin: $(command -v "$bin") ($("$bin" --version 2>/dev/null | head -n 1 || echo ok))"
  else
    echo "  - $bin: NÃO instalado"
  fi
done

echo "=== [4/7] Restaurando credenciais dos CLIs para $RUN_HOME ==="
# Guarda a senha em RAM (/run, root-only chmod 600) para stop.sh atualizar tokens renovados
if [ -n "${CODEBIT_VAULT_PASSPHRASE:-}" ]; then
  (
    umask 077
    printf '%s' "$CODEBIT_VAULT_PASSPHRASE" >/run/codebit-vault.pass
    chmod 600 /run/codebit-vault.pass
  )
fi
if [ -f "$VAULT_FILE" ]; then
  if [ -n "${CODEBIT_VAULT_PASSPHRASE:-}" ]; then
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
      -in "$VAULT_FILE" \
      -pass env:CODEBIT_VAULT_PASSPHRASE \
      | tar -xzf - -C "$RUN_HOME"
    echo "Credenciais de login restauradas do Google Drive em $RUN_HOME."
  else
    echo "[Aviso] Cofre encontrado em $VAULT_FILE, mas CODEBIT_VAULT_PASSPHRASE não foi definida."
  fi
else
  echo "Nenhum cofre salvo ainda. Após autenticar os CLIs, rode a Célula 2 (save-auth.sh)."
fi

# Migra logins já feitos na sessão atual em /root para /home/codebit sem precisar relogar
for rel in .claude .claude.json .codex .gemini .config/agy .config/antigravity; do
  if [ -e "/root/$rel" ] && [ ! -e "$RUN_HOME/$rel" ]; then
    mkdir -p "$(dirname "$RUN_HOME/$rel")"
    cp -a "/root/$rel" "$RUN_HOME/$rel"
    echo "Migrado /root/$rel -> $RUN_HOME/$rel"
  fi
done
chown -R "$RUN_USER:$RUN_USER" "$RUN_HOME"

echo "=== [5/7] Clonando/atualizando Codebit e compilando servidor ==="
if [ -n "${GITHUB_TOKEN:-}" ]; then
  ASKPASS="/tmp/codebit-git-askpass.sh"
  cat >"$ASKPASS" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  *Username*) echo "x-access-token" ;;
  *) echo "$GITHUB_TOKEN" ;;
esac
EOF
  chmod 700 "$ASKPASS"
  export GIT_ASKPASS="$ASKPASS"
  export GIT_TERMINAL_PROMPT=0
fi

if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" fetch --all --prune -q
  git -C "$APP_DIR" checkout -q "$CODEBIT_BRANCH"
  git -C "$APP_DIR" pull --ff-only -q origin "$CODEBIT_BRANCH"
else
  git clone --depth 1 --branch "$CODEBIT_BRANCH" "$CODEBIT_REPO" "$APP_DIR"
fi

cd "$APP_DIR"
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
LOCK_HASH="$(sha256sum package-lock.json 2>/dev/null | awk '{print $1}' || echo none)"
INSTALLED_HASH="$(cat node_modules/.codebit-lock.sha256 2>/dev/null || echo '')"
if [ ! -d node_modules ] || [ "$LOCK_HASH" != "$INSTALLED_HASH" ]; then
  echo "Instalando dependências Node (sem baixar binário do Electron)..."
  npm ci --no-audit --no-fund --loglevel=warn
  printf '%s' "$LOCK_HASH" >node_modules/.codebit-lock.sha256
fi
echo "Compilando codebit-server e interface web..."
npm run build --loglevel=warn
# Garante leitura/execução pelo usuário não-root codebit mesmo se uma execução anterior usou umask restritiva
chmod a+rx "$APP_DIR"
chmod -R a+rX "$APP_DIR/dist" "$APP_DIR/node_modules" "$APP_DIR/cloud" 2>/dev/null || true

# Workspace local efêmero (SSD NVMe) + staging de entregas (sincronizado ao Drive pelo sync-drive.sh)
ln -sfn "$DELIVERABLES_STAGE" "$WORKSPACE_DIR/deliverables"
ln -sfn "$DELIVERABLES_STAGE" /content/deliverables

# Restaurar estado leve do Codebit (Drive -> SSD local, apenas se ainda não existir localmente)
if [ ! -f "$LOCAL_DATA/codebit.sqlite" ] && [ -f "$DRIVE_ROOT/data/codebit.sqlite" ]; then
  cp -f "$DRIVE_ROOT/data/codebit.sqlite" "$LOCAL_DATA/codebit.sqlite"
fi
for f in master.key server.token; do
  if [ -f "$DRIVE_ROOT/data/$f" ]; then
    cp -f "$DRIVE_ROOT/data/$f" "$LOCAL_DATA/$f"
    chmod 600 "$LOCAL_DATA/$f"
  fi
done
if [ -d "$DRIVE_ROOT/data/skills" ]; then
  mkdir -p "$LOCAL_DATA/skills"
  cp -ru "$DRIVE_ROOT/data/skills/." "$LOCAL_DATA/skills/" 2>/dev/null || true
fi

chown -R "$RUN_USER:$RUN_USER" "$LOCAL_DATA" "$SCRATCH_ROOT" "$DELIVERABLES_STAGE" "$WORKSPACE_DIR"

# Wrapper para permitir que o usuário codebit acione o stop.sh (que escreve no Drive como root)
cat >/usr/local/bin/codebit-stop <<EOF
#!/usr/bin/env bash
exec sudo -n bash "$APP_DIR/cloud/colab/stop.sh"
EOF
chmod 755 /usr/local/bin/codebit-stop

echo "=== [6/7] Toolchain 2A (Blender 5.2, Blockbench, JDK 25/21/17, Elden Ring, TRELLIS.2) ==="
if [ "${CODEBIT_SKIP_TOOLCHAIN:-0}" != "1" ]; then
  bash "$APP_DIR/cloud/colab/setup-toolchain.sh"
fi
ln -sf "$APP_DIR/cloud/colab/run-trellis2.sh" /usr/local/bin/run-trellis2.sh
chmod +x "$APP_DIR/cloud/colab/run-trellis2.sh"

# Registra Higgsfield MCP oficial (OAuth Streamable-HTTP) no Claude Code (best-effort)
if command -v claude >/dev/null 2>&1; then
  sudo -u "$RUN_USER" -H env HOME="$RUN_HOME" PATH="$RUN_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" \
    claude mcp add --transport http higgsfield https://mcp.higgsfield.ai/mcp >/dev/null 2>&1 || true
fi

echo "=== [7/8] Configurando Tailscale (VPN privada) ==="
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh >/dev/null
fi

if ! pgrep -x tailscaled >/dev/null 2>&1; then
  mkdir -p /var/run/tailscale /var/lib/tailscale
  nohup tailscaled \
    --tun=userspace-networking \
    --state="$DRIVE_ROOT/vault/tailscaled.state" \
    --socket=/var/run/tailscale/tailscaled.sock \
    >/tmp/tailscaled.log 2>&1 &
  sleep 2
fi

if [ -n "${TS_AUTHKEY:-}" ]; then
  tailscale --socket=/var/run/tailscale/tailscaled.sock up \
    --authkey="$TS_AUTHKEY" \
    --hostname="$TS_HOSTNAME" \
    --accept-dns=false
else
  echo "TS_AUTHKEY não informada; verificando sessão Tailscale..."
  tailscale --socket=/var/run/tailscale/tailscaled.sock up \
    --hostname="$TS_HOSTNAME" \
    --accept-dns=false || true
fi

TS_IP="$(tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1 || echo "")"
echo "Tailscale IPv4: ${TS_IP:-aguardando login}"

echo "=== [8/8] Iniciando codebit-server (usuário $RUN_USER) + sync + watchdog ==="
rm -f /tmp/codebit-stop-requested
if [ -f /tmp/codebit-server.pid ]; then
  kill "$(cat /tmp/codebit-server.pid)" 2>/dev/null || true
fi
pkill -f "dist/server/index.cjs" 2>/dev/null || true
for _ in $(seq 1 20); do
  pgrep -f "dist/server/index.cjs" >/dev/null 2>&1 || break
  sleep 0.25
done

# Ajusta dono DEPOIS de parar o servidor antigo (evita arquivos -wal/-shm presos em root)
chown -R "$RUN_USER:$RUN_USER" "$LOCAL_DATA" "$SCRATCH_ROOT" "$DELIVERABLES_STAGE" "$WORKSPACE_DIR"
touch /tmp/codebit-server.log
chown "$RUN_USER:$RUN_USER" /tmp/codebit-server.log

NODE_BIN="$(command -v node)"
NPM_GLOBAL_BIN="$(npm prefix -g 2>/dev/null)/bin"
JAVA_HOME_25="/opt/jdks/jdk-25"
JAVA_HOME_21="/opt/jdks/jdk-21"
JAVA_HOME_17="/opt/jdks/jdk-17"
DEFAULT_JAVA_HOME="$JAVA_HOME_25"
[ ! -x "$DEFAULT_JAVA_HOME/bin/java" ] && DEFAULT_JAVA_HOME="$JAVA_HOME_21"
FULL_PATH="$RUN_HOME/.local/bin:$NPM_GLOBAL_BIN:/tools/node/bin:$DEFAULT_JAVA_HOME/bin:/opt/dotnet:/opt/blender:/opt/er-venv/bin:/usr/local/bin:/usr/bin:/bin"
GRADLE_JDKS="/opt/jdks/jdk-25,/opt/jdks/jdk-21,/opt/jdks/jdk-17"
ASSETS_DIR="/content/assets"
BODYREF_PATH="$ASSETS_DIR/Bodyref/corpo_padrao_feminino_v003.blend"

if ! grep -q "CODEBIT_PATH_INIT_V2" "$RUN_HOME/.bashrc" 2>/dev/null; then
  cat >>"$RUN_HOME/.bashrc" <<EOF

# CODEBIT_PATH_INIT_V2
export PATH="$FULL_PATH:\$PATH"
export JAVA_HOME="$DEFAULT_JAVA_HOME"
export JAVA_HOME_25="$JAVA_HOME_25"
export JAVA_HOME_21="$JAVA_HOME_21"
export JAVA_HOME_17="$JAVA_HOME_17"
export ORG_GRADLE_JAVA_INSTALLATIONS_PATHS="$GRADLE_JDKS"
export DOTNET_ROOT="/opt/dotnet"
export CODEBIT_ASSETS_DIR="$ASSETS_DIR"
export CODEBIT_BODYREF="$BODYREF_PATH"
export CODEBIT_ER_VENV="/opt/er-venv"
export PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright"
export HF_HOME="/tmp/hf-cache"
EOF
  chown "$RUN_USER:$RUN_USER" "$RUN_HOME/.bashrc"
fi

nohup sudo -u "$RUN_USER" -H env \
  HOME="$RUN_HOME" \
  USER="$RUN_USER" \
  PATH="$FULL_PATH" \
  JAVA_HOME="$DEFAULT_JAVA_HOME" \
  JAVA_HOME_25="$JAVA_HOME_25" \
  JAVA_HOME_21="$JAVA_HOME_21" \
  JAVA_HOME_17="$JAVA_HOME_17" \
  ORG_GRADLE_JAVA_INSTALLATIONS_PATHS="$GRADLE_JDKS" \
  DOTNET_ROOT="/opt/dotnet" \
  CODEBIT_DATA_DIR="$LOCAL_DATA" \
  CODEBIT_WORKSPACE_DIR="$WORKSPACE_DIR" \
  CODEBIT_EPHEMERAL_VM="1" \
  CODEBIT_SCRATCH_ROOT="$SCRATCH_ROOT" \
  CODEBIT_DELIVERABLES_DIR="$DELIVERABLES_STAGE" \
  CODEBIT_ASSETS_DIR="$ASSETS_DIR" \
  CODEBIT_BODYREF="$BODYREF_PATH" \
  CODEBIT_ER_VENV="/opt/er-venv" \
  PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright" \
  HF_HOME="/tmp/hf-cache" \
  CODEBIT_SERVER_HOST="127.0.0.1" \
  CODEBIT_SERVER_PORT="$SERVER_PORT" \
  CODEBIT_STOP_SCRIPT="/usr/local/bin/codebit-stop" \
  "$NODE_BIN" "$APP_DIR/dist/server/index.cjs" \
  >/tmp/codebit-server.log 2>&1 &
echo $! >/tmp/codebit-server.pid

SERVER_OK=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${SERVER_PORT}/api/health" >/dev/null 2>&1; then
    SERVER_OK=1
    break
  fi
  sleep 0.5
done

if [ "$SERVER_OK" -ne 1 ]; then
  echo "ERRO: codebit-server não respondeu na porta ${SERVER_PORT}. Log:" >&2
  cat /tmp/codebit-server.log >&2 || true
  exit 1
fi

# Registra Higgsfield MCP oficial no banco SQLite do Codebit (idempotente)
sudo -u "$RUN_USER" -H "$NODE_BIN" "$APP_DIR/cloud/colab/register-mcp.mjs" "$LOCAL_DATA" || true

# Persiste master.key e server.token recém-criados no Drive
bash "$APP_DIR/cloud/colab/sync-drive.sh"

# Sync periódico a cada 5 minutos + watchdog de ociosidade (roda como root para acessar Drive)
if [ -f /tmp/codebit-watchdog.pid ]; then
  kill "$(cat /tmp/codebit-watchdog.pid)" 2>/dev/null || true
fi
nohup bash "$APP_DIR/cloud/colab/watchdog.sh" "$IDLE_MINUTES" >/tmp/codebit-watchdog.log 2>&1 &
echo $! >/tmp/codebit-watchdog.pid

TOKEN="$(cat "$LOCAL_DATA/server.token")"
echo ""
echo "================================================================"
echo " Codebit Server ativo na VM Colab (usuário não-root: $RUN_USER)!"
echo " URL Tailscale (IP):   http://${TS_IP:-<IP_TAILSCALE>}:${SERVER_PORT}"
echo " URL Tailscale (DNS):  http://${TS_HOSTNAME}:${SERVER_PORT}"
echo " Token de acesso:      ${TOKEN}"
echo " Logs:                 /tmp/codebit-server.log"
echo "================================================================"
