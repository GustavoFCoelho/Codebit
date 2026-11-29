#!/usr/bin/env bash
set -euo pipefail
umask 022

# Codebit Cloud — Etapa 2A: Toolchain Completa (all) com Cache no Google Drive
# Roda em segundo plano após o codebit-server já estar online (ou síncrona se chamada direto).
# Prioridade de restauração:
#   1) Dependências headless + Chromium (codebit_browser) + Assets/Skills/TRELLIS.2
#   2) Python venv (/opt/er-venv com yt-dlp, soulstruct, trimesh, opencv)
#   3) Blender 5.2 + Blockbench + mcp-remote
#   4) Minecraft JDKs (25, 21, 17) + .NET 9 + Wine

DRIVE_ROOT="${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}"
CACHE_DIR="${CODEBIT_CACHE_DIR:-$DRIVE_ROOT/cache/colab-v1}/toolchain"
USE_DRIVE_CACHE="${CODEBIT_DRIVE_CACHE:-1}"
ASSETS_SRC="$DRIVE_ROOT/assets"
ASSETS_DST="${CODEBIT_ASSETS_DIR:-/content/assets}"
LOCAL_DATA="${CODEBIT_DATA_DIR:-/tmp/codebit-data}"
APP_DIR="${CODEBIT_APP_DIR:-/content/codebit}"
RUN_USER="${CODEBIT_RUN_USER:-codebit}"
RUN_HOME="/home/$RUN_USER"
BLENDER_MAJOR="${CODEBIT_BLENDER_MAJOR:-5.2}"

mkdir -p /opt/jdks /opt/dotnet "$ASSETS_DST" "$CACHE_DIR"

EXT="tar.gz"
if command -v zstd >/dev/null 2>&1; then
  EXT="tar.zst"
fi

tc_pack() {
  local src_dir="$1"
  local rel_path="$2"
  local base_name="$3"
  [ "$USE_DRIVE_CACHE" = "1" ] || return 0
  local dst_file="$CACHE_DIR/${base_name}.${EXT}"
  local tmp_local="/tmp/codebit-tc-$$-${base_name}.${EXT}"
  local tmp_drive="${dst_file}.tmp.$$"
  if command -v zstd >/dev/null 2>&1; then
    tar -C "$src_dir" -I "zstd -T0 -3" -cf "$tmp_local" "$rel_path"
  else
    tar -C "$src_dir" -czf "$tmp_local" "$rel_path"
  fi
  cp -f "$tmp_local" "$tmp_drive"
  mv -f "$tmp_drive" "$dst_file"
  rm -f "$tmp_local"
  echo "  [cache] Salvo no Drive: $(basename "$dst_file")"
}

tc_unpack() {
  local base_name="$1"
  local dst_dir="$2"
  [ "$USE_DRIVE_CACHE" = "1" ] || return 1
  local cand=""
  for ext in tar.zst tar.gz; do
    if [ -f "$CACHE_DIR/${base_name}.${ext}" ]; then
      cand="$CACHE_DIR/${base_name}.${ext}"
      break
    fi
  done
  [ -n "$cand" ] || return 1
  mkdir -p "$dst_dir"
  if [[ "$cand" == *.zst ]] && command -v zstd >/dev/null 2>&1; then
    tar -C "$dst_dir" -I "zstd -T0 -d" -xf "$cand"
  else
    tar -C "$dst_dir" -xzf "$cand"
  fi
  echo "  [cache] Restaurado do Drive: $(basename "$cand")"
  return 0
}

echo "=== [Toolchain 1/6] Dependências gráficas headless + Chromium (codebit_browser) ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  xvfb xauth \
  libgl1 libegl1 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 \
  libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgbm1 libgtk-3-0 \
  p7zip-full zip unzip xz-utils wget cabextract \
  python3-venv python3-pip >/dev/null

