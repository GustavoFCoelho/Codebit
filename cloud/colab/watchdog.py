#!/usr/bin/env python3
"""Codebit watchdog: decide o ciclo de vida da VM do Colab (roda como root, só stdlib).

Regra única de desligamento automático: a VM só é desligada depois de
CODEBIT_IDLE_MINUTES (padrão 60) sem nenhum agente atuando. Ter ou não um Codebit
Desktop/celular conectado não entra na conta.

Na dúvida a VM fica ligada: se o servidor está de pé mas não consegue informar a
atividade, o relógio de ociosidade não avança. Ele só corre sem confirmação quando o
próprio servidor está fora do ar (aí nenhum agente consegue atuar) e o watchdog não
consegue reerguê-lo.

A cada ciclo:
  1. garante que o keeper (que mantém a VM viva no Colab) está rodando e registra
     quando a VM fica sem proteção contra a ociosidade do Colab;
  2. garante que o codebit-server está de pé (reinicia se tiver morrido);
  3. lê do servidor se há agente atuando e atualiza o relógio de ociosidade;
  4. sincroniza o banco leve com o Google Drive e limpa scratch se o disco encher;
  5. registra tudo no diário da VM (copiado para o Drive pelo sync-drive.sh);
  6. aciona stop.sh quando a ociosidade passa do limite.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone


def env_int(name: str, default: int) -> int:
    try:
        return int(float(os.environ.get(name, "") or default))
    except ValueError:
        return default


def env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def load_vm_env(path: str) -> None:
    """Carrega as variáveis gravadas pelo bootstrap deste boot.

    O arquivo vale mais que o ambiente herdado: é nele que o bootstrap registra os valores
    finais (por exemplo o limite de ociosidade já ajustado), e um watchdog reerguido pelo
    keeper precisa enxergar exatamente os mesmos.
    """
    try:
        with open(path, "r", encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                os.environ[key.strip()] = value.strip()
    except OSError:
        pass


STATE_DIR = os.environ.get("CODEBIT_STATE_DIR", "/tmp")
load_vm_env(os.environ.get("CODEBIT_VM_ENV", os.path.join(STATE_DIR, "codebit-vm.env")))

APP_DIR = os.environ.get("CODEBIT_APP_DIR", "/content/codebit")
SCRIPTS_DIR = os.environ.get("CODEBIT_SCRIPTS_DIR", os.path.join(APP_DIR, "cloud", "colab"))
LOCAL_DATA = os.environ.get("CODEBIT_DATA_DIR", "/tmp/codebit-data")
SCRATCH_ROOT = os.environ.get("CODEBIT_SCRATCH_ROOT", "/tmp/codebit-scratch")
PORT = env_int("CODEBIT_SERVER_PORT", 4789)
SERVER_BASE = os.environ.get("CODEBIT_SERVER_BASE", f"http://127.0.0.1:{PORT}")
TICK_SEC = max(0.05, env_float("CODEBIT_WATCHDOG_TICK_SEC", 60))
SYNC_EVERY_SEC = max(0.05, env_float("CODEBIT_SYNC_EVERY_SEC", 300))
HEARTBEAT_EVERY_SEC = max(0.05, env_float("CODEBIT_HEARTBEAT_EVERY_SEC", 300))
KEEPER_STALE_SEC = max(5, env_int("CODEBIT_KEEPER_HEALTH_SEC", 150))
# Ciclos sem resposta antes de reerguer o servidor: poucos quando o processo morreu,
# mais quando ele ainda existe (pode estar só ocupado, com agentes trabalhando).
SERVER_DOWN_TICKS = max(1, env_int("CODEBIT_SERVER_DOWN_TICKS", 2))
SERVER_HUNG_TICKS = max(SERVER_DOWN_TICKS, env_int("CODEBIT_SERVER_HUNG_TICKS", 5))
MAX_TICKS = env_int("CODEBIT_WATCHDOG_MAX_TICKS", 0)

LAST_ACTIVITY_PATH = os.path.join(STATE_DIR, "codebit-last-activity")
JOURNAL_PATH = os.environ.get("CODEBIT_VM_JOURNAL", os.path.join(STATE_DIR, "codebit-vm-journal.log"))
STOP_FLAG = os.environ.get("CODEBIT_STOP_FLAG", os.path.join(STATE_DIR, "codebit-stopping"))
PID_PATH = os.environ.get("CODEBIT_WATCHDOG_PID_FILE", os.path.join(STATE_DIR, "codebit-watchdog.pid"))
KEEPER_PID_PATH = os.environ.get("CODEBIT_KEEPER_PID_FILE", os.path.join(STATE_DIR, "codebit-keeper.pid"))
KEEPER_STATUS_PATH = os.environ.get("CODEBIT_KEEPER_STATUS", os.path.join(STATE_DIR, "codebit-keeper.status"))
KEEPER_LOG = os.environ.get("CODEBIT_KEEPER_LOG", os.path.join(STATE_DIR, "codebit-keeper.log"))
SERVER_PID_PATH = os.path.join(STATE_DIR, "codebit-server.pid")
SERVER_START = os.environ.get("CODEBIT_SERVER_START", "/usr/local/bin/codebit-server-start")
SHELL_BIN = os.environ.get("CODEBIT_SHELL_BIN", "bash")
JOURNAL_MAX_LINES = 600


def now() -> float:
    return time.time()


def journal(event: str, **fields) -> None:
    """Uma linha por evento: ISO-UTC, evento e pares chave=valor."""
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    extra = " ".join(f"{k}={str(v).replace(' ', '_')}" for k, v in fields.items() if v != "")
    line = f"{stamp} {event}" + (f" {extra}" if extra else "")
    print(f"[watchdog] {line}", flush=True)
    try:
        with open(JOURNAL_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        with open(JOURNAL_PATH, "r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        if len(lines) > JOURNAL_MAX_LINES + 100:
            tmp = f"{JOURNAL_PATH}.tmp.{os.getpid()}"
            with open(tmp, "w", encoding="utf-8") as f:
                f.writelines(lines[-JOURNAL_MAX_LINES:])
            os.replace(tmp, JOURNAL_PATH)
    except OSError:
        pass


def pid_alive(pid: int) -> bool:
    if pid <= 1:
        return False
    if os.name == "nt":
        # No Windows (só nos testes) os.kill(pid, 0) encerraria o processo.
        import ctypes

        handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def read_pid(path: str) -> int:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return int(f.read().strip() or "0")
    except Exception:
        return 0


def read_json(path: str) -> dict:
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def spawn_detached(cmd: list[str], log_path: str) -> int:
    with open(log_path, "ab") as out:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            close_fds=True,
        )
    return proc.pid


def run_quiet(cmd: list[str], timeout: float) -> int:
    """Executa um auxiliar com limite de tempo; um Drive travado nunca prende o watchdog."""
    try:
        proc = subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, start_new_session=True, close_fds=True
        )
    except OSError:
        return 127
    try:
        return proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, 15)
        except Exception:
            proc.kill()
        return 124


# ---------------------------------------------------------------- keeper


def keeper_problem() -> str:
    """Vazio quando o keeper está saudável; senão, o motivo."""
    pid = read_pid(KEEPER_PID_PATH)
    if not pid_alive(pid):
        return "processo ausente"
    status = read_json(KEEPER_STATUS_PATH)
    if not status or int(status.get("pid") or 0) != pid:
        # Recém-iniciado: dá tempo de criar o kernel antes de considerar travado.
        try:
            young = now() - os.path.getmtime(KEEPER_PID_PATH) < KEEPER_STALE_SEC
        except OSError:
            young = False
        return "" if young else "sem status"
    age = now() - float(status.get("updatedAt") or 0)
    if age > KEEPER_STALE_SEC:
        return f"status parado há {int(age)}s"
    return ""


def restart_keeper(reason: str) -> None:
    script = os.path.join(SCRIPTS_DIR, "keeper.py")
    if not os.path.exists(script):
        journal("keeper-missing", script=script)
        return
    old = read_pid(KEEPER_PID_PATH)
    if pid_alive(old):
        try:
            os.kill(old, 15)
        except OSError:
            pass
        deadline = now() + 5
        while pid_alive(old) and now() < deadline:
            time.sleep(0.2)
        if pid_alive(old):
            try:
                os.kill(old, 9)
            except OSError:
                pass
    try:
        pid = spawn_detached([sys.executable, "-u", script], KEEPER_LOG)
        with open(KEEPER_PID_PATH, "w", encoding="utf-8") as f:
            f.write(str(pid))
        journal("keeper-restart", reason=reason, pid=pid)
    except Exception as exc:
        journal("keeper-restart-failed", reason=reason, error=type(exc).__name__)


# ---------------------------------------------------------------- servidor


def server_healthy() -> bool:
    try:
        with urllib.request.urlopen(f"{SERVER_BASE}/api/health", timeout=6) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def server_activity() -> dict | None:
    """Lê server.info. None = servidor sem resposta (não conta como atividade)."""
    try:
        with open(os.path.join(LOCAL_DATA, "server.token"), "r", encoding="utf-8") as f:
            token = f.read().strip()
    except OSError:
        return None
    if not token:
        return None
    req = urllib.request.Request(
        f"{SERVER_BASE}/api/call",
        data=json.dumps({"method": "server.info", "args": {}}).encode("utf-8"),
        method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
    except Exception:
        return None
    result = payload.get("result") if isinstance(payload, dict) else None
    if not isinstance(result, dict):
        return None
    try:
        active = int(result.get("activeTasks") or 0)
        waiting = int(result.get("waitingTasks") or 0)
        # Servidores antigos só informam activeTasks (que inclui quem aguarda o usuário).
        working = int(result["workingTasks"]) if "workingTasks" in result else active
        last_work = float(result.get("lastWorkAt") or 0) / 1000.0
    except (TypeError, ValueError):
        return None
    return {"working": working, "waiting": waiting, "lastWorkAt": last_work}


def restart_server(reason: str) -> None:
    if not os.path.exists(SERVER_START):
        journal("server-down", action="sem-script-de-reinicio")
        return
    old = read_pid(SERVER_PID_PATH)
    if pid_alive(old):
        try:
            os.kill(old, 15)
        except OSError:
            pass
        deadline = now() + 8
        while pid_alive(old) and now() < deadline:
            time.sleep(0.5)
        if pid_alive(old):
            try:
                os.kill(old, 9)
            except OSError:
                pass
    # Um servidor travado pode ter sobrado fora do pid-file e prenderia a porta.
    if os.name != "nt":
        run_quiet(["pkill", "-KILL", "-f", "dist/server/index.cjs"], 10)
    try:
        pid = spawn_detached([SHELL_BIN, SERVER_START], os.path.join(STATE_DIR, "codebit-server.log"))
        with open(SERVER_PID_PATH, "w", encoding="utf-8") as f:
            f.write(str(pid))
        journal("server-restart", reason=reason, pid=pid)
    except Exception as exc:
        journal("server-restart-failed", error=type(exc).__name__)


# ---------------------------------------------------------------- disco


def cleanup_scratch() -> None:
    if not os.path.isdir(SCRATCH_ROOT):
        return
    try:
        usage = shutil.disk_usage(SCRATCH_ROOT)
    except OSError:
        return
    pct = usage.used * 100 // max(1, usage.total)
    if pct < 80:
        return
    cutoff = now() - 30 * 60
    removed = 0
    try:
        entries = list(os.scandir(SCRATCH_ROOT))
    except OSError:
        return
    for entry in entries:
        try:
            if entry.is_dir(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                shutil.rmtree(entry.path, ignore_errors=True)
                removed += 1
        except OSError:
            continue
    journal("scratch-cleanup", disk_pct=pct, removed=removed)


# ---------------------------------------------------------------- relógio de ociosidade


def load_last_activity() -> float:
    try:
        with open(LAST_ACTIVITY_PATH, "r", encoding="utf-8") as f:
            value = float(f.read().strip())
    except Exception:
        return 0.0
    # Um relógio ajustado para trás não pode deixar a atividade "no futuro".
    return value if 0 < value <= now() else 0.0


def save_last_activity(value: float) -> None:
    tmp = f"{LAST_ACTIVITY_PATH}.tmp.{os.getpid()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(f"{value:.0f}")
        os.replace(tmp, LAST_ACTIVITY_PATH)
    except OSError:
        pass


def note_previous_session() -> None:
    """Registra se a VM anterior terminou sem desligamento ordenado.

    Sem um `stop-begin` depois do último `boot`, a VM não foi desligada pelo Codebit:
    foi recolhida pelo Colab (ociosidade, limite máximo de horas ou falta de créditos).
    """
    try:
        with open(JOURNAL_PATH, "r", encoding="utf-8", errors="replace") as f:
            lines = [l.strip() for l in f if l.strip()]
    except OSError:
        return
    last_boot = -1
    for i, line in enumerate(lines):
        if line.split(" ", 2)[1:2] == ["boot"]:
            last_boot = i
    if last_boot < 0:
        return
    tail = lines[last_boot:]
    if any(l.split(" ", 2)[1:2] == ["stop-begin"] for l in tail):
        return
    journal(
        "sessao-anterior-sem-desligamento",
        iniciada=tail[0].split(" ", 1)[0],
        ultimo_registro=tail[-1].split(" ", 1)[0],
    )


def main() -> int:
    try:
        idle_limit_min = float(os.environ.get("CODEBIT_IDLE_MINUTES", "") or 60)
    except ValueError:
        idle_limit_min = 60.0
    if len(sys.argv) > 1 and sys.argv[1].strip():
        try:
            idle_limit_min = float(sys.argv[1])
        except ValueError:
            pass
    idle_limit_min = max(0.0, idle_limit_min)
    idle_limit_sec = idle_limit_min * 60

    try:
        with open(PID_PATH, "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))
    except OSError:
        pass

    started = now()
    last_activity = load_last_activity()
    resumed = last_activity > 0
    if not resumed:
        last_activity = started
        save_last_activity(last_activity)
        note_previous_session()
        journal(
            "boot",
            host=os.uname().nodename if hasattr(os, "uname") else "",
            commit=os.environ.get("CODEBIT_BOOT_COMMIT", ""),
        )
    journal(
        "watchdog-start",
        idle_limit_min=f"{idle_limit_min:g}",
        resumed=int(resumed),
        pid=os.getpid(),
    )

    last_sync = started
    last_heartbeat = 0.0
    server_down = 0
    server_restarts = 0
    unknown_ticks = 0
    unprotected_ticks = 0
    ticks = 0
    snapshot = {"working": 0, "waiting": 0}
    prev_wall = started
    prev_mono = time.monotonic()

    while True:
        ticks += 1
        if os.path.exists(STOP_FLAG):
            journal("watchdog-exit", reason="stop-em-andamento")
            return 0

        try:
            # Um ajuste do relógio do sistema não pode virar "uma hora ociosa" de repente.
            wall, mono = now(), time.monotonic()
            jump = (wall - prev_wall) - (mono - prev_mono)
            prev_wall, prev_mono = wall, mono
            if abs(jump) > 30:
                last_activity = min(wall, last_activity + jump)
                save_last_activity(last_activity)
                journal("relogio-ajustado", segundos=int(jump))

            problem = keeper_problem()
            if problem:
                restart_keeper(problem)
            # Sem célula de vigília o Colab recolhe a VM em ~20 min. O watchdog não consegue
            # armá-la (precisa do token que só um cliente do Codebit traz), mas deixa escrito.
            keeper_now = read_json(KEEPER_STATUS_PATH)
            if keeper_now.get("state") == "desprotegida":
                unprotected_ticks += 1
                if unprotected_ticks == 2 or (unprotected_ticks > 2 and unprotected_ticks % 10 == 0):
                    journal(
                        "vm-desprotegida",
                        ciclos=unprotected_ticks,
                        pode_rearmar=int(bool(keeper_now.get("canRearm"))),
                        erro=str(keeper_now.get("lastError") or "")[:100],
                    )
            elif keeper_now.get("state") == "protegida":
                if unprotected_ticks >= 2:
                    journal("vm-protegida", celulas=keeper_now.get("cells", 0))
                unprotected_ticks = 0

            healthy = server_healthy()
            activity = server_activity() if healthy else None
            if healthy:
                server_down = 0
            else:
                server_down += 1
                gone = not pid_alive(read_pid(SERVER_PID_PATH))
                threshold = SERVER_DOWN_TICKS if gone else SERVER_HUNG_TICKS
                if server_down == threshold or (
                    server_down > threshold and (server_down - threshold) % 5 == 0
                ):
                    server_restarts += 1
                    restart_server("processo_ausente" if gone else "sem_resposta")

            if activity is not None:
                snapshot = {"working": activity["working"], "waiting": activity["waiting"]}
                candidate = last_activity
                if activity["working"] > 0:
                    candidate = now()
                elif activity["lastWorkAt"] > 0:
                    candidate = max(candidate, min(now(), activity["lastWorkAt"]))
                if candidate > last_activity:
                    last_activity = candidate
                    save_last_activity(last_activity)
                unknown_ticks = 0
            elif healthy:
                # Servidor respondendo, mas sem dizer se há agente atuando: na dúvida a VM
                # fica ligada (o desligamento manual continua funcionando).
                unknown_ticks += 1
                last_activity = now()
                save_last_activity(last_activity)
                if unknown_ticks == 1 or unknown_ticks % 30 == 0:
                    journal("atividade-desconhecida", ciclos=unknown_ticks)

            idle_sec = max(0.0, now() - last_activity)

            if now() - last_heartbeat >= HEARTBEAT_EVERY_SEC:
                last_heartbeat = now()
                keeper = read_json(KEEPER_STATUS_PATH)
                journal(
                    "heartbeat",
                    up_min=int((now() - started) / 60),
                    idle_min=int(idle_sec / 60),
                    limit_min=f"{idle_limit_min:g}",
                    working=snapshot["working"],
                    waiting=snapshot["waiting"],
                    server="ok" if healthy else "fora",
                    keeper=keeper.get("state") or "ausente",
                    celulas=f"{keeper.get('cells', 0)}/{keeper.get('cellsWanted', 0)}",
                    pode_rearmar=int(bool(keeper.get("canRearm"))),
                    keeper_erro=str(keeper.get("lastError") or "")[:80],
                )

            if now() - last_sync >= SYNC_EVERY_SEC:
                last_sync = now()
                rc = run_quiet([SHELL_BIN, os.path.join(SCRIPTS_DIR, "sync-drive.sh")], 300)
                if rc != 0:
                    journal("sync-drive-failed", code=rc)
                cleanup_scratch()

            if idle_limit_sec > 0 and idle_sec >= idle_limit_sec:
                journal(
                    "idle-stop",
                    idle_min=int(idle_sec / 60),
                    limit_min=f"{idle_limit_min:g}",
                    waiting=snapshot["waiting"],
                )
                # A marca impede o keeper de ressuscitar este watchdog durante o desligamento.
                try:
                    with open(STOP_FLAG, "w", encoding="utf-8") as f:
                        f.write("idle\n")
                except OSError:
                    pass
                try:
                    subprocess.Popen(
                        [SHELL_BIN, os.path.join(SCRIPTS_DIR, "stop.sh"), "idle"],
                        stdin=subprocess.DEVNULL,
                        start_new_session=True,
                        close_fds=True,
                    )
                except Exception as exc:
                    journal("idle-stop-failed", error=type(exc).__name__)
                    try:
                        os.remove(STOP_FLAG)
                    except OSError:
                        pass
                    time.sleep(TICK_SEC)
                    continue
                return 0
        except Exception as exc:  # o laço nunca pode morrer por um erro pontual
            journal("watchdog-error", error=f"{type(exc).__name__}:{str(exc)[:120]}")

        if MAX_TICKS > 0 and ticks >= MAX_TICKS:
            return 0
        time.sleep(TICK_SEC)


if __name__ == "__main__":
    sys.exit(main())
