#!/usr/bin/env bash
set -euo pipefail
umask 022

# Codebit Cloud — Bootstrap rápido para VM Google Colab G4 (RTX PRO 6000 Blackwell 96 GB)
# Sobe Node 22+, Claude Code CLI, Codex CLI, Antigravity CLI (agy), Tailscale
# e o codebit-server (usuário não-root `codebit`) com cache persistente no Google Drive.
# A toolchain pesada (Chromium, Blender, Blockbench, JDKs, .NET, Wine, er-venv)
# roda em segundo plano com perfil `all` após o servidor já estar acessível.

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
CACHE_DIR="${CODEBIT_CACHE_DIR:-$DRIVE_ROOT/cache/colab-v1}"
USE_DRIVE_CACHE="${CODEBIT_DRIVE_CACHE:-1}"
TOOLCHAIN_BG="${CODEBIT_TOOLCHAIN_BG:-1}"
UPDATE_CLIS="${CODEBIT_UPDATE_CLIS:-0}"
CODEBIT_REPO="${CODEBIT_REPO:-https://github.com/GustavoFCoelho/Codebit.git}"
CODEBIT_BRANCH="${CODEBIT_BRANCH:-main}"
APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
SCRATCH_ROOT="${CODEBIT_SCRATCH_ROOT:-/tmp/codebit-scratch}"
DELIVERABLES_STAGE="${CODEBIT_DELIVERABLES_STAGE:-/tmp/codebit-deliverables}"
WORKSPACE_DIR="${CODEBIT_WORKSPACE_DIR:-/content/workspace}"
# Projetos criados pelo nome: cada um é uma área de entregas dentro do Drive.
PROJECTS_DIR="$DRIVE_ROOT/projects"
SERVER_PORT="${CODEBIT_SERVER_PORT:-4789}"
TS_HOSTNAME="${CODEBIT_TS_HOSTNAME:-codebit-colab}"
IDLE_MINUTES="${CODEBIT_IDLE_MINUTES:-60}"
# Auto-stop: a VM só desliga após IDLE_MINUTES sem nenhum agente atuando (política 2).
# Clientes anteriores a ela sempre enviavam o antigo padrão de 25 min, que ninguém escolheu;
# só quem anuncia CODEBIT_IDLE_POLICY>=2 (ou outro valor) define um limite diferente de 1 h.
if [ "${CODEBIT_IDLE_POLICY:-1}" -lt 2 ] 2>/dev/null && [ "$IDLE_MINUTES" = "25" ]; then
  IDLE_MINUTES=60
fi
# keeper.py e watchdog.py herdam este ambiente: o valor final precisa ser o exportado.
export CODEBIT_IDLE_MINUTES="$IDLE_MINUTES"
VAULT_FILE="$DRIVE_ROOT/vault/cli-auth.tar.gz.enc"
RUN_USER="codebit"
RUN_HOME="/home/$RUN_USER"

mkdir -p "$DRIVE_ROOT"/{data,vault,deliverables,cache,assets,elden-ring/Game,quadro-assets,generated-assets} "$CACHE_DIR" \
  "$LOCAL_DATA" "$SCRATCH_ROOT" "$DELIVERABLES_STAGE" "$WORKSPACE_DIR"

# Keeper desde o primeiro segundo: fica conectado a kernels dedicados pelo túnel do Colab,
# que é o que impede o Colab de recolher a VM por ociosidade (~21 min após o último cliente
# do túnel sair). Num boot longo o cliente pode sair de cena (celular com a tela bloqueada)
# antes do fim. Se este boot falhar, o keeper se encerra sozinho após 15 min sem watchdog.
rm -f /tmp/codebit-stopping
rm -rf /tmp/codebit-stop.lock
EARLY_KEEPER=0
if [ -f "$APP_DIR/cloud/colab/keeper.py" ]; then
  KEEPER_PID="$(cat /tmp/codebit-keeper.pid 2>/dev/null || true)"
  if [ -z "$KEEPER_PID" ] || ! kill -0 "$KEEPER_PID" 2>/dev/null; then
    nohup python3 -u "$APP_DIR/cloud/colab/keeper.py" >>/tmp/codebit-keeper.log 2>&1 &
    echo $! >/tmp/codebit-keeper.pid
    EARLY_KEEPER=1
  fi
fi

# Helpers de empacotamento rápido (zstd multi-thread com fallback para gzip) e escrita atômica no Drive
pack_cache() {
  local src_dir="$1"
  local rel_path="$2"
  local dst_file="$3"
  [ "$USE_DRIVE_CACHE" = "1" ] || return 0
  local tmp_local="/tmp/codebit-cache-$$-$(basename "$dst_file")"
  local tmp_drive="${dst_file}.tmp.$$"
  if command -v zstd >/dev/null 2>&1; then
    tar -C "$src_dir" -I "zstd -T0 -3" -cf "$tmp_local" "$rel_path"
  else
    tar -C "$src_dir" -czf "$tmp_local" "$rel_path"
  fi
  cp -f "$tmp_local" "$tmp_drive"
  mv -f "$tmp_drive" "$dst_file"
  rm -f "$tmp_local"
}