# Chromium para o Navegador interno do Codebit (MCP codebit_browser) em /opt/ms-playwright
export PLAYWRIGHT_BROWSERS_PATH="/opt/ms-playwright"
mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"
if ! ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* >/dev/null 2>&1 && ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  if tc_unpack "ms-playwright" /opt 2>/dev/null && ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* >/dev/null 2>&1; then
    true
  else
    echo "Instalando Chromium headless para codebit_browser..."
    if [ -d "$APP_DIR/node_modules/playwright-core" ]; then
      (cd "$APP_DIR" && PLAYWRIGHT_BROWSERS_PATH="$PLAYWRIGHT_BROWSERS_PATH" npx playwright install chromium >/dev/null 2>&1) || true
    fi
    if ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* >/dev/null 2>&1; then
      tc_pack /opt ms-playwright "ms-playwright" || true
    else
      apt-get install -y -qq chromium >/dev/null 2>&1 || \
        apt-get install -y -qq chromium-browser >/dev/null 2>&1 || \
        echo "[Aviso] Chromium não pôde ser instalado automaticamente."
    fi
  fi
fi
chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" 2>/dev/null || true

echo "=== [Toolchain 2/6] Assets de referência, Skills e cache TRELLIS.2 sm_120 ==="
if [ -d "$ASSETS_SRC" ]; then
  for item in Bodyref docs elden-ring tools; do
    if [ -e "$ASSETS_SRC/$item" ] && [ ! -L "$ASSETS_DST/$item" ]; then
      cp -ru "$ASSETS_SRC/$item" "$ASSETS_DST/" 2>/dev/null || true
    fi
  done
  if [ -d "$ASSETS_SRC/Smithbox" ]; then
    ln -sfn "$ASSETS_SRC/Smithbox" "$ASSETS_DST/Smithbox"
  fi
  if [ -d "$DRIVE_ROOT/generated-assets" ]; then
    ln -sfn "$DRIVE_ROOT/generated-assets" "$ASSETS_DST/generated"
  fi

  if [ -f "$ASSETS_SRC/codebit-cloud-assets.zip" ] && [ ! -f "$ASSETS_DST/.unpacked" ]; then
    echo "Descompactando codebit-cloud-assets.zip em $ASSETS_DST..."
    python3 - "$ASSETS_SRC/codebit-cloud-assets.zip" "$ASSETS_DST" <<'PY'
import sys, zipfile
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

  for pdir in "$ASSETS_SRC/blockbench-plugins" "$ASSETS_DST/blockbench-plugins"; do
    if [ -d "$pdir" ]; then
      mkdir -p "$RUN_HOME/.config/Blockbench/plugins"
      cp -ru "$pdir/." "$RUN_HOME/.config/Blockbench/plugins/" 2>/dev/null || true
    fi
  done

  for sdir in "$ASSETS_SRC/skills" "$ASSETS_DST/skills"; do
    if [ -d "$sdir" ]; then
      mkdir -p "$LOCAL_DATA/skills"
      cp -ru "$sdir/." "$LOCAL_DATA/skills/" 2>/dev/null || true
      chown -R "$RUN_USER:$RUN_USER" "$LOCAL_DATA/skills" 2>/dev/null || true
    fi
  done
fi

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
chown -R "$RUN_USER:$RUN_USER" "$ASSETS_DST" 2>/dev/null || true

echo "=== [Toolchain 3/6] Python venv (/opt/er-venv: yt-dlp, trimesh, soulstruct, opencv) ==="
PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
ER_VENV_KEY="er-venv-py${PY_VER}"
if [ ! -x /opt/er-venv/bin/pip ]; then
  if tc_unpack "$ER_VENV_KEY" /opt 2>/dev/null && [ -x /opt/er-venv/bin/pip ]; then
    true
  else
    rm -rf /opt/er-venv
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
    tc_pack /opt er-venv "$ER_VENV_KEY" || true
  fi
fi
ln -sf /opt/er-venv/bin/yt-dlp /usr/local/bin/yt-dlp 2>/dev/null || true

