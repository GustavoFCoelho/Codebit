"""Summarize observed local runs, with system-wide sampled memory peaks."""
import csv
import json
import urllib.request
from pathlib import Path

root = Path(__file__).parent
with urllib.request.urlopen("http://127.0.0.1:8188/history", timeout=10) as response:
    history = json.load(response)
(root / "history.json").write_text(json.dumps(history, indent=2), encoding="utf-8")
metrics_path = root / "metrics.csv"
monitor_start = metrics_path.stat().st_birthtime
with metrics_path.open(encoding="utf-8", newline="") as source:
    samples = list(csv.DictReader(source))
runs = []
for prompt_id, entry in history.items():
    if entry["status"]["status_str"] != "success":
        continue
    events = {kind: data for kind, data in entry["status"]["messages"]}
    if "execution_success" not in events:
        continue
    start = events["execution_start"]["timestamp"] / 1000
    end = events["execution_success"]["timestamp"] / 1000
    graph = entry["prompt"][2]
    conditioning = next(n for n in graph.values() if n["class_type"] == "MiniMaxH3ImageConditioning")
    model = next(n for n in graph.values() if n["class_type"] == "UnetLoaderGGUF")
    run_samples = [s for s in samples if start <= monitor_start + float(s["elapsed_s"]) <= end]
    runs.append({
        "prompt_id": prompt_id, "width": conditioning["inputs"]["width"],
        "height": conditioning["inputs"]["height"], "seconds": round(end-start, 3),
        "started_utc_ms": round(start*1000), "ended_utc_ms": round(end*1000),
        "model": model["inputs"]["unet_name"],
        "ram_used_peak_gib_system": max(float(s["ram_used_gib"]) for s in run_samples),
        "ram_available_min_gib_system": min(float(s["ram_available_gib"]) for s in run_samples),
        "gpu_used_peak_mib_system": max(int(s["gpu_used_mib"]) for s in run_samples),
        "samples": len(run_samples),
        "outputs": entry["outputs"],
    })
report = {"sample_interval_seconds": 5, "note": "Memory includes all applications; sampling can miss short peaks. Durations include model loading and VAE decoding.", "runs": runs}
(root / "results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report, indent=2))
