#!/usr/bin/env python3
"""Codebit keeper: mantém a VM do Colab viva sem depender de PC/celular conectado.

O que o Colab conta como atividade, medido em VMs T4 reais (nov/2026). A VM foi
recolhida ~21 min depois do último cliente desconectar do túnel em TODOS estes casos:
  - kernel ocioso (o estado em que o bootstrap deixava a VM);
  - ping HTTP `/tun/m/<endpoint>/keep-alive/` a cada 60 s (responde 200 e não conta);
  - kernel em execução contínua iniciada por conexão LOCAL, de dentro da VM;
  - execução longa iniciada pelo túnel, com o cliente já desconectado.
Usar o Codebit pelo Tailscale também não conta. O que mantém a VM é um cliente
CONECTADO a um kernel através do túnel do Colab (o proxy de runtime), como o colab-cli
faz enquanto um `colab exec` está rodando.

Este processo (root, só stdlib) é esse cliente, rodando dentro da própria VM. Ele usa o
endereço público do proxy de runtime da VM e o token curto desse proxy para manter
conexões WebSocket abertas pelo túnel ("vigílias"), cada uma com um kernel dedicado em
execução contínua e batimentos periódicos.

O token do proxy vale ~1 h e só para esta VM. O cliente que liga a VM ou se conecta a ela
entrega um em /tmp/codebit-colab-proxy.json. Para reconectar depois que ele vence, o
keeper pede outro ao Colab com a credencial OAuth que o cliente deixa em
/run/codebit-colab-keepalive.json (só root lê); sem ela, depende de um cliente voltar.

O keeper:
  1. mantém CODEBIT_KEEPER_CELLS vigílias (padrão 2; uma já basta, a outra é reserva);
  2. reabre a que cair, com kernel novo, renovando o token quando preciso;
  3. publica o estado em /tmp/codebit-keeper.status (lido pelo watchdog e pelas telas);
  4. ressuscita o watchdog se ele morrer (o watchdog faz o mesmo com o keeper);
  5. se nenhum watchdog aparecer em 15 min (boot que falhou no meio), encerra-se sozinho.

É um "dead man's switch": quando o keeper sai (stop.sh ou falha geral) as conexões fecham,
a VM volta a ficar ociosa para o Colab e ele a recolhe — nunca fica presa consumindo créditos.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from urllib.parse import quote, urlencode, urlparse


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


load_vm_env(os.environ.get("CODEBIT_VM_ENV", "/tmp/codebit-vm.env"))

STATUS_PATH = os.environ.get("CODEBIT_KEEPER_STATUS", "/tmp/codebit-keeper.status")
KERNELS_PATH = os.environ.get("CODEBIT_KEEPER_KERNEL_FILE", "/tmp/codebit-keeper.kernels")
PID_PATH = os.environ.get("CODEBIT_KEEPER_PID_FILE", "/tmp/codebit-keeper.pid")
PROXY_PATH = os.environ.get("CODEBIT_COLAB_PROXY_FILE", "/tmp/codebit-colab-proxy.json")
OAUTH_PATH = os.environ.get("CODEBIT_COLAB_KEEPALIVE_FILE", "/run/codebit-colab-keepalive.json")
COLAB_DOMAIN = os.environ.get(
    "CODEBIT_COLAB_DOMAIN", "https://colab.research.google.com"
).rstrip("/")
OAUTH_TOKEN_URL = os.environ.get(
    "CODEBIT_OAUTH_TOKEN_URL", "https://oauth2.googleapis.com/token"
)
STOP_FLAG = os.environ.get("CODEBIT_STOP_FLAG", "/tmp/codebit-stopping")
WATCHDOG_PID_PATH = os.environ.get("CODEBIT_WATCHDOG_PID_FILE", "/tmp/codebit-watchdog.pid")
WATCHDOG_LOG = os.environ.get("CODEBIT_WATCHDOG_LOG", "/tmp/codebit-watchdog.log")
APP_DIR = os.environ.get("CODEBIT_APP_DIR", "/content/codebit")
SCRIPTS_DIR = os.environ.get("CODEBIT_SCRIPTS_DIR", os.path.join(APP_DIR, "cloud", "colab"))
SHELL_BIN = os.environ.get("CODEBIT_SHELL_BIN", "bash")

CELLS = max(1, int(os.environ.get("CODEBIT_KEEPER_CELLS", "2")))
# Batimento impresso pelo kernel a cada BEAT_SEC; cada execução dura BEATS batimentos.
BEAT_SEC = max(0.05, float(os.environ.get("CODEBIT_KEEPER_BEAT_SEC", "20")))
BEATS = max(1, int(os.environ.get("CODEBIT_KEEPER_BEATS", "9")))
# Sem nenhuma mensagem do kernel por este tempo => vigília travada, abre outra.
STALE_SEC = max(1.0, float(os.environ.get("CODEBIT_KEEPER_STALE_SEC", str(BEAT_SEC * 4 + 30))))
# Sempre duas execuções na fila: o kernel nunca fica ocioso entre uma e outra.
QUEUE_DEPTH = 2
STATUS_SEC = max(0.2, float(os.environ.get("CODEBIT_KEEPER_STATUS_SEC", "5")))
MAX_HOURS = float(os.environ.get("CODEBIT_KEEPER_MAX_HOURS", "0"))
SUPERVISE_WATCHDOG = os.environ.get("CODEBIT_KEEPER_SUPERVISE", "1") == "1"
# O bootstrap inicia o keeper logo no começo e o watchdog só no fim. Sem watchdog depois
# deste prazo, o boot falhou: ninguém desligaria a VM por ociosidade, então o keeper sai.
ORPHAN_SEC = float(os.environ.get("CODEBIT_KEEPER_ORPHAN_SEC", "900"))
# Intervalo mínimo entre pedidos de token novo à conta Colab.
RENEW_MIN_SEC = float(os.environ.get("CODEBIT_KEEPER_RENEW_MIN_SEC", "60"))
MAX_MESSAGE_BYTES = 8 * 1024 * 1024
CLIENT_AGENT = "colab-cli"

LOOP_CODE = (
    "import time as _cbk_t\n"
    f"for _cbk_i in range({BEATS}):\n"
    f"    _cbk_t.sleep({BEAT_SEC})\n"
    "    print('codebit-keeper', flush=True)\n"
)

_log_lock = threading.Lock()


def log(msg: str) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with _log_lock:
        print(f"{stamp} [keeper] {msg}", flush=True)


def local_base() -> str:
    explicit = os.environ.get("CODEBIT_KEEPER_LOCAL_BASE", "").strip()
    if explicit:
        return explicit.rstrip("/")
    host = (
        os.environ.get("COLAB_KERNEL_MANAGER_PROXY_HOST")
        or os.environ.get("COLAB_JUPYTER_IP")
        or "172.28.0.12"
    )
    port = (
        os.environ.get("COLAB_KERNEL_MANAGER_PROXY_PORT")
        or os.environ.get("KMP_LISTEN_PORT")
        or "6000"
    )
    return f"http://{host}:{port}"


def http_json(
    method: str,
    url: str,
    body: dict | None = None,
    headers: dict | None = None,
    timeout: float = 20,
):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    merged = {"Accept": "application/json"}
    if data is not None:
        merged["Content-Type"] = "application/json"
    merged.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=merged)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", "replace")
    return json.loads(raw) if raw.strip() else None


class WsClosed(Exception):
    pass


class WsRefused(WsClosed):
    """O servidor respondeu ao pedido de upgrade com um status HTTP de erro."""

    def __init__(self, status: int, line: str):
        super().__init__(f"handshake recusado: {line[:120]}")
        self.status = status


class MiniWebSocket:
    """Cliente WebSocket RFC 6455 mínimo (ws:// e wss://), sem dependências externas."""

    def __init__(self, url: str, headers: dict | None = None, timeout: float = 20):
        u = urlparse(url)
        secure = u.scheme == "wss"
        host = u.hostname or "127.0.0.1"
        port = u.port or (443 if secure else 80)
        hostport = host if u.port is None else f"{host}:{port}"
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        raw = socket.create_connection((host, port), timeout=timeout)
        self.sock = raw
        self._buf = b""
        self._parts: list[bytes] = []
        self._msg_op: int | None = None
        self._msg_size = 0
        try:
            if secure:
                self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            lines = [
                f"GET {path} HTTP/1.1",
                f"Host: {hostport}",
                "Upgrade: websocket",
                "Connection: Upgrade",
                f"Sec-WebSocket-Key: {key}",
                "Sec-WebSocket-Version: 13",
                f"Origin: {'https' if secure else 'http'}://{hostport}",
            ]
            for name, value in (headers or {}).items():
                lines.append(f"{name}: {value}")
            self.sock.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("ascii"))
            while b"\r\n\r\n" not in self._buf:
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise WsClosed("handshake interrompido")
                self._buf += chunk
                if len(self._buf) > 65536:
                    raise WsClosed("handshake grande demais")
            head, self._buf = self._buf.split(b"\r\n\r\n", 1)
            answer = head.decode("latin-1").split("\r\n")
            status = answer[0].split(" ", 2)
            if len(status) < 2 or status[1] != "101":
                code = int(status[1]) if len(status) > 1 and status[1].isdigit() else 0
                raise WsRefused(code, answer[0])
            expected = base64.b64encode(
                hashlib.sha1(
                    (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")
                ).digest()
            ).decode("ascii")
            accept = ""
            for line in answer[1:]:
                name, _, value = line.partition(":")
                if name.strip().lower() == "sec-websocket-accept":
                    accept = value.strip()
            if accept != expected:
                raise WsClosed("handshake com Sec-WebSocket-Accept inválido")
        except Exception:
            self.close()
            raise

    def _send(self, opcode: int, payload: bytes = b"") -> None:
        mask = os.urandom(4)
        n = len(payload)
        header = bytes([0x80 | opcode])
        if n < 126:
            header += bytes([0x80 | n])
        elif n < 65536:
            header += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            header += bytes([0x80 | 127]) + struct.pack(">Q", n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def send_text(self, text: str) -> None:
        self._send(0x1, text.encode("utf-8"))

    def ping(self) -> None:
        self._send(0x9, b"cbk")

    def _take_frame(self):
        """Extrai um frame completo do buffer sem consumir nada se estiver incompleto."""
        buf = self._buf
        if len(buf) < 2:
            return None
        b1, b2 = buf[0], buf[1]
        length = b2 & 0x7F
        pos = 2
        if length == 126:
            if len(buf) < pos + 2:
                return None
            length = struct.unpack(">H", buf[pos : pos + 2])[0]
            pos += 2
        elif length == 127:
            if len(buf) < pos + 8:
                return None
            length = struct.unpack(">Q", buf[pos : pos + 8])[0]
            pos += 8
        if length > MAX_MESSAGE_BYTES:
            raise WsClosed("frame grande demais")
        mask = None
        if b2 & 0x80:
            if len(buf) < pos + 4:
                return None
            mask = buf[pos : pos + 4]
            pos += 4
        if len(buf) < pos + length:
            return None
        data = buf[pos : pos + length]
        self._buf = buf[pos + length :]
        if mask:
            data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        return bool(b1 & 0x80), b1 & 0x0F, data

    def recv(self, timeout: float):
        """Devolve (opcode, payload) de uma mensagem completa ou None se o tempo esgotar."""
        deadline = time.monotonic() + timeout
        while True:
            frame = self._take_frame()
            if frame is None:
                left = deadline - time.monotonic()
                if left <= 0:
                    return None
                self.sock.settimeout(left)
                try:
                    chunk = self.sock.recv(65536)
                except (socket.timeout, TimeoutError, ssl.SSLWantReadError):
                    return None
                if not chunk:
                    raise WsClosed("conexão encerrada pelo servidor")
                self._buf += chunk
                continue
            fin, opcode, data = frame
            if opcode == 0x9:
                self._send(0xA, data)
                continue
            if opcode == 0xA:
                continue
            if opcode == 0x8:
                raise WsClosed("servidor enviou close")
            if opcode in (0x1, 0x2):
                self._msg_op = opcode
                self._parts = [data]
                self._msg_size = len(data)
            elif opcode == 0x0 and self._msg_op is not None:
                self._parts.append(data)
                self._msg_size += len(data)
            else:
                continue
            if self._msg_size > MAX_MESSAGE_BYTES:
                raise WsClosed("mensagem grande demais")
            if fin:
                op, payload = self._msg_op, b"".join(self._parts)
                self._msg_op, self._parts, self._msg_size = None, [], 0
                return op, payload

    def close(self) -> None:
        try:
            self._send(0x8, b"")
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


def decode_message(opcode: int, payload: bytes) -> dict | None:
    try:
        if opcode == 0x1:
            return json.loads(payload.decode("utf-8", "replace"))
        # Formato binário legado do Jupyter: nbufs + offsets, JSON no primeiro segmento.
        if len(payload) < 8:
            return None
        nbufs = struct.unpack(">I", payload[:4])[0]
        if nbufs < 1 or len(payload) < 4 * (nbufs + 1):
            return None
        start = struct.unpack(">I", payload[4:8])[0]
        stop = struct.unpack(">I", payload[8:12])[0] if nbufs >= 2 else len(payload)
        if start < 0 or stop > len(payload) or start >= stop:
            return None
        return json.loads(payload[start:stop].decode("utf-8", "replace"))
    except Exception:
        return None


def execute_request(session_id: str) -> tuple[str, str]:
    msg_id = uuid.uuid4().hex
    frame = {
        "channel": "shell",
        "header": {
            "msg_id": msg_id,
            "username": "codebit-keeper",
            "session": session_id,
            "date": datetime.now(timezone.utc).isoformat(),
            "msg_type": "execute_request",
            "version": "5.3",
        },
        "parent_header": {},
        "metadata": {},
        "content": {
            "code": LOOP_CODE,
            "silent": False,
            "store_history": False,
            "user_expressions": {},
            "allow_stdin": False,
            "stop_on_error": False,
        },
        "buffers": [],
    }
    return msg_id, json.dumps(frame)


def load_proxy() -> dict | None:
    """Endereço público + token curto do proxy desta VM, se ainda dentro da validade."""
    try:
        with open(PROXY_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    url = str(data.get("url") or "").strip().rstrip("/")
    token = str(data.get("token") or "").strip()
    if not url.startswith(("https://", "http://")) or not token:
        return None
    try:
        expires = float(data.get("expiresAtMs") or 0) / 1000.0
    except (TypeError, ValueError):
        expires = 0.0
    if expires and time.time() > expires - 60:
        return None
    return {"url": url, "token": token, "expiresAt": expires}


def renew_proxy_with_oauth() -> dict | None:
    """Pede ao Colab um token de proxy novo para esta VM, com o OAuth deixado pelo cliente.

    É a mesma consulta (`GET /tun/m/assignments`) que o colab-cli e o app fazem. O resultado
    vai para o arquivo que `load_proxy` lê. Devolve o proxy obtido, ou None se não houver
    credencial. Erros de rede/autorização sobem como exceção.
    """
    try:
        with open(OAUTH_PATH, "r", encoding="utf-8") as f:
            state = json.load(f)
    except Exception:
        return None
    if not isinstance(state, dict):
        return None
    endpoint = str(state.get("endpoint") or "").strip()
    if not endpoint:
        return None

    def access_token(force: bool) -> str:
        token = str(state.get("accessToken") or "").strip()
        expires = float(state.get("expiresAtMs") or 0) / 1000.0
        if token and not force and (not expires or time.time() < expires - 300):
            return token
        refresh = str(state.get("refreshToken") or "").strip()
        client_id = str(state.get("clientId") or "").strip()
        client_secret = str(state.get("clientSecret") or "").strip()
        if not (refresh and client_id and client_secret):
            return "" if force else token
        req = urllib.request.Request(
            OAUTH_TOKEN_URL,
            data=urlencode(
                {
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "refresh_token": refresh,
                    "grant_type": "refresh_token",
                }
            ).encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
        fresh = str(payload.get("access_token") or "").strip()
        if fresh:
            state["accessToken"] = fresh
            state["expiresAtMs"] = int(
                (time.time() + int(payload.get("expires_in") or 3600)) * 1000
            )
            # Guarda o access token renovado: o próximo pedido não gasta outro refresh.
            tmp = f"{OAUTH_PATH}.tmp.{os.getpid()}"
            try:
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(state, f)
                os.replace(tmp, OAUTH_PATH)
            except OSError:
                pass
        return fresh

    for attempt in range(2):
        token = access_token(force=attempt == 1)
        if not token:
            return None
        req = urllib.request.Request(
            f"{COLAB_DOMAIN}/tun/m/assignments?authuser=0",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
                "X-Colab-Client-Agent": CLIENT_AGENT,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            if exc.code == 401 and attempt == 0:
                continue
            raise RuntimeError(f"Colab recusou a consulta de sessões (HTTP {exc.code})")
        if raw.lstrip().startswith(")]}'"):
            raw = raw.split("\n", 1)[1] if "\n" in raw else ""
        for item in json.loads(raw or "{}").get("assignments") or []:
            info = item.get("runtimeProxyInfo") or {}
            if item.get("endpoint") != endpoint or not info.get("url") or not info.get("token"):
                continue
            proxy = {
                "url": str(info["url"]).rstrip("/"),
                "token": str(info["token"]),
                "expiresAtMs": int(
                    (time.time() + int(info.get("tokenExpiresInSeconds") or 3600)) * 1000
                ),
            }
            tmp = f"{PROXY_PATH}.tmp.{os.getpid()}"
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(proxy, f)
            os.replace(tmp, PROXY_PATH)
            return load_proxy()
        raise RuntimeError("esta VM não aparece nas sessões da conta Colab")
    return None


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


class Vigil(threading.Thread):
    """Uma conexão viva pelo túnel do Colab a um kernel dedicado em execução contínua."""

    def __init__(self, keeper: "Keeper", index: int):
        super().__init__(daemon=True, name=f"vigilia-{index}")
        self.keeper = keeper
        self.index = index
        self.kernel_id = ""
        self.connected = False
        self.connected_at = 0.0
        self.last_message_at = 0.0
        self.last_beat_at = 0.0
        self.executions = 0
        self.sessions = 0
        self.last_error = ""

    def healthy(self, now: float) -> bool:
        return self.connected and now - self.last_message_at <= STALE_SEC

    def run(self) -> None:
        backoff = 1.0
        # A reserva começa um pouco depois, para as duas não dependerem do mesmo instante.
        self.keeper.wait(min(15.0, self.index * STALE_SEC / 8))
        while not self.keeper.stopping:
            proxy = self.keeper.proxy()
            if proxy is None:
                self.last_error = "sem token de proxy válido"
                self.keeper.wait(min(5.0, STATUS_SEC))
                continue
            began = time.time()
            try:
                self.session(proxy)
            except urllib.error.HTTPError as exc:
                self.last_error = f"túnel respondeu HTTP {exc.code}"
                if exc.code in (401, 403):
                    self.keeper.reject_token(proxy["token"])
            except WsRefused as exc:
                self.last_error = str(exc)
                if exc.status in (401, 403):
                    self.keeper.reject_token(proxy["token"])
            except Exception as exc:
                self.last_error = f"{type(exc).__name__}: {exc}"[:300]
            finally:
                self.connected = False
                if self.kernel_id:
                    self.keeper.forget_kernel(self.kernel_id)
                    self.kernel_id = ""
            if self.keeper.stopping:
                break
            log(f"vigília {self.index} caiu ({self.last_error}); abrindo outra.")
            # Sessão estável por mais de 2 min zera a espera; falhas seguidas recuam até 30 s.
            backoff = 1.0 if time.time() - began > 120 else min(30.0, backoff * 2)
            self.keeper.wait(backoff)

    def session(self, proxy: dict) -> None:
        headers = {
            "X-Colab-Runtime-Proxy-Token": proxy["token"],
            "X-Colab-Client-Agent": CLIENT_AGENT,
        }
        created = http_json("POST", f"{proxy['url']}/api/kernels", {"name": "python3"}, headers)
        self.kernel_id = str((created or {}).get("id") or "")
        if not self.kernel_id:
            raise RuntimeError("o túnel não devolveu id de kernel")
        self.keeper.remember_kernel(self.kernel_id)
        session_id = uuid.uuid4().hex
        ws_base = proxy["url"].replace("https://", "wss://", 1).replace("http://", "ws://", 1)
        ws = MiniWebSocket(
            f"{ws_base}/api/kernels/{self.kernel_id}/channels"
            f"?session_id={session_id}&colab-runtime-proxy-token={quote(proxy['token'], safe='')}",
            headers,
        )
        try:
            pending: set[str] = set()
            for _ in range(QUEUE_DEPTH):
                msg_id, frame = execute_request(session_id)
                pending.add(msg_id)
                ws.send_text(frame)
            now = time.time()
            self.connected_at = now
            self.last_message_at = now
            self.connected = True
            self.sessions += 1
            self.last_error = ""
            log(f"vigília {self.index} conectada pelo túnel (kernel {self.kernel_id}).")
            last_ping = time.monotonic()
            while not self.keeper.stopping:
                got = ws.recv(min(2.0, STALE_SEC / 2))
                now = time.time()
                if got is not None:
                    msg = decode_message(*got)
                    if msg is not None:
                        self.last_message_at = now
                        parent = (msg.get("parent_header") or {}).get("msg_id") or ""
                        content = msg.get("content") or {}
                        msg_type = (msg.get("header") or {}).get("msg_type")
                        if msg_type == "status":
                            if content.get("execution_state") in ("dead", "restarting"):
                                raise RuntimeError(f"kernel {content.get('execution_state')}")
                        elif msg_type == "stream" and parent in pending:
                            self.last_beat_at = now
                        elif msg_type == "execute_reply" and parent in pending:
                            pending.discard(parent)
                            self.executions += 1
                            msg_id, frame = execute_request(session_id)
                            pending.add(msg_id)
                            ws.send_text(frame)
                if now - self.last_message_at > STALE_SEC:
                    raise RuntimeError(f"sem mensagens do kernel há {int(now - self.last_message_at)}s")
                if time.monotonic() - last_ping > 25:
                    ws.ping()
                    last_ping = time.monotonic()
        finally:
            ws.close()


class Keeper:
    def __init__(self) -> None:
        self.local = local_base()
        self.stopping = False
        self.started_at = time.time()
        self.watchdog_restarts = 0
        self.token_renewals = 0
        self.last_error = ""
        self.protected_since = 0.0
        self.unprotected_since = 0.0
        self._lock = threading.Lock()
        # Só uma renovação por vez; separada de _lock para o status nunca esperar pela rede.
        self._renew_lock = threading.Lock()
        self._kernels: list[str] = []
        self._rejected: set[str] = set()
        self._last_renew = 0.0
        self._last_supervise = 0.0
        self._last_note = ""
        self.vigils = [Vigil(self, i) for i in range(CELLS)]

    def wait(self, seconds: float) -> None:
        deadline = time.time() + seconds
        while not self.stopping and time.time() < deadline:
            time.sleep(min(0.25, max(0.01, seconds)))

    # ---------------------------------------------------------------- token do túnel

    def reject_token(self, token: str) -> None:
        """O túnel recusou este token (venceu antes da hora ou foi trocado)."""
        with self._lock:
            self._rejected.add(token)

    def can_renew(self) -> bool:
        return os.path.exists(OAUTH_PATH)

    def usable_proxy(self) -> dict | None:
        proxy = load_proxy()
        with self._lock:
            return None if proxy and proxy["token"] in self._rejected else proxy

    def proxy(self) -> dict | None:
        proxy = self.usable_proxy()
        if proxy or not self.can_renew():
            return proxy
        with self._renew_lock:
            # A outra vigília pode ter acabado de renovar.
            proxy = self.usable_proxy()
            if proxy:
                return proxy
            if time.time() - self._last_renew < RENEW_MIN_SEC:
                return None
            self._last_renew = time.time()
            try:
                renew_proxy_with_oauth()
            except Exception as exc:
                self.last_error = f"renovação do token do túnel: {type(exc).__name__}: {exc}"[:300]
                log(self.last_error)
                return None
            proxy = self.usable_proxy()
            if proxy:
                self.token_renewals += 1
                log("token do túnel renovado junto ao Colab.")
            return proxy

    # ---------------------------------------------------------------- kernels

    def remember_kernel(self, kernel_id: str) -> None:
        with self._lock:
            self._kernels.append(kernel_id)
            self._save_kernels()

    def forget_kernel(self, kernel_id: str) -> None:
        self.delete_kernel(kernel_id)
        with self._lock:
            if kernel_id in self._kernels:
                self._kernels.remove(kernel_id)
                self._save_kernels()

    def _save_kernels(self) -> None:
        tmp = f"{KERNELS_PATH}.tmp.{os.getpid()}"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self._kernels, f)
            os.replace(tmp, KERNELS_PATH)
        except OSError:
            pass

    def delete_kernel(self, kernel_id: str) -> None:
        # Pela API local: funciona mesmo com o token do túnel vencido.
        try:
            http_json("DELETE", f"{self.local}/api/kernels/{kernel_id}", timeout=10)
        except Exception:
            pass

    def drop_leftovers(self) -> None:
        """Kernels de um keeper anterior que morreu sem limpar."""
        try:
            with open(KERNELS_PATH, "r", encoding="utf-8") as f:
                previous = json.load(f)
        except Exception:
            return
        for kernel_id in previous if isinstance(previous, list) else []:
            self.delete_kernel(str(kernel_id))

    # ---------------------------------------------------------------- estado

    def write_status(self, stopped: bool = False) -> int:
        """Grava o estado e devolve quantas vigílias estão vivas neste instante."""
        now = time.time()
        proxy = self.usable_proxy()
        alive = [] if stopped else [v for v in self.vigils if v.healthy(now)]
        payload = {
            "pid": os.getpid(),
            # Estado e contagem saem da mesma leitura: nunca se contradizem.
            "state": "stopped" if stopped else ("protegida" if alive else "desprotegida"),
            "cells": len(alive),
            "cellsWanted": CELLS,
            "kernels": [v.kernel_id for v in alive],
            # Consegue abrir vigílias novas: token do túnel válido ou credencial para renová-lo.
            "canRearm": proxy is not None or self.can_renew(),
            "tokenValidForSec": max(0, int(proxy["expiresAt"] - now)) if proxy and proxy["expiresAt"] else 0,
            "canRenewToken": self.can_renew(),
            "tokenRenewals": self.token_renewals,
            "startedAt": int(self.started_at),
            "protectedSince": int(self.protected_since),
            "unprotectedSince": int(self.unprotected_since),
            "updatedAt": int(now),
            "sessions": sum(v.sessions for v in self.vigils),
            "executions": sum(v.executions for v in self.vigils),
            "lastBeatAt": int(max((v.last_beat_at for v in self.vigils), default=0)),
            "watchdogRestarts": self.watchdog_restarts,
            "lastError": next((v.last_error for v in self.vigils if v.last_error), "")
            or self.last_error,
        }
        tmp = f"{STATUS_PATH}.tmp.{os.getpid()}"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f)
            os.replace(tmp, STATUS_PATH)
        except OSError:
            pass
        return len(alive)

    def note(self, text: str) -> None:
        """Registra uma mudança de situação uma única vez (não a cada ciclo)."""
        if text != self._last_note:
            self._last_note = text
            log(text)

    def orphaned(self) -> bool:
        if ORPHAN_SEC <= 0 or os.path.exists(STOP_FLAG) or os.path.exists(WATCHDOG_PID_PATH):
            return False
        return time.time() - self.started_at > ORPHAN_SEC

    def supervise_watchdog(self) -> None:
        if not SUPERVISE_WATCHDOG:
            return
        now = time.time()
        if now - self._last_supervise < 30:
            return
        self._last_supervise = now
        if os.path.exists(STOP_FLAG):
            return
        script = os.path.join(SCRIPTS_DIR, "watchdog.sh")
        if not os.path.exists(script) or not os.path.exists(WATCHDOG_PID_PATH):
            return
        if pid_alive(read_pid(WATCHDOG_PID_PATH)):
            return
        try:
            with open(WATCHDOG_LOG, "ab") as out:
                proc = subprocess.Popen(
                    [SHELL_BIN, script],
                    stdin=subprocess.DEVNULL,
                    stdout=out,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                    close_fds=True,
                )
            with open(WATCHDOG_PID_PATH, "w", encoding="utf-8") as f:
                f.write(str(proc.pid))
            self.watchdog_restarts += 1
            log(f"watchdog estava morto; reiniciado (pid {proc.pid}).")
        except Exception as exc:
            log(f"falha ao reiniciar watchdog: {type(exc).__name__}: {exc}")

    def observe(self) -> None:
        now = time.time()
        alive = sum(1 for v in self.vigils if v.healthy(now))
        if alive:
            if not self.protected_since:
                self.protected_since = now
            self.unprotected_since = 0.0
        else:
            self.protected_since = 0.0
            if not self.unprotected_since:
                self.unprotected_since = now
        alive = self.write_status()
        if alive:
            self.note(f"VM protegida: {alive}/{CELLS} vigílias conectadas pelo túnel.")
        # Os primeiros segundos após iniciar são a conexão em andamento, não uma falha.
        elif self.unprotected_since and now - self.unprotected_since > min(20.0, STALE_SEC):
            self.note(
                "VM DESPROTEGIDA: nenhuma vigília conectada pelo túnel"
                + (
                    "."
                    if self.usable_proxy() or self.can_renew()
                    else " e sem token do túnel para abrir uma. Ligue ou conecte pelo Codebit atualizado."
                )
            )

    def run(self) -> int:
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, "stopping", True))
        signal.signal(signal.SIGINT, lambda *_: setattr(self, "stopping", True))
        try:
            with open(PID_PATH, "w", encoding="utf-8") as f:
                f.write(str(os.getpid()))
        except OSError:
            pass
        log(f"iniciado (pid {os.getpid()}, API local {self.local}).")
        self.drop_leftovers()
        self.write_status()
        for vigil in self.vigils:
            vigil.start()
        while not self.stopping:
            try:
                self.observe()
            except Exception as exc:  # o laço nunca pode morrer por um erro pontual
                self.last_error = f"{type(exc).__name__}: {exc}"[:300]
                log(f"erro no ciclo: {self.last_error}")
            self.supervise_watchdog()
            if self.orphaned():
                log("nenhum watchdog apareceu após o boot; encerrando para a VM não ficar presa ligada.")
                break
            if MAX_HOURS > 0 and time.time() - self.started_at > MAX_HOURS * 3600:
                log("limite CODEBIT_KEEPER_MAX_HOURS atingido; encerrando.")
                break
            self.wait(STATUS_SEC)
        self.stopping = True
        for vigil in self.vigils:
            vigil.join(timeout=6)
        # Sem as vigílias a VM volta a ficar ociosa para o Colab.
        with self._lock:
            leftovers = list(self._kernels)
            self._kernels = []
        for kernel_id in leftovers:
            self.delete_kernel(kernel_id)
        for path in (KERNELS_PATH, PID_PATH):
            try:
                os.remove(path)
            except OSError:
                pass
        for vigil in self.vigils:
            vigil.connected = False
        self.write_status(stopped=True)
        log("encerrado; vigílias fechadas.")
        return 0


if __name__ == "__main__":
    sys.exit(Keeper().run())
