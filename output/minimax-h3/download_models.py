"""Download the three pinned MiniMax test components and verify SHA-256."""
import hashlib
import json
import os
import time
from pathlib import Path

os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
os.environ["HF_XET_CHUNK_CACHE_SIZE_BYTES"] = "0"
from huggingface_hub import hf_hub_download

root = Path(r"D:\AI\ComfyUI\models")
specs = [
    ("Abiray/MiniMax-H3-Image-GGUF", "fec7ec774db49d0c785bdc2174a488576b7396dd", "MiniMax-H3-Image-Pruned-Q3_K_M.gguf", "diffusion_models", 8911771264, "1668e1527eec0eebe69a1ccb944c48450633664d30aa6e60b6096025d74e4f09"),
    ("Abiray/Qwen3-VL-32B-Instruct-GGUF", "9ab1551f6c7e2b9dcfd791c03179696001d1ebfa", "Qwen3vl_32b_h3-Q3_K_M.gguf", "text_encoders", 12001428448, "fd0fb6dc05fa0a9c22082b64b69ec3bac27dfac617633250b61c771f40ce8499"),
    ("Comfy-Org/MiniMax-H3-Image", "0bb149f51e3156ed4b90dd45d5620346bfe1df8f", "vae/minimax_h3_image_vae_fp16.safetensors", "", 1168505312, "d80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af"),
]
manifest = []
for repo, revision, filename, folder, size, checksum in specs:
    start = time.monotonic()
    print(f"Downloading {filename} ({size / 1e9:.2f} GB)", flush=True)
    dest = Path(hf_hub_download(repo, filename, revision=revision, local_dir=root / folder, token=False))
    print(f"Verifying {dest.name}", flush=True)
    digest = hashlib.sha256()
    with dest.open("rb") as source:
        for chunk in iter(lambda: source.read(16 * 1024 * 1024), b""):
            digest.update(chunk)
    if dest.stat().st_size != size or digest.hexdigest() != checksum:
        raise RuntimeError(f"Size or SHA-256 mismatch: {dest.name}")
    manifest.append(dict(repo=repo, revision=revision, filename=filename, path=str(dest), bytes=size, sha256=checksum))
    Path(__file__).with_name("model-manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Verified {dest.name} in {time.monotonic() - start:.1f}s", flush=True)
