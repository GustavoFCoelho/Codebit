"""Check the local workflow against the running server without queuing an image."""
import json
import urllib.request
from pathlib import Path

workflow = json.loads(Path(r"D:\AI\ComfyUI\minimax-h3-q3.codebit.json").read_text(encoding="utf-8"))
with urllib.request.urlopen("http://127.0.0.1:8188/object_info", timeout=15) as response:
    info = json.load(response)
graph = workflow["graph"]
for node_id, node in graph.items():
    schema = info[node["class_type"]]
    required = schema["input"].get("required", {})
    assert set(required) <= set(node["inputs"]), (node_id, "missing required input")
    definitions = {**required, **schema["input"].get("optional", {})}
    for key, value in node["inputs"].items():
        if isinstance(value, list):
            target, slot = value
            source = info[graph[target]["class_type"]]
            assert 0 <= slot < len(source["output"]), (node_id, key, "invalid output")
            assert source["output"][slot] == definitions[key][0], (node_id, key, "type mismatch")
        elif isinstance(definitions[key][0], list):
            assert value in definitions[key][0], (node_id, key, "choice or model missing", value)
    print("Validated", node_id, node["class_type"])
for binding in workflow["bindings"].values():
    target = graph
    for key in binding.split("."):
        target = target[key]
manifest = json.loads(Path(__file__).with_name("model-manifest.json").read_text())
assert len(manifest) == 3, "Downloads not fully verified"
for item in manifest:
    assert Path(item["path"]).stat().st_size == item["bytes"]
print("Workflow inputs, model files, links and bindings validated.")
