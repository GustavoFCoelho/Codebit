#!/usr/bin/env bash
set -euo pipefail
umask 022

# Codebit Cloud — Etapa 2A: Toolchain de Criação na VM Colab G4 (Linux x64)
# Instala de forma idempotente no SSD efêmero (/opt):
#   - Blender 5.2 Linux x64 (Cycles OptiX/CUDA) + extensão higgsfield_blender (opcional via assets)
#   - Blockbench Linux x64 + wrapper xvfb-run + mcp-remote
#   - Eclipse Temurin JDK 25 (MC 26.1.2), JDK 21 (MC 1.21.1) e JDK 17 + comando use-java
#   - .NET 9 SDK + Wine headless + venv Python Elden Ring/3D (soulstruct, numpy, pillow, scipy, trimesh, yt-dlp)
#   - Assets de referência somente leitura (/content/assets) + skills locais (armor-modelling)

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
ASSETS_SRC="$DRIVE_ROOT/assets"
ASSETS_DST="${CODEBIT_ASSETS_DIR:-/content/assets}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
RUN_USER="${CODEBIT_RUN_USER:-codebit}"
RUN_HOME="/home/$RUN_USER"
BLENDER_MAJOR="${CODEBIT_BLENDER_MAJOR:-5.2}"

mkdir -p /opt/jdks /opt/dotnet "$ASSETS_DST"

echo "=== [Toolchain 1/6] Dependências gráficas headless, Wine e utilitários ==="
export DEBIAN_FRONTEND=noninteractive
apt-get install -y -qq \
  xvfb xauth \
  libgl1 libegl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 \
  libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgbm1 libgtk-3-0 \
  p7zip-full zip unzip xz-utils wget cabextract \
  python3-venv python3-pip >/dev/null

