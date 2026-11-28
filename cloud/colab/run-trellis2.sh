#!/usr/bin/env bash
set -euo pipefail

# Runner local gratuito de geração 3D PBR usando Microsoft TRELLIS.2-4B na RTX PRO 6000 (96 GB).
# Instala sob demanda no SSD efêmero (/opt/trellis2) e baixa os pesos para /tmp/hf-cache
# (ZERO bytes ocupados no Google Drive).
#
# Uso:
#   run-trellis2.sh <imagem_entrada.png> <saida.glb> [--faces 250000] [--tex 2048] [--preview video.mp4]

if [ "$#" -lt 2 ]; then
  echo "Uso: $0 <imagem_entrada.png> <saida.glb> [--faces 250000] [--tex 2048] [--preview out.mp4]" >&2
  exit 1
fi

INPUT_IMG="$(realpath "$1")"
OUTPUT_GLB="$2"
shift 2

FACES="250000"
TEX_SIZE="2048"
PREVIEW_MP4=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --faces) FACES="$2"; shift 2 ;;
    --tex) TEX_SIZE="$2"; shift 2 ;;
    --preview) PREVIEW_MP4="$2"; shift 2 ;;
    *) echo "Argumento desconhecido: $1" >&2; exit 1 ;;
  esac
done

TRELLIS_DIR="${CODEBIT_TRELLIS_DIR:-/tmp/codebit-trellis2}"
TRELLIS_VENV="${CODEBIT_TRELLIS_VENV:-/tmp/codebit-trellis2-venv}"
ASSETS_DIR="${CODEBIT_ASSETS_DIR:-/content/assets}"
export HF_HOME="${HF_HOME:-/tmp/hf-cache}"
export TORCH_HOME="${TORCH_HOME:-/tmp/torch-cache}"
export PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True"
export OPENCV_IO_ENABLE_OPENEXR="1"

mkdir -p "$HF_HOME" "$TORCH_HOME" "$(dirname "$OUTPUT_GLB")"

# Detecta arquitetura CUDA real (sm_120 na G4 Blackwell, sm_89 na L4, sm_80 na A100, sm_75 na T4)
GPU_INFO="$(python3 - <<'PY' 2>/dev/null || echo "none|0|CPU"
import torch
if not torch.cuda.is_available():
    print("none|0|CPU")
else:
    maj, min_ = torch.cuda.get_device_capability(0)
    props = torch.cuda.get_device_properties(0)
    vram_gb = int(props.total_memory / (1024 ** 3))
    print(f"sm_{maj}{min_}|{vram_gb}|{props.name}")
PY
)"
IFS='|' read -r SM_ARCH VRAM_GB GPU_NAME <<<"$GPU_INFO"
echo "[TRELLIS.2] GPU detectada: ${GPU_NAME} (${SM_ARCH}, ${VRAM_GB} GB VRAM)"
if [ "$SM_ARCH" = "none" ]; then
  echo "[TRELLIS.2] ERRO: TRELLIS.2-4B exige GPU NVIDIA com CUDA (>=22 GB VRAM: G4, A100 ou L4). Esta VM está em modo CPU." >&2
  exit 1
fi
if [ "${VRAM_GB:-0}" -lt 20 ]; then
  echo "[TRELLIS.2] Aviso: GPU com ${VRAM_GB} GB VRAM detectada (${GPU_NAME}). TRELLIS.2-4B recomenda >=22 GB VRAM (G4, A100 ou L4) e pode faltar memória nesta GPU." >&2
fi

if [ ! -d "$TRELLIS_DIR/.git" ]; then
  echo "[TRELLIS.2] Primeira execução: clonando microsoft/TRELLIS.2 no SSD efêmero ($TRELLIS_DIR)..."
  git clone --depth 1 --recursive https://github.com/microsoft/TRELLIS.2.git "$TRELLIS_DIR"
fi