unpack_cache() {
  local src_file="$1"
  local dst_dir="$2"
  [ -f "$src_file" ] || return 1
  mkdir -p "$dst_dir"
  if [[ "$src_file" == *.zst ]] && command -v zstd >/dev/null 2>&1; then
    tar -C "$dst_dir" -I "zstd -T0 -d" -xf "$src_file"
  else
    tar -C "$dst_dir" -xzf "$src_file"
  fi
}

cache_ext() {
  if command -v zstd >/dev/null 2>&1; then
    echo "tar.zst"
  else
    echo "tar.gz"
  fi
}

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
MISSING_BASE=()
for cmd in curl git jq tmux ffmpeg sqlite3 openssl sudo zstd; do
  command -v "$cmd" >/dev/null 2>&1 || MISSING_BASE+=("$cmd")
done
if [ "${#MISSING_BASE[@]}" -gt 0 ]; then
  apt-get update -qq
  apt-get install -y -qq curl git jq tmux ffmpeg sqlite3 openssl sudo ca-certificates zstd >/dev/null
fi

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
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi
echo "Node: $(node -v) | npm: $(npm -v)"

EXT="$(cache_ext)"

echo "=== [3/7] CLIs (Claude Code, Codex e Antigravity) com cache no Drive ==="
export PATH="$RUN_HOME/.local/bin:/opt/codebit-clis/node_modules/.bin:/root/.local/bin:/usr/local/bin:$PATH"
CLI_CACHE="$CACHE_DIR/npm-clis-node${NODE_MAJOR}.${EXT}"
CLI_CACHE_FALLBACK="$CACHE_DIR/npm-clis-node${NODE_MAJOR}.tar.gz"
if [ "$UPDATE_CLIS" = "1" ] || ! command -v claude >/dev/null 2>&1 || ! command -v codex >/dev/null 2>&1; then
  RESTORED_CLIS=0
  if [ "$UPDATE_CLIS" != "1" ] && [ "$USE_DRIVE_CACHE" = "1" ]; then
    for cand in "$CLI_CACHE" "$CLI_CACHE_FALLBACK"; do
      if [ -f "$cand" ]; then
        echo "Restaurando Claude Code e Codex do cache no Drive..."
        rm -rf /opt/codebit-clis
        if unpack_cache "$cand" /opt 2>/dev/null && [ -x /opt/codebit-clis/node_modules/.bin/claude ] && [ -x /opt/codebit-clis/node_modules/.bin/codex ]; then
          ln -sf /opt/codebit-clis/node_modules/.bin/claude /usr/local/bin/claude
          ln -sf /opt/codebit-clis/node_modules/.bin/codex /usr/local/bin/codex
          chmod -R a+rX /opt/codebit-clis 2>/dev/null || true
          RESTORED_CLIS=1
          break
        fi
      fi
    done
  fi
  if [ "$RESTORED_CLIS" -ne 1 ]; then
    echo "Instalando Claude Code e Codex CLI via npm..."
    mkdir -p /opt/codebit-clis
    npm install --prefix /opt/codebit-clis --no-audit --no-fund @anthropic-ai/claude-code @openai/codex >/dev/null
    ln -sf /opt/codebit-clis/node_modules/.bin/claude /usr/local/bin/claude
    ln -sf /opt/codebit-clis/node_modules/.bin/codex /usr/local/bin/codex
    chmod -R a+rX /opt/codebit-clis 2>/dev/null || true
    if [ "$USE_DRIVE_CACHE" = "1" ]; then
      (pack_cache /opt codebit-clis "$CLI_CACHE" || true) </dev/null >/tmp/codebit-cli-cache.log 2>&1 &
    fi
  fi
fi

