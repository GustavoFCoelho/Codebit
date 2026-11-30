#!/usr/bin/env python3
"""Antes de o stop.sh derrubar o codebit-server: salva o trabalho em Git que só existe na VM.

Alterações sem commit e commits sem push morrem com o disco da VM. Este script pede ao
servidor (`server.prepareShutdown`) que cuide disso enquanto ele ainda está de pé:

  1. um agente faz o commit e o push, como se o usuário tivesse pedido;
  2. o que continuar pendente (ou quando nenhum agente puder atuar) vai, sem agente, para
     uma branch própria no remoto (`codebit-autosave/<branch>`); a branch de trabalho não
     é alterada.

O resultado de cada repositório é impresso e registrado no diário da VM. Nada aqui impede
o desligamento: sem servidor, sem token ou com erro, o stop.sh segue adiante.

Saída: 0 = nada pendente ou tudo salvo; 2 = algum repositório ficou sem salvar.
Só stdlib; roda como root.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone


def load_vm_env(path: str) -> None:
    """Valores gravados pelo bootstrap deste boot (o `sudo` do stop.sh zera o ambiente)."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                os.environ.setdefault(key.strip(), value.strip())
    except OSError:
        pass


STATE_DIR = os.environ.get("CODEBIT_STATE_DIR", "/tmp")
load_vm_env(os.environ.get("CODEBIT_VM_ENV", os.path.join(STATE_DIR, "codebit-vm.env")))

JOURNAL = os.environ.get("CODEBIT_VM_JOURNAL", os.path.join(STATE_DIR, "codebit-vm-journal.log"))
DATA_DIR = os.environ.get("CODEBIT_DATA_DIR", "/tmp/codebit-data")
TOKEN_FILE = os.environ.get("CODEBIT_SERVER_TOKEN_FILE", os.path.join(DATA_DIR, "server.token"))
BASE = os.environ.get(
    "CODEBIT_SERVER_BASE", "http://127.0.0.1:" + os.environ.get("CODEBIT_SERVER_PORT", "4789")
).rstrip("/")
LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


MAX_SEC = env_float("CODEBIT_GIT_SAVE_MAX_SEC", 480)
AGENT_SEC = env_float("CODEBIT_GIT_SAVE_AGENT_SEC", 0)


def journal(text: str) -> None:
    try:
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(JOURNAL, "a", encoding="utf-8") as f:
            f.write(f"{stamp} {text}\n")
    except OSError:
        pass


def clean(value: object) -> str:
    """Um valor em uma linha do diário: sem quebras nem aspas."""
    return " ".join(str(value or "").replace('"', "'").split())[:200]


def unavailable(reason: str, message: str) -> int:
    print(f"[git] {message}", flush=True)
    journal(f"git-save indisponivel motivo={reason}")
    return 0


def main() -> int:
    if os.environ.get("CODEBIT_GIT_SAVE", "1") == "0":
        print("[git] Salvamento do trabalho em Git desligado (CODEBIT_GIT_SAVE=0).", flush=True)
        return 0
    try:
        with open(TOKEN_FILE, "r", encoding="utf-8") as f:
            token = f.read().strip()
    except OSError:
        token = ""
    if not token:
        return unavailable("sem-token", "Servidor sem token local: trabalho em Git não conferido.")
    try:
        with LOCAL.open(BASE + "/api/health", timeout=5) as res:
            res.read()
    except (urllib.error.URLError, OSError):
        return unavailable("servidor-fora", "codebit-server fora do ar: trabalho em Git não conferido.")

    args: dict[str, float] = {"maxSec": MAX_SEC}
    if AGENT_SEC > 0:
        args["agentSec"] = AGENT_SEC
    req = urllib.request.Request(
        BASE + "/api/call",
        data=json.dumps({"method": "server.prepareShutdown", "args": args}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
        method="POST",
    )
    try:
        with LOCAL.open(req, timeout=MAX_SEC + 90) as res:
            body = json.loads(res.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode("utf-8", "replace"))
        except ValueError:
            body = {"ok": False, "error": f"HTTP {e.code}"}
    except (urllib.error.URLError, OSError, ValueError) as e:
        return unavailable("sem-resposta", f"O servidor não respondeu a tempo ({type(e).__name__}).")
    if not isinstance(body, dict) or not body.get("ok"):
        error = clean(body.get("error") if isinstance(body, dict) else "resposta inválida")
        # Um servidor de versão anterior não conhece o pedido: não é um problema da VM.
        return unavailable("recusado", f"O servidor não fez o salvamento: {error}")

    reports = (body.get("result") or {}).get("git") or []
    if not reports:
        print("[git] Nenhum repositório com trabalho não enviado.", flush=True)
        journal("git-save ok repositorios=0")
        return 0
    unsaved = 0
    for r in reports:
        name = clean(r.get("project"))
        branch = clean(r.get("branch")) or "HEAD"
        result = clean(r.get("result"))
        detail = clean(r.get("detail"))
        if result == "agente":
            line = f"{name} ({branch}): commit e push feitos por um agente ({clean(r.get('commit'))})."
            if detail:
                line += f" {detail}."
        elif result == "autosave":
            line = (
                f"{name} ({branch}): salvo na branch {clean(r.get('savedTo'))} ({clean(r.get('commit'))}); "
                f"a branch de trabalho não foi alterada." + (f" Motivo: {detail}." if detail else "")
            )
        else:
            unsaved += 1
            line = f"{name} ({branch}): NÃO foi salvo — {detail or 'motivo desconhecido'}."
        print(f"[git] {line}", flush=True)
        journal(
            f'git-save projeto="{name}" branch={branch} resultado={result} '
            f"arquivos={r.get('dirty', 0)} commits={r.get('unpushed', 0)}"
            + (f" salvo_em={clean(r.get('savedTo'))}" if r.get("savedTo") else "")
            + (f' detalhe="{detail}"' if detail else "")
        )
    return 2 if unsaved else 0


if __name__ == "__main__":
    sys.exit(main())
