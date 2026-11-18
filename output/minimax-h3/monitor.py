"""Record local memory usage and ComfyUI execution timestamps; no credentials."""
import csv
import json
import subprocess
import time
import urllib.request
from pathlib import Path
import psutil

root = Path(__file__).parent
start = time.monotonic()
with (root / "metrics.csv").open("w", newline="", encoding="utf-8") as output:
    writer = csv.writer(output)
    writer.writerow(["elapsed_s", "ram_used_gib", "ram_available_gib", "gpu_used_mib", "gpu_util_percent"])
    while time.monotonic() - start < 3600 and not (root / "stop-monitor").exists():
        mem = psutil.virtual_memory()
        result = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,utilization.gpu", "--format=csv,noheader,nounits"], capture_output=True, text=True, creationflags=subprocess.CREATE_NO_WINDOW)
        gpu = result.stdout.strip().split(",") if result.returncode == 0 else ["", ""]
        writer.writerow([round(time.monotonic()-start, 1), round(mem.used/1024**3, 2), round(mem.available/1024**3, 2), *[x.strip() for x in gpu]])
        output.flush()
        try:
            with urllib.request.urlopen("http://127.0.0.1:8188/history", timeout=3) as response:
                history = json.load(response)
            (root / "history.json").write_text(json.dumps(history, indent=2), encoding="utf-8")
        except (OSError, TimeoutError):
            pass
        time.sleep(5)