AGY_CACHE="$CACHE_DIR/agy-cli.${EXT}"
if [ "$UPDATE_CLIS" = "1" ] || ! command -v agy >/dev/null 2>&1; then
  RESTORED_AGY=0
  if [ "$UPDATE_CLIS" != "1" ] && [ "$USE_DRIVE_CACHE" = "1" ] && [ -f "$AGY_CACHE" ]; then
    echo "Restaurando Antigravity CLI (agy) do cache no Drive..."
    if unpack_cache "$AGY_CACHE" "$RUN_HOME" 2>/dev/null && [ -x "$RUN_HOME/.local/bin/agy" ]; then
      ln -sf "$RUN_HOME/.local/bin/agy" /usr/local/bin/agy
      chown -R "$RUN_USER:$RUN_USER" "$RUN_HOME/.local" 2>/dev/null || true
      if sudo -u "$RUN_USER" -H /usr/local/bin/agy --version >/dev/null 2>&1; then
        RESTORED_AGY=1
      fi
    fi
  fi
  if [ "$RESTORED_AGY" -ne 1 ]; then
    if [ -x "$DRIVE_ROOT/cache/agy/bin/agy" ] && [ "$UPDATE_CLIS" != "1" ]; then
      ln -sf "$DRIVE_ROOT/cache/agy/bin/agy" /usr/local/bin/agy
    elif [ -n "${CODEBIT_AGY_INSTALL_CMD:-}" ]; then
      eval "$CODEBIT_AGY_INSTALL_CMD"
    else
      echo "Instalando Antigravity CLI (agy) oficial..."
      su -s /bin/bash "$RUN_USER" -c 'curl -fsSL https://antigravity.google/cli/install.sh | bash' || \
        echo "[Aviso] Falha ao instalar agy automaticamente."
    fi
    if [ -x "$RUN_HOME/.local/bin/agy" ] && [ "$USE_DRIVE_CACHE" = "1" ]; then
      (
        AGY_ITEMS=(".local/bin")
        for extra in .local/share/antigravity .local/share/agy .local/lib/antigravity .local/lib/agy; do
          [ -e "$RUN_HOME/$extra" ] && AGY_ITEMS+=("$extra")
        done
        tmp_agy="/tmp/codebit-agy-$$.${EXT}"
        if command -v zstd >/dev/null 2>&1; then
          tar -C "$RUN_HOME" -I "zstd -T0 -3" -cf "$tmp_agy" "${AGY_ITEMS[@]}"
        else
          tar -C "$RUN_HOME" -czf "$tmp_agy" "${AGY_ITEMS[@]}"
        fi
        cp -f "$tmp_agy" "${AGY_CACHE}.tmp" && mv -f "${AGY_CACHE}.tmp" "$AGY_CACHE"
        rm -f "$tmp_agy"
      ) </dev/null >/tmp/codebit-agy-cache.log 2>&1 &
    fi
  fi
fi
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

for rel in .claude .claude.json .codex .gemini .config/agy .config/antigravity; do
  if [ -e "/root/$rel" ] && [ ! -e "$RUN_HOME/$rel" ]; then
    mkdir -p "$(dirname "$RUN_HOME/$rel")"
    cp -a "/root/$rel" "$RUN_HOME/$rel"
    echo "Migrado /root/$rel -> $RUN_HOME/$rel"
  fi
done
chown -R "$RUN_USER:$RUN_USER" "$RUN_HOME"

echo "=== [5/7] Atualizando Codebit e restaurando build do cache ==="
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
  git -C "$APP_DIR" fetch --depth 1 origin "$CODEBIT_BRANCH" -q
  git -C "$APP_DIR" reset --hard "origin/$CODEBIT_BRANCH" -q
else
  git clone --depth 1 --branch "$CODEBIT_BRANCH" "$CODEBIT_REPO" "$APP_DIR"
fi

# Git dos agentes: o mesmo token autentica o push dos repositórios em que eles trabalham.
# É o que torna possível o commit + push antes do desligamento (prepare_shutdown.py). O token
# fica em arquivo do usuário codebit, no disco temporário da VM, e o stop.sh o apaga.
if [ -n "${GITHUB_TOKEN:-}" ]; then
  GIT_CRED_DIR="$RUN_HOME/.config/codebit"
  mkdir -p "$GIT_CRED_DIR"
  ( umask 077; printf '%s' "$GITHUB_TOKEN" >"$GIT_CRED_DIR/github-token" )
  cat >"$GIT_CRED_DIR/git-credential-codebit" <<EOF
#!/usr/bin/env bash
# Gerado pelo bootstrap.sh: entrega ao git o token do GitHub desta VM.
[ "\${1:-}" = "get" ] || exit 0
token="\$(cat "$GIT_CRED_DIR/github-token" 2>/dev/null)"
[ -n "\$token" ] || exit 0
echo "username=x-access-token"
echo "password=\$token"
EOF
  chmod 700 "$GIT_CRED_DIR/git-credential-codebit"
  chmod 600 "$GIT_CRED_DIR/github-token"
  chown -R "$RUN_USER:$RUN_USER" "$RUN_HOME/.config"
  sudo -u "$RUN_USER" -H git config --global credential.https://github.com.helper \
    "$GIT_CRED_DIR/git-credential-codebit" || true
  # Autoria dos commits: a conta dona do token, com o e-mail "noreply" do GitHub (o e-mail
  # real do usuário não é gravado em lugar nenhum). Sem resposta da API, um nome neutro.
  if [ -z "$(sudo -u "$RUN_USER" -H git config --global user.email 2>/dev/null || true)" ]; then
    GH_IDENTITY="$(curl -fsS -m 15 -H "Authorization: Bearer $GITHUB_TOKEN" \
      -H "Accept: application/vnd.github+json" https://api.github.com/user 2>/dev/null \
      | python3 -c 'import json, sys
try:
    u = json.load(sys.stdin)
    print(" ".join(str(u.get("name") or u["login"]).split()))
    print("%s+%s@users.noreply.github.com" % (u["id"], u["login"]))
except Exception:
    pass' 2>/dev/null || true)"
    GIT_NAME="$(printf '%s\n' "$GH_IDENTITY" | sed -n 1p)"
    GIT_EMAIL="$(printf '%s\n' "$GH_IDENTITY" | sed -n 2p)"
    sudo -u "$RUN_USER" -H git config --global user.name "${GIT_NAME:-Codebit VM}" || true
    sudo -u "$RUN_USER" -H git config --global user.email \
      "${GIT_EMAIL:-codebit-vm@users.noreply.github.com}" || true
  fi