echo "=== [Toolchain 4/6] Blender ${BLENDER_MAJOR} Linux x64 + extensão Higgsfield ==="
BLENDER_KEY="blender-${BLENDER_MAJOR}"
if [ ! -x /opt/blender/blender ]; then
  if tc_unpack "$BLENDER_KEY" /opt 2>/dev/null && [ -x /opt/blender/blender ]; then
    true
  else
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
    tc_pack /opt blender "$BLENDER_KEY" || true
  fi
fi
ln -sf /opt/blender/blender /usr/local/bin/blender
echo "Blender: $(blender --version | head -n 1)"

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

echo "=== [Toolchain 5/6] Blockbench Linux x64 (xvfb-run) + MCP bridge ==="
if [ ! -x /opt/blockbench/blockbench ]; then
  if tc_unpack "blockbench" /opt 2>/dev/null && [ -x /opt/blockbench/blockbench ]; then
    true
  else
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
        tc_pack /opt blockbench "blockbench" || true
      fi
      rm -f /tmp/blockbench.AppImage
    else
      echo "[Aviso] Não foi possível resolver a URL mais recente do Blockbench AppImage."
    fi
  fi
fi

if [ -x /opt/blockbench/blockbench ]; then
  cat >/usr/local/bin/blockbench-headless <<'EOF'
#!/usr/bin/env bash
exec xvfb-run --auto-servernum --server-args="-screen 0 1280x1024x24" \
  /opt/blockbench/blockbench --no-sandbox --disable-gpu-sandbox "$@"
EOF
  chmod 755 /usr/local/bin/blockbench-headless
fi

if ! command -v mcp-remote >/dev/null 2>&1; then
  npm install -g --no-audit --no-fund mcp-remote >/dev/null 2>&1 || true
fi

echo "=== [Toolchain 6/6] Minecraft JDKs (25, 21, 17), .NET 9 e Wine ==="
JDKS_NEEDED=0
for jver in 25 21 17; do
  [ -x "/opt/jdks/jdk-${jver}/bin/java" ] || JDKS_NEEDED=1
done
if [ "$JDKS_NEEDED" -eq 1 ]; then
  if tc_unpack "jdks-25-21-17" /opt 2>/dev/null && [ -x /opt/jdks/jdk-25/bin/java ] && [ -x /opt/jdks/jdk-21/bin/java ] && [ -x /opt/jdks/jdk-17/bin/java ]; then
    true
  else
    install_jdk() {
      local ver="$1"
      local dest="/opt/jdks/jdk-${ver}"
      [ -x "$dest/bin/java" ] && return 0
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
    if [ -x /opt/jdks/jdk-25/bin/java ] && [ -x /opt/jdks/jdk-21/bin/java ] && [ -x /opt/jdks/jdk-17/bin/java ]; then
      tc_pack /opt jdks "jdks-25-21-17" || true
    fi
  fi
fi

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

if [ ! -x /opt/dotnet/dotnet ]; then
  if tc_unpack "dotnet-9" /opt 2>/dev/null && [ -x /opt/dotnet/dotnet ]; then
    true
  else
    curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh
    chmod +x /tmp/dotnet-install.sh
    /tmp/dotnet-install.sh --channel 9.0 --install-dir /opt/dotnet >/dev/null
    rm -f /tmp/dotnet-install.sh
    [ -x /opt/dotnet/dotnet ] && tc_pack /opt dotnet "dotnet-9" || true
  fi
fi
ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet

if ! command -v wine >/dev/null 2>&1; then
  apt-get install -y -qq wine64 wine >/dev/null 2>&1 || \
    apt-get install -y -qq wine >/dev/null 2>&1 || \
    echo "[Aviso] Wine não pôde ser instalado automaticamente via apt."
fi

chown -R "$RUN_USER:$RUN_USER" "$ASSETS_DST" "$RUN_HOME/.config" 2>/dev/null || true
chmod -R a+rX /opt/blender /opt/blockbench /opt/jdks /opt/dotnet /opt/er-venv /opt/ms-playwright 2>/dev/null || true
date -Iseconds >/tmp/codebit-toolchain.done
rm -f /tmp/codebit-toolchain.pid
echo "Toolchain 2A (all) pronta em $(date -Iseconds)!"