# Chromium para o Navegador interno do Codebit (MCP codebit_browser) em /opt/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright"
mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"
if [ ! -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* ] && ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  echo "Instalando Chromium headless para codebit_browser..."
  if [ -d "${CODEBIT_APP_DIR:-/content/codebit}/node_modules/playwright-core" ]; then
    (cd "${CODEBIT_APP_DIR:-/content/codebit}" && PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" npx playwright install chromium >/dev/null 2>&1) || true
  fi
  if [ ! -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* ]; then
    apt-get install -y -qq chromium >/dev/null 2>&1 || \
      apt-get install -y -qq chromium-browser >/dev/null 2>&1 || \
      echo "[Aviso] Chromium não pôde ser instalado automaticamente."
  fi
fi
chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" 2>/dev/null || true

# Wine para ferramentas Windows x64 de Elden Ring (chronotool/Oodle DLL, texconv)
if ! command -v wine >/dev/null 2>&1; then
  apt-get install -y -qq wine64 wine >/dev/null 2>&1 || \
    apt-get install -y -qq wine >/dev/null 2>&1 || \
    echo "[Aviso] Wine não pôde ser instalado automaticamente via apt."
fi

echo "=== [Toolchain 2/6] Blender ${BLENDER_MAJOR} Linux x64 (OptiX/CUDA) ==="
if [ ! -x /opt/blender/blender ]; then
  BLENDER_BASE="https://download.blender.org/release/Blender${BLENDER_MAJOR}/"
  BLENDER_TAR="$(curl -fsSL "$BLENDER_BASE" 2>/dev/null \
    | grep -oE "blender-${BLENDER_MAJOR}\.[0-9]+-linux-x64\.tar\.xz" \
    | sort -V | tail -n 1 || true)"
  BLENDER_TAR="${BLENDER_TAR:-blender-${BLENDER_MAJOR}.0-linux-x64.tar.xz}"
  echo "Baixando ${BLENDER_BASE}${BLENDER_TAR}..."
  curl -fL --retry 3 -o "/tmp/${BLENDER_TAR}" "${BLENDER_BASE}${BLENDER_TAR}"
  rm -rf /opt/blender && mkdir -p /opt/blender
  tar -xf "/tmp/${BLENDER_TAR}" -C /opt/blender --strip-components=1
  rm -f "/tmp/${BLENDER_TAR}"
fi
ln -sf /opt/blender/blender /usr/local/bin/blender
echo "Blender: $(blender --version | head -n 1)"

echo "=== [Toolchain 3/6] Blockbench Linux x64 (xvfb-run) + MCP bridge ==="
if [ ! -x /opt/blockbench/blockbench ]; then
  BB_URL="$(curl -fsSL https://api.github.com/repos/JannisX11/blockbench/releases/latest 2>/dev/null \
    | jq -r '.assets[] | select(.name | test("AppImage$")) | .browser_download_url' \
    | head -n 1 || true)"
  if [ -n "$BB_URL" ] && [ "$BB_URL" != "null" ]; then
    echo "Baixando Blockbench: $BB_URL"
    curl -fL --retry 3 -o /tmp/blockbench.AppImage "$BB_URL"
    chmod +x /tmp/blockbench.AppImage
    rm -rf /tmp/squashfs-root /opt/blockbench
    (cd /tmp && /tmp/blockbench.AppImage --appimage-extract >/dev/null 2>&1) || true
    if [ -d /tmp/squashfs-root ]; then
      mv /tmp/squashfs-root /opt/blockbench
      chmod -R a+rX /opt/blockbench
    fi
    rm -f /tmp/blockbench.AppImage
  else
    echo "[Aviso] Não foi possível resolver a URL mais recente do Blockbench AppImage."
  fi
fi

if [ -x /opt/blockbench/blockbench ]; then
  cat >/usr/local/bin/blockbench-headless <<'EOF'
#!/usr/bin/env bash
exec xvfb-run --auto-servernum --server-args="-screen 0 1280x1024x24" \
  /opt/blockbench/blockbench --no-sandbox --disable-gpu-sandbox "$@"
EOF
  chmod 755 /usr/local/bin/blockbench-headless
  echo "Blockbench headless: /usr/local/bin/blockbench-headless"
fi

# mcp-remote para conectar clientes CLI ao Blockbench MCP HTTP local (porta 3000) quando ativo
if ! command -v mcp-remote >/dev/null 2>&1; then
  npm install -g --no-audit --no-fund mcp-remote >/dev/null 2>&1 || true
fi

echo "=== [Toolchain 4/6] Minecraft: Eclipse Temurin JDK 25, JDK 21 e JDK 17 ==="
install_jdk() {
  local ver="$1"
  local dest="/opt/jdks/jdk-${ver}"
  if [ -x "$dest/bin/java" ]; then
    return 0
  fi
  echo "Baixando Eclipse Temurin JDK ${ver} (Linux x64)..."
  local url="https://api.adoptium.net/v3/binary/latest/${ver}/ga/linux/x64/jdk/hotspot/normal/eclipse"
  curl -fL --retry 3 -o "/tmp/jdk-${ver}.tar.gz" "$url"
  rm -rf "$dest" && mkdir -p "$dest"
  tar -xzf "/tmp/jdk-${ver}.tar.gz" -C "$dest" --strip-components=1
  rm -f "/tmp/jdk-${ver}.tar.gz"
}

for jver in 25 21 17; do
  install_jdk "$jver" || echo "[Aviso] Falha ao instalar JDK ${jver}."
done

cat >/usr/local/bin/use-java <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
umask 022
VER="${1:-25}"
TARGET="/opt/jdks/jdk-${VER}"
if [ ! -x "$TARGET/bin/java" ]; then
  echo "JDK ${VER} não encontrado em $TARGET. Disponíveis: $(ls /opt/jdks 2>/dev/null | tr '\n' ' ')" >&2
  exit 1
fi
echo "export JAVA_HOME='$TARGET'"
echo "export PATH='$TARGET/bin:\$PATH'"
EOF
chmod 755 /usr/local/bin/use-java

for jver in 25 21 17; do
  if [ -x "/opt/jdks/jdk-${jver}/bin/java" ]; then
    echo "  - JDK ${jver}: $("/opt/jdks/jdk-${jver}/bin/java" -version 2>&1 | head -n 1)"
  fi
done

echo "=== [Toolchain 5/6] Elden Ring & Vídeo: .NET 9 + Python venv (/opt/er-venv) ==="
if [ ! -x /opt/dotnet/dotnet ]; then
  curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
  chmod +x /tmp/dotnet-install.sh
  /tmp/dotnet-install.sh --channel 9.0 --install-dir /opt/dotnet >/dev/null
  rm -f /tmp/dotnet-install.sh
fi
ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet
echo ".NET: $(DOTNET_ROOT=/opt/dotnet /opt/dotnet/dotnet --version 2>/dev/null || echo ok)"

if [ ! -x /opt/er-venv/bin/pip ]; then
  rm -rf /opt/er-venv
  PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  apt-get install -y -qq "python${PY_VER}-venv" >/dev/null 2>&1 || true
  if ! python3 -m venv /opt/er-venv 2>/dev/null; then
    rm -rf /opt/er-venv
    python3 -m venv --without-pip /opt/er-venv
    curl -fsSL https://bootstrap.pypa.io/get-pip.py -o /tmp/get-pip.py
    /opt/er-venv/bin/python /tmp/get-pip.py -q
    rm -f /tmp/get-pip.py
  fi
  /opt/er-venv/bin/pip install -q --upgrade pip
  /opt/er-venv/bin/pip install -q \
    numpy pillow scipy trimesh imageio opencv-python-headless yt-dlp soulstruct || \
    echo "[Aviso] Alguns pacotes Python opcionais falharam; núcleo instalado."
fi
ln -sf /opt/er-venv/bin/yt-dlp /usr/local/bin/yt-dlp 2>/dev/null || true

echo "=== [Toolchain 6/6] Assets de referência, extensão Higgsfield e Skills ==="
if [ -d "$ASSETS_SRC" ]; then
  # Copia assets leves (Bodyref v003, docs/elden-ring, chronotool, templates WitchyBND) para SSD local
  # evitando erro de permissão do FUSE do Drive para o usuário não-root codebit
  for item in Bodyref docs elden-ring tools; do
    if [ -e "$ASSETS_SRC/$item" ]; then
      cp -ru "$ASSETS_SRC/$item" "$ASSETS_DST/" 2>/dev/null || true
    fi
  done

  # Se existir pacote zip completo criado por pack-local-assets.ps1, descompacta no SSD local
  # Usa Python normalizando "\" -> "/" (Compress-Archive do Windows gera separadores "\" e faz unzip sair com rc=1)
  if [ -f "$ASSETS_SRC/codebit-cloud-assets.zip" ] && [ ! -f "$ASSETS_DST/.unpacked" ]; then
    echo "Descompactando codebit-cloud-assets.zip em $ASSETS_DST..."
    python3 - "$ASSETS_SRC/codebit-cloud-assets.zip" "$ASSETS_DST" <<'PY'
import os, sys, zipfile
from pathlib import Path

zip_path, dst_root = Path(sys.argv[1]), Path(sys.argv[2]).resolve()
with zipfile.ZipFile(zip_path, "r") as zf:
    for info in zf.infolist():
        rel = info.filename.replace("\\", "/").lstrip("/")
        if not rel or rel.endswith("/"):
            continue
        target = (dst_root / rel).resolve()
        if dst_root != target and dst_root not in target.parents:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info, "r") as src, open(target, "wb") as out:
            out.write(src.read())