fi

cd "$APP_DIR"
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

COMMIT_SHA="$(git rev-parse --short=12 HEAD 2>/dev/null || echo dev)"
LOCK_HASH="$(sha256sum package-lock.json 2>/dev/null | awk '{print substr($1,1,12)}' || echo none)"
NM_KEY="node${NODE_MAJOR}-${LOCK_HASH}"
NM_CACHE="$CACHE_DIR/node-modules-${NM_KEY}.${EXT}"
DIST_CACHE="$CACHE_DIR/dist-${COMMIT_SHA}.${EXT}"

INSTALLED_NM_KEY="$(cat node_modules/.codebit-lock.key 2>/dev/null || echo '')"
NEED_SAVE_NM=0
if [ ! -d node_modules ] || [ "$INSTALLED_NM_KEY" != "$NM_KEY" ]; then
  RESTORED_NM=0
  if [ "$USE_DRIVE_CACHE" = "1" ] && [ -f "$NM_CACHE" ]; then
    echo "Restaurando node_modules ($NM_KEY) do cache no Drive..."
    rm -rf node_modules
    if unpack_cache "$NM_CACHE" "$APP_DIR" 2>/dev/null && [ -d "$APP_DIR/node_modules" ]; then
      printf '%s' "$NM_KEY" >node_modules/.codebit-lock.key
      RESTORED_NM=1
    fi
  fi
  if [ "$RESTORED_NM" -ne 1 ]; then
    echo "Instalando dependências Node (sem baixar binário do Electron)..."
    npm ci --no-audit --no-fund --loglevel=warn
    printf '%s' "$NM_KEY" >node_modules/.codebit-lock.key
    NEED_SAVE_NM=1
  fi
fi

BUILT_SHA="$(cat dist/.codebit-commit 2>/dev/null || echo '')"
NEED_WEB_BUILD_BG=0
if [ ! -f dist/server/index.cjs ] || [ "$BUILT_SHA" != "$COMMIT_SHA" ]; then
  RESTORED_DIST=0
  if [ "$USE_DRIVE_CACHE" = "1" ] && [ -f "$DIST_CACHE" ]; then
    echo "Restaurando dist/ pré-compilado ($COMMIT_SHA) do cache no Drive (zero rebuild)..."
    rm -rf dist
    if unpack_cache "$DIST_CACHE" "$APP_DIR" 2>/dev/null && [ -f "$APP_DIR/dist/server/index.cjs" ]; then
      printf '%s' "$COMMIT_SHA" >dist/.codebit-commit
      RESTORED_DIST=1
    fi
  fi
  if [ "$RESTORED_DIST" -ne 1 ]; then
    echo "Compilando codebit-server rápido (~2s) para commit $COMMIT_SHA..."
    npm run build:server --loglevel=warn
    printf '%s' "$COMMIT_SHA" >dist/.codebit-commit
    NEED_WEB_BUILD_BG=1
  fi
fi

chmod a+rx "$APP_DIR"
chmod -R a+rX "$APP_DIR/dist" "$APP_DIR/node_modules" "$APP_DIR/cloud" 2>/dev/null || true

# Workspace local efêmero (SSD NVMe) + staging de entregas + links diretos ao Google Drive
ASSETS_DIR="/content/assets"
ER_GAME_DIR="/content/elden-ring"
SMITHBOX_LINK="$ASSETS_DIR/Smithbox"
VIDEO_WORKS_DIR="/content/video-works"
GENERATED_ASSETS_DIR="$ASSETS_DIR/generated"
mkdir -p "$ASSETS_DIR"
ln -sfn "$DELIVERABLES_STAGE" "$WORKSPACE_DIR/deliverables"
ln -sfn "$DELIVERABLES_STAGE" /content/deliverables
ln -sfn "$DRIVE_ROOT/elden-ring/Game" "$ER_GAME_DIR"
ln -sfn "$DRIVE_ROOT/elden-ring/Game" "$WORKSPACE_DIR/elden-ring"
ln -sfn "$DRIVE_ROOT/quadro-assets" "$VIDEO_WORKS_DIR"
ln -sfn "$DRIVE_ROOT/quadro-assets" /content/quadro-assets
ln -sfn "$DRIVE_ROOT/quadro-assets" "$WORKSPACE_DIR/video-works"
ln -sfn "$DRIVE_ROOT/generated-assets" "$GENERATED_ASSETS_DIR"
ln -sfn "$DRIVE_ROOT/generated-assets" /content/generated-assets
if [ -d "$DRIVE_ROOT/assets/Smithbox" ]; then
  ln -sfn "$DRIVE_ROOT/assets/Smithbox" "$SMITHBOX_LINK"
fi
if [ -d "$DRIVE_ROOT/assets/Bodyref" ] && [ ! -e "$ASSETS_DIR/Bodyref" ]; then
  ln -sfn "$DRIVE_ROOT/assets/Bodyref" "$ASSETS_DIR/Bodyref"
