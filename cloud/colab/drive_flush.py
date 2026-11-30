#!/usr/bin/env python3
"""Espera o rclone terminar de enviar ao Google Drive o que ainda está só no disco da VM.

A montagem do Drive usa cache de escrita: copiar um arquivo para a pasta do Drive termina
assim que ele cai no cache local, e o envio de verdade acontece depois, em segundo plano.
Desmontar não espera esse envio, e o que não subiu morre com a VM. Por isso o stop.sh chama
este script antes de desmontar e liberar a VM (só stdlib, roda como root).

Como ele sabe o que falta:
  1. pela fila de envio do próprio rclone (controle remoto local, `vfs/stats`), quando a
     montagem foi feita com `--rc`;
  2. pelos metadados do cache (`vfsMeta/**`, campo "Dirty"), que existem em qualquer
     montagem. É a única fonte quando a VM foi montada por um cliente antigo, sem `--rc`.

Ele desiste, avisando, se passar do tempo máximo ou se o envio ficar parado: uma VM presa
esperando um envio que não anda só gasta Compute Units.

Saída: 0 = nada pendente; 2 = desistiu com arquivos ainda por enviar.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


STATE_DIR = os.environ.get("CODEBIT_STATE_DIR", "/tmp")
JOURNAL = os.environ.get("CODEBIT_VM_JOURNAL", os.path.join(STATE_DIR, "codebit-vm-journal.log"))
RC_URL = os.environ.get("CODEBIT_RCLONE_RC", "http://127.0.0.1:5572").rstrip("/")
CACHE_DIR = os.environ.get("CODEBIT_RCLONE_CACHE", "/root/.cache/rclone")
MAX_SEC = env_float("CODEBIT_DRIVE_FLUSH_MAX_SEC", 900)
STALL_SEC = env_float("CODEBIT_DRIVE_FLUSH_STALL_SEC", 180)
POLL_SEC = max(0.05, env_float("CODEBIT_DRIVE_FLUSH_POLL_SEC", 2))
NET_DEV = os.environ.get("CODEBIT_PROC_NET_DEV", "/proc/net/dev")
# Envio em andamento conta como progresso quando a VM mandou pelo menos isto pela rede.
PROGRESS_BYTES = 1024 * 1024


# O controle remoto do rclone é local: nunca passa por proxy configurado no sistema.
LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def journal(text: str) -> None:
    try:
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(JOURNAL, "a", encoding="utf-8") as f:
            f.write(f"{stamp} {text}\n")
    except OSError:
        pass


def rc_pending() -> tuple[int, int] | None:
    """(arquivos, bytes) na fila de envio do rclone; None se o controle remoto não responde."""
    try:
        req = urllib.request.Request(
            RC_URL + "/vfs/queue",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with LOCAL.open(req, timeout=5) as res:
            queue = json.loads(res.read().decode("utf-8", "replace")).get("queue")
    except (urllib.error.URLError, OSError, ValueError):
        return None
    if not isinstance(queue, list):
        return None
    size = 0
    for item in queue:
        if isinstance(item, dict) and isinstance(item.get("size"), (int, float)):
            size += max(0, int(item["size"]))
    return len(queue), size


def cache_pending() -> tuple[int, int] | None:
    """(arquivos, bytes) marcados como não enviados no cache; None se não há cache do rclone."""
    root = os.path.join(CACHE_DIR, "vfsMeta")
    if not os.path.isdir(root):
        return None
    count = size = 0
    for base, _dirs, files in os.walk(root):
        for name in files:
            try:
                with open(os.path.join(base, name), "r", encoding="utf-8") as f:
                    meta = json.load(f)
            except (OSError, ValueError):
                continue
            if isinstance(meta, dict) and meta.get("Dirty") is True:
                count += 1
                if isinstance(meta.get("Size"), (int, float)):
                    size += max(0, int(meta["Size"]))
    return count, size


def pending(use_rc: bool) -> tuple[int, int] | None:
    """O maior dos dois retratos: um arquivo só deixa de contar quando ambos o dão como enviado.

    None = o rclone não está (mais) lá: sem fila para consultar e sem cache para ler.
    """
    rc = rc_pending() if use_rc else None
    if use_rc and rc is None:
        return None
    found = [p for p in (rc, cache_pending()) if p is not None]
    if not found:
        return None
    return max(found)


def net_sent() -> int | None:
    """Bytes que a VM já enviou pela rede (fora o loopback); None onde não há /proc."""
    try:
        total = 0
        with open(NET_DEV, "r", encoding="utf-8") as f:
            for line in f.readlines()[2:]:
                name, _, rest = line.partition(":")
                if name.strip() == "lo":
                    continue
                fields = rest.split()
                if len(fields) >= 9:
                    total += int(fields[8])
        return total
    except (OSError, ValueError):
        return None


def human(size: int) -> str:
    if size >= 1024**3:
        return f"{size / 1024**3:.1f} GB"
    if size >= 1024**2:
        return f"{size / 1024**2:.0f} MB"
    return f"{max(1, size // 1024)} KB"


def main() -> int:
    # Decidido uma vez: uma montagem sem `--rc` não passa a ter controle remoto depois, e
    # uma que tinha e parou de responder significa que o rclone morreu.
    use_rc = rc_pending() is not None
    first = pending(use_rc)
    if first is None:
        print("[drive] Sem montagem do rclone nesta VM: nada a esperar.", flush=True)
        return 0
    started = time.monotonic()
    last_progress = started
    last_report = 0.0
    best = first
    sent_mark = net_sent()
    clean_checks = 0
    current = first
    while True:
        now = time.monotonic()
        if current[0] == 0:
            # Duas leituras seguidas: um arquivo recém-fechado leva um instante para entrar na fila.
            clean_checks += 1
            if clean_checks >= 2:
                waited = now - started
                if first[0]:
                    print(f"[drive] Envio ao Google Drive concluído em {waited:.0f}s.", flush=True)
                else:
                    print("[drive] Nada pendente de envio ao Google Drive.", flush=True)
                journal(f"drive-flush ok arquivos={first[0]} bytes={first[1]} espera_s={waited:.0f}")
                return 0
        else:
            clean_checks = 0
            if current < best:
                best = current
                last_progress = now
            sent = net_sent()
            if sent is not None and sent_mark is not None and sent - sent_mark >= PROGRESS_BYTES:
                sent_mark = sent
                last_progress = now
            if now - last_report >= 10:
                last_report = now
                print(
                    f"[drive] Enviando ao Google Drive: falta(m) {current[0]} arquivo(s), {human(current[1])}…",
                    flush=True,
                )
            reason = ""
            if now - started >= MAX_SEC:
                reason = "tempo-maximo"
            elif now - last_progress >= STALL_SEC:
                reason = "sem-progresso"
            if reason:
                print(
                    f"[drive] Aviso: {current[0]} arquivo(s) ({human(current[1])}) não terminaram de subir "
                    f"para o Google Drive ({'tempo máximo atingido' if reason == 'tempo-maximo' else 'envio parado'}).",
                    flush=True,
                )
                journal(
                    f"drive-flush incompleto pendentes={current[0]} bytes={current[1]} "
                    f"motivo={reason} espera_s={now - started:.0f}"
                )
                return 2
        time.sleep(POLL_SEC)
        nxt = pending(use_rc)
        # O rclone sumiu no meio da espera (morto ou desmontado): não há mais o que aguardar.
        if nxt is None:
            print("[drive] Aviso: o rclone parou de responder durante a espera.", flush=True)
            journal(f"drive-flush incompleto pendentes={current[0]} bytes={current[1]} motivo=rclone-ausente")
            return 2 if current[0] else 0
        current = nxt


if __name__ == "__main__":
    sys.exit(main())