PY
    date -Iseconds >"$ASSETS_DST/.unpacked"
  fi

  # Instala extensão higgsfield_blender no Blender 5.2 do usuário codebit (se empacotada nos assets)
  HF_ZIP=""
  for cand in "$ASSETS_SRC/higgsfield_blender.zip" "$ASSETS_DST/higgsfield_blender.zip"; do
    if [ -f "$cand" ]; then
      HF_ZIP="$cand"
      break
    fi
  done
  if [ -n "$HF_ZIP" ] && [ ! -d "$RUN_HOME/.config/blender/${BLENDER_MAJOR}/extensions/user_default/higgsfield_blender" ]; then
    echo "Instalando extensão higgsfield_blender no Blender ${BLENDER_MAJOR}..."
    cp -f "$HF_ZIP" /tmp/higgsfield_blender.zip
    chown "$RUN_USER:$RUN_USER" /tmp/higgsfield_blender.zip
    sudo -u "$RUN_USER" -H env HOME="$RUN_HOME" \
      /opt/blender/blender --command extension install-file \
      -r user_default -e /tmp/higgsfield_blender.zip >/dev/null 2>&1 || \
      echo "[Aviso] Não foi possível instalar higgsfield_blender automaticamente; verifique o zip."
    rm -f /tmp/higgsfield_blender.zip
  fi

  # Plugins customizados do Blockbench (ex.: cyber_nator.js)
  for pdir in "$ASSETS_SRC/blockbench-plugins" "$ASSETS_DST/blockbench-plugins"; do
    if [ -d "$pdir" ]; then
      mkdir -p "$RUN_HOME/.config/Blockbench/plugins"
      cp -ru "$pdir/." "$RUN_HOME/.config/Blockbench/plugins/" 2>/dev/null || true
    fi
  done

  # Skills locais empacotadas (ex.: armor-modelling) -> cofre de Skills do Codebit
  for sdir in "$ASSETS_SRC/skills" "$ASSETS_DST/skills"; do
    if [ -d "$sdir" ]; then
      mkdir -p "$LOCAL_DATA/skills"
      cp -ru "$sdir/." "$LOCAL_DATA/skills/" 2>/dev/null || true
    fi
  done
fi

# Cache de wheels pré-compilados do TRELLIS.2 para Blackwell sm_120 (evita recompilar CUDA)
if [ ! -d "$ASSETS_DST/trellis2-sm120/wheels" ]; then
  for cdir in "$DRIVE_ROOT/cache/trellis2-sm120" "$DRIVE_ROOT/deliverables/trellis2-sm120"; do
    if [ -d "$cdir/wheels" ]; then
      mkdir -p "$ASSETS_DST/trellis2-sm120"
      cp -ru "$cdir/." "$ASSETS_DST/trellis2-sm120/" 2>/dev/null || true
      echo "Cache TRELLIS.2 sm_120 restaurado de $cdir."
      break
    fi
  done
fi
if [ ! -d "$ASSETS_DST/trellis2-sm120/wheels" ]; then
  for ctar in "$DRIVE_ROOT/cache/trellis2-sm120-wheels.tar.gz" "$DRIVE_ROOT/deliverables/trellis2-sm120-wheels.tar.gz"; do
    if [ -f "$ctar" ]; then
      mkdir -p "$ASSETS_DST/trellis2-sm120"
      tar -xzf "$ctar" -C "$ASSETS_DST/trellis2-sm120" 2>/dev/null || true
      echo "Cache TRELLIS.2 sm_120 extraído de $ctar."
      break
    fi
  done
fi

chown -R "$RUN_USER:$RUN_USER" "$ASSETS_DST" "$RUN_HOME/.config" 2>/dev/null || true
chmod -R a+rX /opt/blender /opt/blockbench /opt/jdks /opt/dotnet /opt/er-venv /opt/ms-playwright 2>/dev/null || true
echo "Toolchain 2A pronta!"