fi
if [ -d "$DRIVE_ROOT/assets/docs" ] && [ ! -e "$ASSETS_DIR/docs" ]; then
  ln -sfn "$DRIVE_ROOT/assets/docs" "$ASSETS_DIR/docs"
fi
if [ -d "$DRIVE_ROOT/assets/tools" ] && [ ! -e "$ASSETS_DIR/tools" ]; then
  ln -sfn "$DRIVE_ROOT/assets/tools" "$ASSETS_DIR/tools"
fi

# Restaurar estado leve do Codebit (Drive -> SSD local)
# Se o Drive acabou de ser montado depois de um boot vazio, restaura o banco populado do Drive
# e preserva a master.key original do Drive para manter tokens OAuth/Secrets decifráveis.
DRIVE_MOUNTED=0
if mountpoint -q "$DRIVE_ROOT" 2>/dev/null || mountpoint -q /content/drive 2>/dev/null; then
  DRIVE_MOUNTED=1
fi
# Sem o Drive montado a pasta de projetos seria só o disco temporário da VM, e uma entrega
# sumiria no desligamento sem aviso: nesse caso o servidor nem oferece criar projeto pelo nome.
PROJECTS_ENV=""
if [ "$DRIVE_MOUNTED" -eq 1 ]; then
  mkdir -p "$PROJECTS_DIR"
  ln -sfn "$PROJECTS_DIR" "$WORKSPACE_DIR/projects"
  PROJECTS_ENV="$PROJECTS_DIR"
fi
sqlite_count() {
  local db="$1"
  [ -f "$db" ] || { echo 0; return; }
  sqlite3 "$db" "SELECT COUNT(*) FROM records;" 2>/dev/null || echo 0
}
if [ -f "$DRIVE_ROOT/data/codebit.sqlite" ]; then
  LOCAL_ROWS="$(sqlite_count "$LOCAL_DATA/codebit.sqlite")"
  DRIVE_ROWS="$(sqlite_count "$DRIVE_ROOT/data/codebit.sqlite")"
  if [ ! -f "$LOCAL_DATA/codebit.sqlite" ] || { [ "$LOCAL_ROWS" -le 3 ] && [ "$DRIVE_ROWS" -gt "$LOCAL_ROWS" ]; }; then
    echo "Restaurando codebit.sqlite do Google Drive ($DRIVE_ROWS registros; local tinha $LOCAL_ROWS)..."
    [ -f "$LOCAL_DATA/codebit.sqlite" ] && cp -f "$LOCAL_DATA/codebit.sqlite" "$LOCAL_DATA/codebit.sqlite.local-bak" || true
    rm -f "$LOCAL_DATA/codebit.sqlite-wal" "$LOCAL_DATA/codebit.sqlite-shm"
    cp -f "$DRIVE_ROOT/data/codebit.sqlite" "$LOCAL_DATA/codebit.sqlite"
  fi
fi
for f in master.key server.token; do
  if [ -f "$DRIVE_ROOT/data/$f" ]; then
    cp -f "$DRIVE_ROOT/data/$f" "$LOCAL_DATA/$f"
    chmod 600 "$LOCAL_DATA/$f"
  fi
done
for sub in skills studio; do
  if [ -d "$DRIVE_ROOT/data/$sub" ]; then
    mkdir -p "$LOCAL_DATA/$sub"
    cp -ru "$DRIVE_ROOT/data/$sub/." "$LOCAL_DATA/$sub/" 2>/dev/null || true
  fi
done

# Wrapper para permitir que o usuário codebit acione o stop.sh (que escreve no Drive como root)
cat >/usr/local/bin/codebit-stop <<EOF
#!/usr/bin/env bash
exec sudo -n bash "$APP_DIR/cloud/colab/stop.sh" "\${1:-usuario}"
EOF
chmod 755 /usr/local/bin/codebit-stop
ln -sf "$APP_DIR/cloud/colab/run-trellis2.sh" /usr/local/bin/run-trellis2.sh
chmod +x "$APP_DIR/cloud/colab/run-trellis2.sh"

echo "=== [6/7] Configurando Tailscale (VPN privada) ==="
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

TS_IP="$(tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1 || echo "")"
if [ -n "$TS_IP" ]; then
  echo "Tailscale já autenticado pelo estado salvo no Drive ($TS_IP)."
  tailscale --socket=/var/run/tailscale/tailscaled.sock up \
    --hostname="$TS_HOSTNAME" \
    --accept-dns=false || true
elif [ -n "${TS_AUTHKEY:-}" ]; then
  if [[ "$TS_AUTHKEY" == tskey-api-* ]]; then
    echo "ERRO: TS_AUTHKEY parece ser uma API key (tskey-api-...), mas o Tailscale exige uma Auth Key (tskey-auth-...)." >&2
    exit 1
  fi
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