if [ ! -x "$TRELLIS_VENV/bin/pip" ]; then
  rm -rf "$TRELLIS_VENV"
  echo "[TRELLIS.2] Criando ambiente Python/CUDA (reaproveitando PyTorch nativo do Colab) em $TRELLIS_VENV..."
  if ! python3 -m venv --system-site-packages "$TRELLIS_VENV" 2>/dev/null; then
    rm -rf "$TRELLIS_VENV"
    python3 -m venv --system-site-packages --without-pip "$TRELLIS_VENV"
    curl -fsSL https://bootstrap.pypa.io/get-pip.py -o /tmp/get-pip-trellis.py
    "$TRELLIS_VENV/bin/python" /tmp/get-pip-trellis.py -q
    rm -f /tmp/get-pip-trellis.py
  fi
  "$TRELLIS_VENV/bin/pip" install -q --upgrade pip
  if [ -f "$TRELLIS_DIR/requirements.txt" ]; then
    "$TRELLIS_VENV/bin/pip" install -q -r "$TRELLIS_DIR/requirements.txt" || true
  fi
  # Reaproveita wheels pré-compilados SOMENTE quando batem com a arquitetura CUDA desta GPU (ex.: sm_120 na G4)
  WHEEL_DIR=""
  SM_NODOT="${SM_ARCH//_/}"
  for cand in \
    "$ASSETS_DIR/trellis2-${SM_NODOT}/wheels" \
    "$ASSETS_DIR/trellis2-${SM_NODOT}/trellis2-${SM_NODOT}/wheels" \
    "/tmp/codebit-deliverables/trellis2-${SM_NODOT}/wheels" \
    "${CODEBIT_DRIVE_ROOT:-/content/drive/MyDrive/CodebitCloud}/cache/trellis2-${SM_NODOT}/wheels"; do
    if [ -d "$cand" ] && ls "$cand"/*.whl >/dev/null 2>&1; then
      WHEEL_DIR="$cand"
      break
    fi
  done
  if [ -n "$WHEEL_DIR" ]; then
    echo "[TRELLIS.2] Instalando wheels pré-compilados ${SM_ARCH} de $WHEEL_DIR (modo rápido)..."
    "$TRELLIS_VENV/bin/pip" install -q --no-deps --force-reinstall "$WHEEL_DIR"/*.whl
    "$TRELLIS_VENV/bin/pip" install -q imageio imageio-ffmpeg easydict rembg onnxruntime trimesh xatlas pyvista pymeshfix igraph transformers huggingface_hub || true
  elif [ -f "$TRELLIS_DIR/setup.sh" ]; then
    echo "[TRELLIS.2] Sem wheels pré-compilados para ${SM_ARCH}; compilando extensões CUDA via setup.sh..."
    (cd "$TRELLIS_DIR" && PATH="$TRELLIS_VENV/bin:$PATH" bash setup.sh --basic --xformers --flash-attn --diffoctreerast --spconv --mipgaussian --kaolin --nvdiffrast) || true
  fi
fi

if [ -z "${HF_TOKEN:-}" ] && [ -z "${HUGGING_FACE_HUB_TOKEN:-}" ]; then
  echo "[TRELLIS.2] Aviso: HF_TOKEN não definido. O backbone facebook/dinov3-vitl16-pretrain-lvd1689m exige licença aceita + HF_TOKEN em Configurações -> Secrets." >&2
fi

echo "[TRELLIS.2] Gerando malha 3D PBR a partir de $INPUT_IMG -> $OUTPUT_GLB (faces=$FACES, tex=${TEX_SIZE}px)..."
PYTHONPATH="$TRELLIS_DIR:${PYTHONPATH:-}" "$TRELLIS_VENV/bin/python" - "$INPUT_IMG" "$OUTPUT_GLB" "$FACES" "$TEX_SIZE" "$PREVIEW_MP4" <<'PY'
import os, sys, time
from pathlib import Path
from PIL import Image
import torch

inp, out_glb, faces, tex_size, preview_mp4 = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
t0 = time.time()

from trellis2.pipelines import Trellis2ImageTo3DPipeline
import o_voxel

pipe = Trellis2ImageTo3DPipeline.from_pretrained("microsoft/TRELLIS.2-4B")
pipe.cuda()

image = Image.open(inp)
mesh = pipe.run(image)[0]
mesh.simplify(16777216)

glb = o_voxel.postprocess.to_glb(
    vertices=mesh.vertices,
    faces=mesh.faces,
    attr_volume=mesh.attrs,
    coords=mesh.coords,
    attr_layout=mesh.layout,
    voxel_size=mesh.voxel_size,
    aabb=[[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]],
    decimation_target=faces,
    texture_size=tex_size,
    remesh=True,
    remesh_band=1,
    remesh_project=0,
    verbose=True,
)
Path(out_glb).parent.mkdir(parents=True, exist_ok=True)
glb.export(out_glb, extension_webp=True)
print(f"[TRELLIS.2] GLB PBR salvo em {out_glb} ({Path(out_glb).stat().st_size} bytes) em {time.time()-t0:.1f}s")

if preview_mp4:
    import cv2, imageio
    from trellis2.utils import render_utils
    from trellis2.renderers import EnvMap
    hdri = Path(os.environ.get("CODEBIT_TRELLIS_DIR", "/opt/trellis2")) / "assets/hdri/forest.exr"
    if hdri.is_file():
        envmap = EnvMap(torch.tensor(
            cv2.cvtColor(cv2.imread(str(hdri), cv2.IMREAD_UNCHANGED), cv2.COLOR_BGR2RGB),
            dtype=torch.float32,
            device="cuda",
        ))
        frames = render_utils.make_pbr_vis_frames(render_utils.render_video(mesh, envmap=envmap))
        imageio.mimsave(preview_mp4, frames, fps=15)
        print(f"[TRELLIS.2] Turntable salvo em {preview_mp4}")
PY
