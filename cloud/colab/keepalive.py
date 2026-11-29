#!/usr/bin/env python3
"""Colab Tunnel Frontend (TFE) self-keepalive & clean unassign helper.

Runs ONLY as root inside the Colab VM, reading ephemeral OAuth metadata from
/run/codebit-colab-keepalive.json (RAM tmpfs, mode 0600, unreadable by the
non-root `codebit` user and AI agents, never written to Drive).

Subcommands:
  ping      -> GET https://colab.research.google.com/tun/m/<endpoint>/keep-alive/
               with header `X-Colab-Tunnel: Google` to refresh Colab's
               LastActiveTime even when the user's phone/PC is turned off.
  unassign  -> GET XSRF + POST /tun/m/unassign/<endpoint>?authuser=0 so idle
               watchdog or `codebit-stop` genuinely releases the GPU and stops
               Compute Units billing.
"""

from __future__ import annotations

import json
import os
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

STATE_PATH = os.environ.get(
    "CODEBIT_COLAB_KEEPALIVE_FILE", "/run/codebit-colab-keepalive.json"
)
COLAB_DOMAIN = os.environ.get(
    "CODEBIT_COLAB_DOMAIN", "https://colab.research.google.com"
).rstrip("/")
TOKEN_URL = os.environ.get(
    "CODEBIT_OAUTH_TOKEN_URL", "https://oauth2.googleapis.com/token"
)
USER_AGENT = "colab-cli"


def _load_state() -> dict | None:
    if not os.path.exists(STATE_PATH):
        return None
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return None
        return data
    except Exception:
        return None


def _save_state(data: dict) -> None:
    tmp = f"{STATE_PATH}.tmp.{os.getpid()}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.chmod(tmp, 0o600)
        os.replace(tmp, STATE_PATH)
    except Exception:
        try:
            os.remove(tmp)
        except OSError:
            pass


def _refresh_access_token(state: dict) -> str | None:
    refresh_token = str(state.get("refreshToken") or "").strip()
    client_id = str(state.get("clientId") or "").strip()
    client_secret = str(state.get("clientSecret") or "").strip()
    if not (refresh_token and client_id and client_secret):
        return None
    body = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        TOKEN_URL,
        data=body,
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
    except Exception as exc:
        print(f"[keepalive] Falha ao renovar OAuth token: {type(exc).__name__}", flush=True)
        return None
    new_access = str(payload.get("access_token") or "").strip()
    if not new_access:
        return None
    expires_in = int(payload.get("expires_in") or 3600)
    state["accessToken"] = new_access
    state["expiresAtMs"] = int((time.time() + max(120, expires_in)) * 1000)
    new_refresh = str(payload.get("refresh_token") or "").strip()
    if new_refresh:
        state["refreshToken"] = new_refresh
    _save_state(state)
    return new_access


def _ensure_token(state: dict, force_refresh: bool = False) -> str | None:
    now_ms = int(time.time() * 1000)
    access = str(state.get("accessToken") or "").strip()
    expires_ms = int(state.get("expiresAtMs") or 0)
    if not force_refresh and access and (expires_ms == 0 or now_ms < expires_ms - 300_000):
        return access
    refreshed = _refresh_access_token(state)
    return refreshed or (access if not force_refresh and access else None)


def _strip_xssi(raw: str) -> str:
    s = raw.lstrip()
    if s.startswith(")]}'"):
        return s.split("\n", 1)[1] if "\n" in s else ""
    return raw


def cmd_ping(state: dict) -> int:
    endpoint = str(state.get("endpoint") or "").strip()
    if not endpoint:
        return 0
    url = f"{COLAB_DOMAIN}/tun/m/{urllib.parse.quote(endpoint, safe='')}/keep-alive/"
    for attempt in range(2):
        token = _ensure_token(state, force_refresh=(attempt == 1))
        if not token:
            return 0
        req = urllib.request.Request(
            url,
            method="GET",
            headers={
                "Authorization": f"Bearer {token}",
                "X-Colab-Tunnel": "Google",
                "X-Colab-Client-Agent": USER_AGENT,
                "Accept": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                resp.read(256)
            return 0
        except urllib.error.HTTPError as exc:
            if exc.code == 401 and attempt == 0:
                continue
            if exc.code in (200, 204):
                return 0
            print(f"[keepalive] TFE keep-alive retornou HTTP {exc.code}", flush=True)
            return 0
        except (TimeoutError, socket.timeout):
            # Colab's Tunnel Frontend updates LastActiveTime on arrival even when
            # the backend does not send a body back on the keep-alive route.
            return 0
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, (TimeoutError, socket.timeout)):
                return 0
            print(f"[keepalive] Erro de rede no keep-alive: {type(exc.reason).__name__}", flush=True)
            return 0
        except Exception as exc:
            print(f"[keepalive] Erro inesperado no keep-alive: {type(exc).__name__}", flush=True)
            return 0
    return 0


def cmd_unassign(state: dict) -> int:
    endpoint = str(state.get("endpoint") or "").strip()
    if not endpoint:
        return 0
    url = f"{COLAB_DOMAIN}/tun/m/unassign/{urllib.parse.quote(endpoint, safe='')}?authuser=0"
    for attempt in range(2):
        token = _ensure_token(state, force_refresh=(attempt == 1))
        if not token:
            return 0
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "X-Colab-Client-Agent": USER_AGENT,
        }
        try:
            get_req = urllib.request.Request(url, method="GET", headers=headers)
            with urllib.request.urlopen(get_req, timeout=15) as resp:
                body = _strip_xssi(resp.read().decode("utf-8", "replace"))
            xsrf = str(json.loads(body).get("token") or "").strip()
            if not xsrf:
                return 0
            post_headers = dict(headers)
            post_headers["X-Goog-Colab-Token"] = xsrf
            post_req = urllib.request.Request(
                url, data=b"", method="POST", headers=post_headers
            )
            with urllib.request.urlopen(post_req, timeout=15) as resp:
                resp.read(256)
            print(f"[keepalive] Runtime {endpoint} desalocado no Google Colab (CU encerrado).", flush=True)
            return 0
        except urllib.error.HTTPError as exc:
            if exc.code == 401 and attempt == 0:
                continue
            if exc.code == 404:
                return 0
            print(f"[keepalive] Unassign retornou HTTP {exc.code}", flush=True)
            return 0
        except Exception as exc:
            print(f"[keepalive] Falha no unassign: {type(exc).__name__}", flush=True)
            return 0
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        return 0
    action = sys.argv[1].strip().lower()
    state = _load_state()
    if not state:
        return 0
    if action == "ping":
        return cmd_ping(state)
    if action == "unassign":
        return cmd_unassign(state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