echo "=== [7/7] Iniciando codebit-server (usuário $RUN_USER) + keeper + watchdog ==="
# Estado de um desligamento/serviço anterior nesta mesma VM não pode vazar para este boot.
rm -f /tmp/codebit-stop-requested /tmp/codebit-stopping /tmp/codebit-last-activity
rm -rf /tmp/codebit-stop.lock
if [ -f /tmp/codebit-server.pid ]; then
  kill "$(cat /tmp/codebit-server.pid)" 2>/dev/null || true
fi
pkill -f "dist/server/index.cjs" 2>/dev/null || true
for _ in $(seq 1 20); do
  pgrep -f "dist/server/index.cjs" >/dev/null 2>&1 || break
  sleep 0.25
done

chown -R "$RUN_USER:$RUN_USER" "$LOCAL_DATA" "$SCRATCH_ROOT" "$DELIVERABLES_STAGE" "$WORKSPACE_DIR"
touch /tmp/codebit-server.log
chown "$RUN_USER:$RUN_USER" /tmp/codebit-server.log

NODE_BIN="$(command -v node)"
NPM_GLOBAL_BIN="$(npm prefix -g 2>/dev/null)/bin"
JAVA_HOME_25="/opt/jdks/jdk-25"
JAVA_HOME_21="/opt/jdks/jdk-21"
JAVA_HOME_17="/opt/jdks/jdk-17"
DEFAULT_JAVA_HOME="$JAVA_HOME_25"
FULL_PATH="$RUN_HOME/.local/bin:/opt/codebit-clis/node_modules/.bin:$NPM_GLOBAL_BIN:/tools/node/bin:$DEFAULT_JAVA_HOME/bin:/opt/dotnet:/opt/blender:/opt/er-venv/bin:/usr/local/bin:/usr/bin:/bin"
GRADLE_JDKS="/opt/jdks/jdk-25,/opt/jdks/jdk-21,/opt/jdks/jdk-17"
BODYREF_PATH="$ASSETS_DIR/Bodyref/corpo_padrao_feminino_v003.blend"

if ! grep -q "CODEBIT_PATH_INIT_V4" "$RUN_HOME/.bashrc" 2>/dev/null; then
  cat >>"$RUN_HOME/.bashrc" <<EOF

# CODEBIT_PATH_INIT_V4
export PATH="$FULL_PATH:\$PATH"
export JAVA_HOME="$DEFAULT_JAVA_HOME"
export JAVA_HOME_25="$JAVA_HOME_25"
export JAVA_HOME_21="$JAVA_HOME_21"
export JAVA_HOME_17="$JAVA_HOME_17"
export ORG_GRADLE_JAVA_INSTALLATIONS_PATHS="$GRADLE_JDKS"
export DOTNET_ROOT="/opt/dotnet"
export CODEBIT_ASSETS_DIR="$ASSETS_DIR"
export CODEBIT_BODYREF="$BODYREF_PATH"
export CODEBIT_ER_GAME_DIR="$ER_GAME_DIR"
export SMITHBOX_DIR="$SMITHBOX_LINK"
export CODEBIT_VIDEO_WORKS="$VIDEO_WORKS_DIR"
export CODEBIT_STUDIO_DIR="$VIDEO_WORKS_DIR"
export CODEBIT_GENERATED_ASSETS_DIR="$GENERATED_ASSETS_DIR"
export CODEBIT_ER_VENV="/opt/er-venv"
export PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright"
export HF_HOME="/tmp/hf-cache"
EOF
  chown "$RUN_USER:$RUN_USER" "$RUN_HOME/.bashrc"
fi

# Comando único de subida do servidor: usado agora e pelo watchdog para reerguê-lo se cair.
cat >/usr/local/bin/codebit-server-start <<EOF
#!/usr/bin/env bash
# Gerado pelo bootstrap.sh a cada boot.
cd "$APP_DIR" || exit 1
exec sudo -u "$RUN_USER" -H env \\
  HOME="$RUN_HOME" \\
  USER="$RUN_USER" \\
  PATH="$FULL_PATH" \\
  JAVA_HOME="$DEFAULT_JAVA_HOME" \\
  JAVA_HOME_25="$JAVA_HOME_25" \\
  JAVA_HOME_21="$JAVA_HOME_21" \\
  JAVA_HOME_17="$JAVA_HOME_17" \\
  ORG_GRADLE_JAVA_INSTALLATIONS_PATHS="$GRADLE_JDKS" \\
  DOTNET_ROOT="/opt/dotnet" \\
  CODEBIT_DATA_DIR="$LOCAL_DATA" \\
  CODEBIT_WORKSPACE_DIR="$WORKSPACE_DIR" \\
  CODEBIT_EPHEMERAL_VM="1" \\
  CODEBIT_SCRATCH_ROOT="$SCRATCH_ROOT" \\
  CODEBIT_DELIVERABLES_DIR="$DELIVERABLES_STAGE" \\
  CODEBIT_PROJECTS_DIR="$PROJECTS_ENV" \\
  CODEBIT_ASSETS_DIR="$ASSETS_DIR" \\
  CODEBIT_BODYREF="$BODYREF_PATH" \\
  CODEBIT_ER_GAME_DIR="$ER_GAME_DIR" \\
  SMITHBOX_DIR="$SMITHBOX_LINK" \\
  CODEBIT_VIDEO_WORKS="$VIDEO_WORKS_DIR" \\
  CODEBIT_STUDIO_DIR="$VIDEO_WORKS_DIR" \\
  CODEBIT_GENERATED_ASSETS_DIR="$GENERATED_ASSETS_DIR" \\
  CODEBIT_ER_VENV="/opt/er-venv" \\
  PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright" \\
  HF_HOME="/tmp/hf-cache" \\
  CODEBIT_SERVER_HOST="127.0.0.1" \\
  CODEBIT_SERVER_PORT="$SERVER_PORT" \\
  CODEBIT_STOP_SCRIPT="/usr/local/bin/codebit-stop" \\
  "$NODE_BIN" "$APP_DIR/dist/server/index.cjs"
