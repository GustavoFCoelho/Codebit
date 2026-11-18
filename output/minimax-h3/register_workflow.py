"""Register the requested local workflow without touching other task fields."""
import json
import os
import sqlite3
from pathlib import Path

task_id = "81a1be06-7f27-4689-90d7-70ebceb501da"
workflow = json.loads(Path(r"D:\AI\ComfyUI\minimax-h3-q3.codebit.json").read_text(encoding="utf-8"))
db = sqlite3.connect(Path(os.environ["APPDATA"]) / "Codebit" / "codebit.sqlite", timeout=15)
db.execute("BEGIN IMMEDIATE")
try:
    task = json.loads(db.execute("SELECT data FROM records WHERE kind='task' AND id=?", (task_id,)).fetchone()[0])
    settings = json.loads(db.execute("SELECT data FROM records WHERE kind='settings' AND id='main'").fetchone()[0])
    if task["cwd"].lower() != r"D:\Git\Codebit".lower():
        raise RuntimeError("Task workspace changed")
    backup = Path(__file__).with_name("previous-image-selection.json")
    if not backup.exists():
        backup.write_text(json.dumps({"taskId": task_id, "images": task["images"], "workflowIds": [w["id"] for w in settings.get("workflows", [])]}, indent=2), encoding="utf-8")
    workflows = [w for w in settings.get("workflows", []) if w["id"] != workflow["id"]] + [workflow]
    images = dict(task["images"], provider="comfyui", model="MiniMax-H3-Image-Pruned-Q3_K_M.gguf", workflow=workflow["id"], size="1024x1024", seed=42, outputFormat="png", background="opaque")
    images.pop("inputImage", None)
    db.execute("UPDATE records SET data=json_set(data,'$.workflows',json(?)) WHERE kind='settings' AND id='main'", (json.dumps(workflows),))
    db.execute("UPDATE records SET data=json_set(data,'$.images',json(?)) WHERE kind='task' AND id=?", (json.dumps(images), task_id))
    db.commit()
    print(json.dumps({"taskId": task_id, "images": images, "workflows": len(workflows)}))
except BaseException:
    db.rollback()
    raise
finally:
    db.close()
