"""Exercise native/standard GGUF routing without allocating another large model."""
import ast
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

source = Path(r"D:\AI\ComfyUI\custom_nodes\ComfyUI-GGUF\loader.py").read_text(encoding="utf-8")
tree = ast.parse(source)
loader = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "gguf_clip_loader")
code = compile(ast.Module(body=[loader], type_ignores=[]), "loader.py", "exec")

def context(arch, state, vision):
    env = dict(
        gguf_sd_loader=Mock(return_value=(state, {"arch_str": arch})),
        gguf_mmproj_loader=Mock(return_value=vision),
        sd_map_replace=Mock(side_effect=lambda sd, mapping: dict(sd)),
        dequantize_tensor=Mock(return_value="fp16-embedding"),
        torch=SimpleNamespace(float16="float16"), logging=logging, LLAMA_SD_MAP={},
    )
    exec(code, env)
    return env

native = {
    "model.embed_tokens.weight": object(),
    "model.layers.49.self_attn.q_proj.weight": object(),
    "visual.deepstack_merger_list.0.norm.weight": object(),
    "visual.patch_embed.proj.weight": object(),
}
env = context("qwen3vl", dict(native), {})
out = env["gguf_clip_loader"]("native.gguf")
assert set(out) == set(native), "Native tensor names must not be rewritten"
assert out["model.layers.49.self_attn.q_proj.weight"] is native["model.layers.49.self_attn.q_proj.weight"]
assert out["visual.patch_embed.proj.weight"] is native["visual.patch_embed.proj.weight"]
assert out["model.embed_tokens.weight"] == "fp16-embedding"
env["gguf_mmproj_loader"].assert_not_called()
env["sd_map_replace"].assert_not_called()

env = context("qwen3vl", {"blk.0.attn_q.weight": object()}, {"visual.patch_embed.proj.weight": "vision"})
out = env["gguf_clip_loader"]("standard.gguf")
assert out["model.visual.patch_embed.proj.weight"] == "vision"
env["gguf_mmproj_loader"].assert_called_once()
env["dequantize_tensor"].assert_not_called()

env = context("qwen3vl", {"model.layers.49.self_attn.q_proj.weight": object()}, {})
try:
    env["gguf_clip_loader"]("missing-vision.gguf")
    raise AssertionError("Missing vision weights must still be rejected")
except ValueError as error:
    assert "requires a matching mmproj" in str(error)

env = context("qwen2vl", {"blk.0.attn_q.weight": object()}, {"visual.patch_embed.proj.weight": "qwen2-vision"})
out = env["gguf_clip_loader"]("qwen2.gguf")
assert out["visual.patch_embed.proj.weight"] == "qwen2-vision"
env["gguf_mmproj_loader"].assert_called_once()
print("PASS: native MiniMax preserves weights; standard Qwen3/Qwen2 routes and missing-vision error remain intact.")