EOF
chmod 755 /usr/local/bin/codebit-server-start

nohup /usr/local/bin/codebit-server-start >/tmp/codebit-server.log 2>&1 &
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
if command -v claude >/dev/null 2>&1; then
  sudo -u "$RUN_USER" -H env HOME="$RUN_HOME" PATH="$FULL_PATH" \
    claude mcp add --transport http higgsfield https://mcp.higgsfield.ai/mcp >/dev/null 2>&1 || true
fi

# Persiste master.key e server.token recém-criados no Drive
bash "$APP_DIR/cloud/colab/sync-drive.sh"

# Endereços internos do Colab e limites usados por keeper.py, watchdog.py e stop.sh
# (stop.sh roda via sudo, que zera o ambiente herdado do kernel).
cat >/tmp/codebit-vm.env <<EOF
TBE_RUNTIME_ADDR=${TBE_RUNTIME_ADDR:-172.28.0.1:8011}
COLAB_KERNEL_MANAGER_PROXY_HOST=${COLAB_KERNEL_MANAGER_PROXY_HOST:-${COLAB_JUPYTER_IP:-172.28.0.12}}
COLAB_KERNEL_MANAGER_PROXY_PORT=${COLAB_KERNEL_MANAGER_PROXY_PORT:-${KMP_LISTEN_PORT:-6000}}
CODEBIT_IDLE_MINUTES=$IDLE_MINUTES
CODEBIT_APP_DIR=$APP_DIR
CODEBIT_DATA_DIR=$LOCAL_DATA
CODEBIT_SCRATCH_ROOT=$SCRATCH_ROOT
CODEBIT_SERVER_PORT=$SERVER_PORT
CODEBIT_DRIVE_ROOT=$DRIVE_ROOT
CODEBIT_BOOT_COMMIT=$COMMIT_SHA
EOF
chmod 644 /tmp/codebit-vm.env

# O diário da VM atravessa boots pelo Drive: assim dá para saber por que a VM anterior caiu.
if [ ! -f /tmp/codebit-vm-journal.log ] && [ -f "$DRIVE_ROOT/data/vm-journal.log" ]; then
  cp -f "$DRIVE_ROOT/data/vm-journal.log" /tmp/codebit-vm-journal.log 2>/dev/null || true
fi

stop_pidfile() {
  local file="$1" pid
  [ -f "$file" ] || return 0
  pid="$(cat "$file" 2>/dev/null || true)"
  if [ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$file"
}

# O watchdog antigo sai antes do keeper antigo, para um não ressuscitar o outro durante a troca.
stop_pidfile /tmp/codebit-watchdog.pid

# Keeper: mantém a VM viva para o Colab com PC e celular desconectados ou com a tela
# bloqueada. O iniciado no começo deste boot continua; um de boot anterior é trocado (o
# código pode ter mudado).
KEEPER_PID="$(cat /tmp/codebit-keeper.pid 2>/dev/null || true)"
if [ "$EARLY_KEEPER" -ne 1 ] || [ -z "$KEEPER_PID" ] || ! kill -0 "$KEEPER_PID" 2>/dev/null; then
  stop_pidfile /tmp/codebit-keeper.pid
  pkill -f "cloud/colab/keeper.py" 2>/dev/null || true
  rm -f /tmp/codebit-keeper.status
  nohup python3 -u "$APP_DIR/cloud/colab/keeper.py" >>/tmp/codebit-keeper.log 2>&1 &
  echo $! >/tmp/codebit-keeper.pid
fi

# Watchdog: sync a cada 5 min, supervisão do keeper/servidor e auto-stop após
# $IDLE_MINUTES min sem nenhum agente atuando (0 desativa o auto-stop).
nohup bash "$APP_DIR/cloud/colab/watchdog.sh" "$IDLE_MINUTES" >/tmp/codebit-watchdog.log 2>&1 &
echo $! >/tmp/codebit-watchdog.pid

# Atualiza caches do Codebit (node_modules + interface web + dist) em segundo plano sem bloquear o boot
if [ "$NEED_SAVE_NM" -eq 1 ] || [ "$NEED_WEB_BUILD_BG" -eq 1 ]; then
  nohup env \
    APP_DIR="$APP_DIR" \
    CACHE_DIR="$CACHE_DIR" \
    USE_DRIVE_CACHE="$USE_DRIVE_CACHE" \
    NEED_SAVE_NM="$NEED_SAVE_NM" \
    NEED_WEB_BUILD_BG="$NEED_WEB_BUILD_BG" \
    COMMIT_SHA="$COMMIT_SHA" \
    NM_CACHE="$NM_CACHE" \
    DIST_CACHE="$DIST_CACHE" \
    EXT="$EXT" \
    bash -c '
      set -euo pipefail
      cd "$APP_DIR"
      if [ "$NEED_WEB_BUILD_BG" = "1" ]; then
        node scripts/build.mjs >/tmp/codebit-webbuild.log 2>&1 || true
        printf "%s" "$COMMIT_SHA" >dist/.codebit-commit
        chmod -R a+rX dist 2>/dev/null || true
      fi
      if [ "$USE_DRIVE_CACHE" = "1" ]; then
        if [ "$NEED_SAVE_NM" = "1" ]; then
          tmp_nm="/tmp/codebit-nm-$$.${EXT}"
          if command -v zstd >/dev/null 2>&1; then
            tar -C "$APP_DIR" -I "zstd -T0 -3" -cf "$tmp_nm" node_modules
          else
            tar -C "$APP_DIR" -czf "$tmp_nm" node_modules
          fi
          cp -f "$tmp_nm" "${NM_CACHE}.tmp" && mv -f "${NM_CACHE}.tmp" "$NM_CACHE"
          rm -f "$tmp_nm"
          find "$CACHE_DIR" -maxdepth 1 -name "node-modules-*.tar.*" ! -name "$(basename "$NM_CACHE")" -delete 2>/dev/null || true
        fi
        if [ "$NEED_WEB_BUILD_BG" = "1" ] && [ -f dist/server/index.cjs ]; then
          tmp_dist="/tmp/codebit-dist-$$.${EXT}"
          if command -v zstd >/dev/null 2>&1; then
            tar -C "$APP_DIR" -I "zstd -T0 -3" -cf "$tmp_dist" dist
          else
            tar -C "$APP_DIR" -czf "$tmp_dist" dist
          fi
          cp -f "$tmp_dist" "${DIST_CACHE}.tmp" && mv -f "${DIST_CACHE}.tmp" "$DIST_CACHE"
          rm -f "$tmp_dist"
          find "$CACHE_DIR" -maxdepth 1 -name "dist-*.tar.*" ! -name "$(basename "$DIST_CACHE")" -delete 2>/dev/null || true
        fi
      fi
    ' </dev/null >/tmp/codebit-cache-save.log 2>&1 &
fi

# Toolchain completa (all) rodando em segundo plano (ou síncrona se CODEBIT_TOOLCHAIN_BG=0)
TOOLCHAIN_STATUS="já pronta"
if [ "${CODEBIT_SKIP_TOOLCHAIN:-0}" != "1" ]; then
  if [ -f /tmp/codebit-toolchain.pid ] && kill -0 "$(cat /tmp/codebit-toolchain.pid)" 2>/dev/null; then
    TOOLCHAIN_STATUS="em andamento em segundo plano (tail -f /tmp/codebit-toolchain.log)"
  elif [ ! -f /tmp/codebit-toolchain.done ]; then
    if [ "$TOOLCHAIN_BG" = "1" ]; then
      nohup env \
        CODEBIT_DRIVE_ROOT="$DRIVE_ROOT" \
        CODEBIT_CACHE_DIR="$CACHE_DIR" \
        CODEBIT_DRIVE_CACHE="$USE_DRIVE_CACHE" \
        CODEBIT_APP_DIR="$APP_DIR" \
        CODEBIT_DATA_DIR="$LOCAL_DATA" \
        CODEBIT_RUN_USER="$RUN_USER" \
        bash "$APP_DIR/cloud/colab/setup-toolchain.sh" \
        </dev/null >/tmp/codebit-toolchain.log 2>&1 &
      echo $! >/tmp/codebit-toolchain.pid
      TOOLCHAIN_STATUS="restaurando em segundo plano (perfil all · log: /tmp/codebit-toolchain.log)"
    else
      bash "$APP_DIR/cloud/colab/setup-toolchain.sh"
      TOOLCHAIN_STATUS="pronta"
    fi
  fi
fi

TOKEN="$(cat "$LOCAL_DATA/server.token")"
echo ""
echo "================================================================"
echo " Codebit Server ativo na VM Colab (usuário não-root: $RUN_USER)!"
echo " URL Tailscale (IP):   http://${TS_IP:-<IP_TAILSCALE>}:${SERVER_PORT}"
echo " URL Tailscale (DNS):  http://${TS_HOSTNAME}:${SERVER_PORT}"
echo " Token de acesso:      ${TOKEN}"
echo " Toolchain (all):      ${TOOLCHAIN_STATUS}"
echo " Logs servidor:        /tmp/codebit-server.log"
echo " Auto-stop:            ${IDLE_MINUTES} min sem agente atuando (0 = desativado)"
echo " Diário da VM:         /tmp/codebit-vm-journal.log"
echo "================================================================"
