import { spawn, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Store } from "./store";
import type { CryptoBox } from "./platform";
import type {
  AppEvent,
  ColabAssetSyncState,
  ColabBootResult,
  ColabConfigPublic,
  ColabGpuType,
  ColabLocalAssetPaths,
  ColabSessionInfo,
  ColabState,
  ColabUsageInfo,
} from "../shared/types";

interface StoredColabConfig {
  id: string;
  gpu: ColabGpuType;
  highMem: boolean;
  fallbackGpu: boolean;
  repo: string;
  branch: string;
  tsHostname: string;
  idleMinutes: number;
  idlePolicy?: number;
}

interface StoredColabSecrets {
  vaultPassphrase?: string;
  tsAuthKey?: string;
  githubToken?: string;
  rcloneConf?: string;
}

export interface ColabCommandSpec {
  bin: string;
  prefixArgs: string[];
}

export interface ColabRunOptions {
  stdin?: string;
  timeoutMs?: number;
  abortOnAuthPrompt?: boolean;
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
}

export interface ColabRunResult {
  code: number;
  stdout: string;
  stderr: string;
  needsAuth: boolean;
  authUrl?: string;
}

export interface ColabRunner {
  detect(): Promise<{ spec?: ColabCommandSpec; version?: string }>;
  run(
    spec: ColabCommandSpec,
    args: string[],
    opts?: ColabRunOptions,
  ): Promise<ColabRunResult>;
  runPython?(
    spec: ColabCommandSpec,
    code: string,
    args: string[],
    opts?: ColabRunOptions,
  ): Promise<ColabRunResult>;
  spawnInteractive(spec: ColabCommandSpec, args: string[]): ChildProcess;
}

// Idle auto-stop policy 2: the VM stops only after one hour with no agent
// acting. A config saved under the first policy carries its 25-minute default,
// which nobody chose, so it moves to the new default once.
export const COLAB_IDLE_POLICY = 2;

const DEFAULT_CONFIG: StoredColabConfig = {
  id: "colab",
  gpu: "G4",
  highMem: false,
  fallbackGpu: true,
  repo: "https://github.com/GustavoFCoelho/Codebit.git",
  branch: "main",
  tsHostname: "codebit-colab",
  idleMinutes: 60,
  idlePolicy: COLAB_IDLE_POLICY,
};

// Printed by the VM for a client that boots it or attaches to it.
const READY_MARKERS = {
  url: "CODEBIT_READY_URL=",
  dns: "CODEBIT_READY_DNS=",
  token: "CODEBIT_READY_TOKEN=",
  gpu: "CODEBIT_READY_GPU=",
  health: "CODEBIT_ATTACH_HEALTH=",
  protection: "CODEBIT_VM_PROTECTION=",
} as const;

// What the VM's keeper needs to stay connected to its own kernels through the
// Colab tunnel, which is the only thing that stops Colab from reclaiming the VM
// as idle about 20 minutes after the last tunnel client leaves.
export interface ColabVmCredentials {
  // Public address and short-lived token of the VM's runtime proxy. Valid for
  // one hour and only for that VM, never for the Google account.
  proxy?: { url: string; token: string; expiresAtMs?: number };
  // The Colab account's OAuth credential, as colab-cli keeps it. On the VM it
  // sits in a root-only file and has one use: asking Colab for a new tunnel
  // token when the current one expires with no Codebit client around.
  oauth?: {
    endpoint: string;
    accessToken: string;
    refreshToken?: string;
    expiresAtMs?: number;
    clientId?: string;
    clientSecret?: string;
  };
}

// Python lines that leave those where the VM's keeper reads them.
function vmCredentialsPython(creds?: ColabVmCredentials): string {
  const files: [string, unknown][] = [];
  if (creds?.proxy?.url && creds.proxy.token)
    files.push(["/tmp/codebit-colab-proxy.json", creds.proxy]);
  if (creds?.oauth?.endpoint && creds.oauth.refreshToken)
    files.push(["/run/codebit-colab-keepalive.json", creds.oauth]);
  if (files.length === 0) return "";
  const lines = ["", "import base64 as _cb_b64, os as _cb_os"];
  for (const [file, value] of files) {
    const encoded = Buffer.from(JSON.stringify(value), "utf8").toString(
      "base64",
    );
    lines.push(
      `_cb_fd = _cb_os.open("${file}", _cb_os.O_WRONLY | _cb_os.O_CREAT | _cb_os.O_TRUNC, 0o600)`,
      'with _cb_os.fdopen(_cb_fd, "wb") as _cb_f:',
      `    _cb_f.write(_cb_b64.b64decode("${encoded}"))`,
    );
  }
  return lines.join("\n") + "\n";
}

// Reads the address and access token of a Codebit already running on the VM,
// without mounting, updating or restarting anything there.
export function buildColabAttachPython(
  tsHostname: string,
  creds?: ColabVmCredentials,
): string {
  const host = JSON.stringify(tsHostname);
  return `${vmCredentialsPython(creds)}
import json, os, subprocess, time, urllib.request

port = os.environ.get("CODEBIT_SERVER_PORT", "4789")
health = "down"
try:
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=6) as resp:
        if 200 <= resp.status < 300:
            health = "ok"
except Exception:
    pass
print(f"CODEBIT_ATTACH_HEALTH={health}", flush=True)

def sh(cmd):
    try:
        return subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception:
        return ""

ts_ip = sh("tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1")
gpu_name = sh("nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1") or "CPU"
token = ""
try:
    with open("/tmp/codebit-data/server.token", "r", encoding="utf-8") as f:
        token = f.read().strip()
except OSError:
    pass
print(f"CODEBIT_READY_GPU={gpu_name}", flush=True)
if ts_ip:
    print(f"CODEBIT_READY_URL=http://{ts_ip}:{port}", flush=True)
print("CODEBIT_READY_DNS=http://" + ${host} + f":{port}", flush=True)
if token:
    print(f"CODEBIT_READY_TOKEN={token}", flush=True)

# Whether the VM is protected against Colab's idle reclaim. A keeper that was
# out of token arms its cells within seconds of receiving the fresh one above.
protection = "desconhecida"
for _ in range(15):
    try:
        with open("/tmp/codebit-keeper.status", "r", encoding="utf-8") as f:
            st = json.load(f)
        fresh = time.time() - float(st.get("updatedAt") or 0) < 180
        protection = f"{st.get('state', 'desconhecida')}:{st.get('cells', 0)}/{st.get('cellsWanted', 0)}" if fresh else "keeper-parado"
        if st.get("state") != "desprotegida" or not fresh:
            break
    except Exception:
        protection = "sem-keeper"
        break
    time.sleep(2)
print(f"CODEBIT_VM_PROTECTION={protection}", flush=True)
`.trim();
}

// Final backup on the VM before a client releases it: "colab stop" and the
// Colab API only unassign, they never run stop.sh.
export function buildColabStopPython(): string {
  return `
import os, subprocess

script = "/content/codebit/cloud/colab/stop.sh"
if os.path.exists(script):
    env = os.environ.copy()
    env["CODEBIT_SKIP_UNASSIGN"] = "1"
    p = subprocess.Popen(["bash", script, "cliente"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    for line in p.stdout:
        print(line, end="", flush=True)
    p.wait()
print("CODEBIT_STOP_DONE=1", flush=True)
`.trim();
}

const AUTH_URL_RE = /https:\/\/accounts\.google\.com\/o\/oauth2\/auth\S+/;
const AUTH_PROMPT_RE = /Enter the authorization code|To authorize colab-cli/i;

export function parseColabUsage(raw: string): ColabUsageInfo | undefined {
  const bal = /Current balance:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
  const rate = /Usage rate:\s*([0-9]+(?:\.[0-9]+)?)\s*\/hr/i.exec(raw);
  const active = /Active assignments:\s*(\d+)/i.exec(raw);
  if (!bal && !rate && !active) return undefined;
  const currentBalance = bal ? Number(bal[1]) : 0;
  const consumptionRateHourly = rate ? Number(rate[1]) : 0;
  const assignmentsCount = active ? Number(active[1]) : 0;
  const estimatedHoursLeft =
    consumptionRateHourly > 0
      ? Number((currentBalance / consumptionRateHourly).toFixed(2))
      : undefined;
  return {
    currentBalance,
    consumptionRateHourly,
    assignmentsCount,
    estimatedHoursLeft,
    checkedAt: new Date().toISOString(),
  };
}

export function parseColabSessions(raw: string): ColabSessionInfo[] {
  const list: ColabSessionInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match =
      /^\[([^\]]+)\]\s+(\S+)\s+\|\s+Hardware:\s*([^|]+)\|\s+Shape:\s*([^|]+)\|\s+Variant:\s*(.+)$/i.exec(
        trimmed,
      );
    if (!match) continue;
    list.push({
      name: match[1].trim(),
      endpoint: match[2].trim(),
      hardware: match[3].trim(),
      shape: match[4].trim(),
      variant: match[5].trim(),
    });
  }
  return list;
}

function candidateColabPaths(): string[] {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    const localAppData = process.env.LOCALAPPDATA;
    if (appData) {
      const pyRoot = join(appData, "Python");
      if (existsSync(pyRoot)) {
        for (const entry of readdirSync(pyRoot)) {
          const p = join(pyRoot, entry, "Scripts", "colab.exe");
          if (existsSync(p)) candidates.push(p);
        }
      }
    }
    if (localAppData) {
      const progPy = join(localAppData, "Programs", "Python");
      if (existsSync(progPy)) {
        for (const entry of readdirSync(progPy)) {
          const p = join(progPy, entry, "Scripts", "colab.exe");
          if (existsSync(p)) candidates.push(p);
        }
      }
    }
    candidates.push("colab.exe", "colab");
  } else {
    const localBin = join(homedir(), ".local", "bin", "colab");
    if (existsSync(localBin)) candidates.push(localBin);
    candidates.push("colab");
  }
  return [...new Set(candidates)];
}

function runSubprocess(
  bin: string,
  args: string[],
  opts: ColabRunOptions = {},
): Promise<ColabRunResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        PYTHONUNBUFFERED: "1",
        COLUMNS: "4000",
        NO_COLOR: "1",
        TERM: "dumb",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let outBuf = "";
    let errBuf = "";
    let needsAuth = false;
    let authUrl: string | undefined;
    let done = false;

    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (outBuf.trim()) opts.onLine?.(outBuf.trim(), "stdout");
      if (errBuf.trim()) opts.onLine?.(errBuf.trim(), "stderr");
      resolve({ code, stdout, stderr, needsAuth, authUrl });
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* Process already terminated. */
      }
      stderr += "\nTempo esgotado ao executar o comando.";
      finish(124);
    }, opts.timeoutMs ?? 60_000);

    const inspectChunk = (chunk: string, stream: "stdout" | "stderr") => {
      const urlMatch = AUTH_URL_RE.exec(chunk);
      if (urlMatch) authUrl = urlMatch[0];
      if (AUTH_PROMPT_RE.test(chunk) || AUTH_URL_RE.test(chunk)) {
        needsAuth = true;
        if (opts.abortOnAuthPrompt) {
          try {
            child.kill();
          } catch {
            /* Ignore kill race. */
          }
        }
      }
      if (stream === "stdout") {
        stdout += chunk;
        outBuf += chunk;
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop() ?? "";
        for (const l of lines) {
          if (l.trim()) opts.onLine?.(l, "stdout");
        }
      } else {
        stderr += chunk;
        errBuf += chunk;
        const lines = errBuf.split(/\r?\n/);
        errBuf = lines.pop() ?? "";
        for (const l of lines) {
          if (l.trim()) opts.onLine?.(l, "stderr");
        }
      }
    };

    child.stdout?.on("data", (d: Buffer) => inspectChunk(d.toString("utf8"), "stdout"));
    child.stderr?.on("data", (d: Buffer) => inspectChunk(d.toString("utf8"), "stderr"));
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));

    if (opts.stdin !== undefined) {
      child.stdin?.write(opts.stdin);
    }
    child.stdin?.end();
  });
}

async function readInstalledColabVersion(): Promise<string> {
  for (const py of process.platform === "win32"
    ? ["python", "py", "python3"]
    : ["python3", "python"]) {
    const args =
      py === "py"
        ? [
            "-3",
            "-c",
            "import importlib.metadata; print(importlib.metadata.version('google-colab-cli'))",
          ]
        : [
            "-c",
            "import importlib.metadata; print(importlib.metadata.version('google-colab-cli'))",
          ];
    const res = await runSubprocess(py, args, { timeoutMs: 5000 });
    if (res.code === 0) {
      const v = res.stdout.trim().split(/\r?\n/)[0];
      if (v) return `google-colab-cli v${v}`;
    }
  }
  return "google-colab-cli";
}

const defaultColabRunner: ColabRunner = {
  async detect() {
    for (const bin of candidateColabPaths()) {
      const res = await runSubprocess(bin, ["--help"], { timeoutMs: 8000 });
      const text = `${res.stdout}\n${res.stderr}`;
      if (res.code === 0 && /colab/i.test(text)) {
        const version = await readInstalledColabVersion();
        return { spec: { bin, prefixArgs: [] }, version };
      }
    }
    for (const py of process.platform === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"]) {
      const args = py === "py" ? ["-3", "-m", "colab_cli.cli"] : ["-m", "colab_cli.cli"];
      const res = await runSubprocess(py, [...args, "--help"], {
        timeoutMs: 8000,
      });
      const text = `${res.stdout}\n${res.stderr}`;
      if (res.code === 0 && /colab/i.test(text)) {
        const version = await readInstalledColabVersion();
        return { spec: { bin: py, prefixArgs: args }, version };
      }
    }
    return {};
  },
  run(spec, args, opts) {
    return runSubprocess(spec.bin, [...spec.prefixArgs, ...args], opts);
  },
  async runPython(spec, code, args, opts) {
    const candidates: Array<{ bin: string; prefix: string[] }> = [];
    if (spec.prefixArgs.includes("-m")) {
      const pyPrefix = spec.prefixArgs.includes("-3") ? ["-3"] : [];
      candidates.push({ bin: spec.bin, prefix: pyPrefix });
    } else if (process.platform === "win32" && /colab(\.exe)?$/i.test(spec.bin)) {
      const scriptsDir = dirname(spec.bin);
      const siblingPy = join(dirname(scriptsDir), "python.exe");
      if (existsSync(siblingPy)) {
        candidates.push({ bin: siblingPy, prefix: [] });
      }
    }
    for (const py of process.platform === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"]) {
      candidates.push({ bin: py, prefix: py === "py" ? ["-3"] : [] });
    }
    let lastRes: ColabRunResult | undefined;
    for (const c of candidates) {
      const res = await runSubprocess(
        c.bin,
        [...c.prefix, "-c", code, ...args],
        opts,
      );
      lastRes = res;
      if (res.code === 0 || !/No module named 'colab_cli'|not found|ENOENT/i.test(res.stderr + res.stdout)) {
        return res;
      }
    }
    return (
      lastRes ?? {
        code: 1,
        stdout: "",
        stderr: "Interpretador Python com colab_cli não encontrado.",
        needsAuth: false,
      }
    );
  },
  spawnInteractive(spec, args) {
    return spawn(spec.bin, [...spec.prefixArgs, ...args], {
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        PYTHONUNBUFFERED: "1",
        COLUMNS: "4000",
        NO_COLOR: "1",
        TERM: "dumb",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
  },
};

export function normalizeRcloneConf(raw: string): string {
  let text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  // If user pasted raw JSON token object without INI wrapper.
  if (text.startsWith("{") && text.endsWith("}")) {
    return `[gdrive]\ntype = drive\nscope = drive\ntoken = ${text}`;
  }
  // Handle single-line copies from single-line secret inputs (e.g. Colab Secrets UI).
  if (!text.includes("\n")) {
    text = text
      .replace(/^(\[[^\]]+\])\s+/, "$1\n")
      .replace(
        /\s+(type|scope|token|client_id|client_secret|team_drive|root_folder_id)\s*=/gi,
        "\n$1 =",
      );
  }
  return text.trim();
}

export function compactRcloneConfForQr(raw: string): string {
  const normalized = normalizeRcloneConf(raw);
  if (!normalized) return "";
  const lines = normalized
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith(";"))
    .filter((l) => !/^[a-z0-9_]+\s*=\s*$/i.test(l));

  return lines
    .map((line) => {
      const m = /^token\s*=\s*(\{.*\})$/i.exec(line);
      if (!m) return line;
      try {
        const tok = JSON.parse(m[1]) as Record<string, unknown>;
        if (
          typeof tok.refresh_token === "string" &&
          tok.refresh_token.trim().length > 10
        ) {
          // Strip short-lived access_token (~220 uncompressible bytes); rclone refreshes automatically via refresh_token.
          const compactTok: Record<string, unknown> = {
            access_token: "expired",
            token_type:
              typeof tok.token_type === "string" ? tok.token_type : "Bearer",
            refresh_token: tok.refresh_token.trim(),
            expiry: "2000-01-01T00:00:00Z",
          };
          return `token = ${JSON.stringify(compactTok)}`;
        }
      } catch {
        /* Keep original token line if not standard JSON. */
      }
      return line;
    })
    .join("\n");
}

export function extractRcloneAuthorizeToken(output: string): string | undefined {
  const between = /--->\s*([\s\S]*?)\s*<---End paste/i.exec(output);
  const candidates = [between?.[1]?.trim(), ...output.split(/\r?\n/).map((l) => l.trim())].filter(
    (x): x is string => Boolean(x && x.startsWith("{") && x.endsWith("}")),
  );
  for (const raw of candidates) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      if (
        typeof obj.refresh_token === "string" ||
        typeof obj.access_token === "string"
      ) {
        return JSON.stringify(obj);
      }
    } catch {
      /* Ignore non-JSON lines. */
    }
  }
  return undefined;
}

export function rcloneConfHasRefreshToken(raw: string): boolean {
  const normalized = normalizeRcloneConf(raw);
  const m = /^token\s*=\s*(\{.*\})$/im.exec(normalized);
  if (!m) return false;
  try {
    const obj = JSON.parse(m[1]) as Record<string, unknown>;
    return typeof obj.refresh_token === "string" && obj.refresh_token.trim().length > 10;
  } catch {
    return false;
  }
}

export function formatRcloneDriveHint(rawErr: string): string {
  const clean = rawErr.replace(/\r/g, "").trim();
  if (!clean) return "Falha ao conectar no Google Drive via rclone.";
  if (/rateLimitExceeded|userRateLimitExceeded|429|Tempo esgotado/i.test(clean)) {
    return `O client_id compartilhado do rclone atingiu limite/lentidão no Google Drive (em desativação em 2026). O token já foi salvo — você pode clicar em "Testar Drive" novamente ou informar seu próprio client_id/client_secret gratuito do Google Cloud para acesso instantâneo e sem limites. (${clean})`;
  }
  if (/no refresh token/i.test(clean)) {
    return `O RCLONE_CONF salvo era um token temporário (sem refresh_token, expira em 1h). Clique em "Conectar Google Drive (1 clique)" no Desktop para gerar um token fixo com renovação automática e reimporte o QR no celular. (${clean})`;
  }
  if (/invalid_grant|expired or revoked|token expired/i.test(clean)) {
    return `Token do Google Drive (RCLONE_CONF) expirado ou revogado pelo Google. Clique em "Conectar Google Drive (1 clique)" no Desktop para renovar e reimporte o QR no celular. (${clean})`;
  }
  if (/unauthorized_client|invalid_client/i.test(clean)) {
    return `Credencial OAuth (client_id/client_secret) incompatível no RCLONE_CONF. Clique em "Conectar Google Drive (1 clique)" no Desktop para gerar um novo token válido. (${clean})`;
  }
  if (/insufficient|403|forbidden/i.test(clean)) {
    return `Permissão insuficiente no Google Drive (o escopo precisa ser 'drive' completo). Renove com "Conectar Google Drive (1 clique)". (${clean})`;
  }
  return clean;
}

export function buildColabBootstrapPython(params: {
  repo: string;
  branch: string;
  tsHostname: string;
  idleMinutes: number;
  vaultPassphrase?: string;
  tsAuthKey?: string;
  githubToken?: string;
  rcloneConf?: string;
  vmCredentials?: ColabVmCredentials;
}): string {
  const payload = Buffer.from(
    JSON.stringify({
      repo: params.repo,
      branch: params.branch,
      tsHostname: params.tsHostname,
      idleMinutes: String(params.idleMinutes),
      vaultPassphrase: params.vaultPassphrase || "",
      tsAuthKey: params.tsAuthKey || "",
      githubToken: params.githubToken || "",
      rcloneConf: params.rcloneConf ? normalizeRcloneConf(params.rcloneConf) : "",
    }),
    "utf8",
  ).toString("base64");

  // Executed inside the remote Colab kernel via `colab exec -s codebit`.
  // Secrets stay in memory/stdin only and are never printed to stdout.
  return `
import base64, json, os, re, shutil, subprocess, sys, time

cfg = json.loads(base64.b64decode("${payload}").decode("utf-8"))
${vmCredentialsPython(params.vmCredentials)}
def run_stream(cmd, env=None):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1, env=env)
    for line in p.stdout:
        print(line, end="", flush=True)
    rc = p.wait()
    if rc != 0:
        raise RuntimeError(f"Comando falhou ({rc}): {' '.join(cmd)}")

rclone_conf = cfg.get("rcloneConf", "").strip()
drive_root = "/content/drive/MyDrive/CodebitCloud"
already_mounted = (
    subprocess.run(["mountpoint", "-q", drive_root], check=False).returncode == 0
    or subprocess.run(["mountpoint", "-q", "/content/drive"], check=False).returncode == 0
)
if not already_mounted and rclone_conf:
    print("[codebit-boot] Montando Google Drive via rclone (zero popup)...", flush=True)
    m = re.search(r"^\\[([^\\]]+)\\]", rclone_conf, re.M)
    remote_name = m.group(1).strip() if m else "gdrive"
    conf_path = "/run/codebit-rclone.conf"
    with open(conf_path, "w", encoding="utf-8") as f:
        f.write(rclone_conf + "\\n")
    os.chmod(conf_path, 0o600)
    if not shutil.which("rclone"):
        run_stream(["bash", "-lc", "apt-get update -qq && apt-get install -y -qq fuse3 unzip >/dev/null 2>&1; (curl -fsSL https://rclone.org/install.sh | bash >/dev/null 2>&1) || apt-get install -y -qq rclone >/dev/null 2>&1"])
    os.makedirs(drive_root, exist_ok=True)
    subprocess.run(["bash", "-lc", f"fusermount3 -uz '{drive_root}' 2>/dev/null || fusermount -uz '{drive_root}' 2>/dev/null || true"], check=False)
    subprocess.run(["bash", "-lc", 'grep -q "^user_allow_other" /etc/fuse.conf 2>/dev/null || echo user_allow_other >> /etc/fuse.conf'], check=False)
    rc_mk = subprocess.run(["rclone", "mkdir", f"{remote_name}:CodebitCloud", "--config", conf_path], capture_output=True, text=True, check=False)
    if rc_mk.returncode != 0:
        mk_err = (rc_mk.stderr or rc_mk.stdout or "").strip()
        if mk_err:
            print(f"[codebit-boot] rclone erro de autenticação/Drive: {mk_err}", flush=True)
            if any(k in mk_err.lower() for k in ("invalid_grant", "expired", "revoked", "unauthorized_client", "invalid_client")):
                raise RuntimeError(f"Token do Google Drive (RCLONE_CONF) expirado ou revogado! Renove no Codebit Desktop (Nuvem & VM -> Conectar Google Drive) e reimporte o QR no celular. Detalhe: {mk_err}")
    mount_cmd = [
        "rclone", "mount", f"{remote_name}:CodebitCloud", drive_root,
        "--config", conf_path,
        "--vfs-cache-mode", "writes",
        "--vfs-write-back", "1s",
        "--vfs-cache-max-age", "10m",
        "--dir-cache-time", "30s",
        "--poll-interval", "15s",
        "--rc", "--rc-addr", "127.0.0.1:5572",
        "--allow-non-empty",
        "--allow-other",
        "--daemon",
    ]
    rc_mnt = subprocess.run(mount_cmd, capture_output=True, text=True, check=False)
    if rc_mnt.returncode != 0:
        mount_cmd = [a for a in mount_cmd if a != "--allow-other"]
        rc_mnt = subprocess.run(mount_cmd, capture_output=True, text=True, check=False)
    if rc_mnt.returncode != 0:
        err_msg = (rc_mnt.stderr or rc_mnt.stdout or "").strip()
        if err_msg:
            print(f"[codebit-boot] rclone mount erro: {err_msg}", flush=True)
    mounted = False
    for _ in range(30):
        if subprocess.run(["mountpoint", "-q", drive_root], check=False).returncode == 0:
            mounted = True
            break
        time.sleep(0.5)
    if not mounted:
        final_err = (rc_mnt.stderr or rc_mnt.stdout or rc_mk.stderr or "").strip()
        raise RuntimeError(f"Falha ao montar Google Drive via rclone: {final_err or 'Verifique o RCLONE_CONF.'}")
    print(f"[codebit-boot] Google Drive montado em {drive_root} ({remote_name}:CodebitCloud).", flush=True)
elif already_mounted:
    print("[codebit-boot] Google Drive já está montado.", flush=True)
else:
    print("[codebit-boot] RCLONE_CONF não informado; usando pasta local /content/drive/MyDrive/CodebitCloud.", flush=True)
    os.makedirs(drive_root, exist_ok=True)

env = os.environ.copy()
env["CODEBIT_REPO"] = cfg["repo"]
env["CODEBIT_BRANCH"] = cfg["branch"]
env["CODEBIT_TS_HOSTNAME"] = cfg["tsHostname"]
env["CODEBIT_IDLE_MINUTES"] = cfg["idleMinutes"]
env["CODEBIT_IDLE_POLICY"] = "${COLAB_IDLE_POLICY}"
env["CODEBIT_DRIVE_CACHE"] = "1"
env["CODEBIT_TOOLCHAIN_BG"] = "1"
if cfg.get("vaultPassphrase"):
    env["CODEBIT_VAULT_PASSPHRASE"] = cfg["vaultPassphrase"]
if cfg.get("tsAuthKey"):
    env["TS_AUTHKEY"] = cfg["tsAuthKey"]
if cfg.get("githubToken"):
    env["GITHUB_TOKEN"] = cfg["githubToken"]
    askpass = "/tmp/codebit-git-askpass.sh"
    with open(askpass, "w", encoding="utf-8") as f:
        f.write("#!/usr/bin/env bash\\ncase \\"$1\\" in *Username*) echo x-access-token ;; *) echo \\"$GITHUB_TOKEN\\" ;; esac\\n")
    os.chmod(askpass, 0o700)
    env["GIT_ASKPASS"] = askpass
    env["GIT_TERMINAL_PROMPT"] = "0"

print("[codebit-boot] Sincronizando repositório Codebit...", flush=True)
if not os.path.exists("/content/codebit/.git"):
    run_stream(["git", "clone", "--depth", "1", "--branch", cfg["branch"], cfg["repo"], "/content/codebit"], env=env)
else:
    run_stream(["git", "-C", "/content/codebit", "fetch", "--depth", "1", "origin", cfg["branch"]], env=env)
    run_stream(["git", "-C", "/content/codebit", "reset", "--hard", f"origin/{cfg['branch']}"], env=env)

print("[codebit-boot] Executando bootstrap.sh...", flush=True)
run_stream(["bash", "/content/codebit/cloud/colab/bootstrap.sh"], env=env)

ts_ip = subprocess.check_output(
    ["bash", "-lc", "tailscale --socket=/var/run/tailscale/tailscaled.sock ip -4 2>/dev/null | head -n 1 || true"],
    text=True,
).strip()
token = ""
token_path = "/tmp/codebit-data/server.token"
if os.path.exists(token_path):
    with open(token_path, "r", encoding="utf-8") as f:
        token = f.read().strip()
gpu_name = subprocess.check_output(
    ["bash", "-lc", "nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1 || echo CPU"],
    text=True,
).strip()

port = env.get("CODEBIT_SERVER_PORT", "4789")
print(f"CODEBIT_READY_GPU={gpu_name}", flush=True)
if ts_ip:
    print(f"CODEBIT_READY_URL=http://{ts_ip}:{port}", flush=True)
print(f"CODEBIT_READY_DNS=http://{cfg['tsHostname']}:{port}", flush=True)
if token:
    print(f"CODEBIT_READY_TOKEN={token}", flush=True)
`.trim();
}

export const ELDEN_RING_ESSENTIAL_FILTERS = [
  "+ /parts/**",
  "+ /chr/**",
  "+ /menu/**",
  "+ /shader/**",
  "+ /sfx/**",
  "+ /msg/**",
  "+ /font/**",
  "+ /action/**",
  "+ /param/**",
  "+ /event/**",
  "+ /script/**",
  "+ /material/**",
  "+ /mtd/**",
  "+ /facegen/**",
  "+ /other/**",
  "+ /sound/**",
  "+ /regulation.bin",
  "- **",
].join("\n");

export const QUADRO_REUSABLE_FILTERS = [
  "- *secret*",
  "- *token*",
  "- *chave*",
  "- *.key",
  "- *.env",
  "- *.pem",
  "- *.sl2",
  "- *.bak",
  "- *.corrompido*",
  "- /quadro-config-import.json",
  "- /_vendor/**",
  "- /app-estudio/**",
  "- /_downloads/**",
  "- /_testes/**",
  "- /_tmp*/**",
  "- /_work_ref_ti/**",
  "- /.claude/**",
  "- /estudo-geografia/**",
  "- /estudo-quimica/**",
  "- /crozaoo-cortes/**",
  "- **/node_modules/**",
  "- **/.venv/**",
  "- **/.venv-tts/**",
  "- **/venv/**",
  "- **/__pycache__/**",
  "- **/models/**",
  "- **/.cache/**",
  "- /*/episodios/**",
  "- /*/ep[0-9]*/**",
  "- /*/00[0-9]-*/**",
  "- /*/publicar/**",
  "+ **",
].join("\n");

export const SMITHBOX_FILTERS = [
  "- *secret*",
  "- *token*",
  "- *.key",
  "- *.env",
  "- *.log",
  "- *.pdb",
  "- **/Backups/**",
  "- **/backups/**",
  "+ **",
].join("\n");

export class ColabService {
  private spec?: ColabCommandSpec;
  private cliVersion?: string;
  private detectPromise?: Promise<ColabState>;
  private detectedOnce = false;
  private authenticated = false;
  private authPendingUrl?: string;
  private authChild?: ChildProcess;
  private rcloneAuthChild?: ChildProcess;
  private assetSyncChild?: ChildProcess;
  private assetSyncCancelled = false;
  private assetSyncState: ColabAssetSyncState = { running: false, log: [] };
  private booting = false;
  private bootPhase?: string;
  private bootLog: string[] = [];
  private lastError?: string;
  private usage?: ColabUsageInfo;
  private sessionStartBalance?: number;
  private sessionStartedAt?: string;
  private sessions: ColabSessionInfo[] = [];
  private runner: ColabRunner;

  constructor(
    private deps: {
      store: Store;
      crypto: CryptoBox;
      emit: (event: AppEvent) => void;
      dataDir?: string;
      openExternal?: (url: string) => void;
      secretFallback?: (name: string) => string | undefined;
      runner?: ColabRunner;
      rcloneExec?: (
        args: string[],
        opts?: { timeoutMs?: number },
      ) => Promise<{ code: number; stdout: string; stderr: string }>;
      // How long a VM told to shut itself down gets to finish its backup.
      selfStopWaitMs?: number;
      selfStopPollMs?: number;
    },
  ) {
    this.runner = deps.runner ?? defaultColabRunner;
  }

  private storedConfig(): StoredColabConfig {
    try {
      const saved = this.deps.store.get<StoredColabConfig>("colab-config", "colab");
      const merged = { ...DEFAULT_CONFIG, ...saved };
      if ((saved.idlePolicy ?? 1) < COLAB_IDLE_POLICY) {
        if (merged.idleMinutes === 25)
          merged.idleMinutes = DEFAULT_CONFIG.idleMinutes;
        merged.idlePolicy = COLAB_IDLE_POLICY;
      }
      return merged;
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  private storedSecrets(): StoredColabSecrets {
    const raw = this.deps.store.secret("colab-boot-secrets");
    if (!raw) return {};
    try {
      return JSON.parse(this.deps.crypto.decrypt(raw)) as StoredColabSecrets;
    } catch {
      return {};
    }
  }

  private resolveSecret(
    key: keyof StoredColabSecrets,
    secretNames: string[],
  ): { value: string; source?: "colab" | "secrets" } {
    const dedicated = this.storedSecrets()[key]?.trim();
    if (dedicated) return { value: dedicated, source: "colab" };
    for (const name of secretNames) {
      const v = this.deps.secretFallback?.(name)?.trim();
      if (v) return { value: v, source: "secrets" };
    }
    return { value: "" };
  }

  publicConfig(): ColabConfigPublic {
    const cfg = this.storedConfig();
    const vault = this.resolveSecret("vaultPassphrase", [
      "CODEBIT_VAULT_PASSPHRASE",
    ]);
    const ts = this.resolveTailscaleAuthKey();
    const gh = this.resolveSecret("githubToken", ["GITHUB_TOKEN"]);
    const rclone = this.resolveSecret("rcloneConf", ["RCLONE_CONF"]);
    return {
      gpu: cfg.gpu,
      highMem: cfg.highMem,
      fallbackGpu: cfg.fallbackGpu,
      repo: cfg.repo,
      branch: cfg.branch,
      tsHostname: cfg.tsHostname,
      idleMinutes: cfg.idleMinutes,
      hasVaultPassphrase: !!vault.value,
      hasTsAuthKey: !!ts.value,
      hasGithubToken: !!gh.value,
      hasRcloneConf: !!rclone.value,
      vaultPassphraseSource: vault.source,
      tsAuthKeySource: ts.source,
      githubTokenSource: gh.source,
      rcloneConfSource: rclone.source,
    };
  }

  private resolveTailscaleAuthKey(): {
    value: string;
    source?: "colab" | "secrets";
  } {
    const dedicated = this.storedSecrets().tsAuthKey?.trim();
    if (dedicated) return { value: dedicated, source: "colab" };
    for (const name of ["TS_AUTHKEY", "COLAB_TAILSCALE"]) {
      const v = this.deps.secretFallback?.(name)?.trim();
      if (v && !v.startsWith("tskey-api-")) {
        return { value: v, source: "secrets" };
      }
    }
    return { value: "" };
  }

  state(): ColabState {
    return {
      cliInstalled: !!this.spec,
      cliPath: this.spec
        ? [this.spec.bin, ...this.spec.prefixArgs].join(" ")
        : undefined,
      cliVersion: this.cliVersion,
      authenticated: this.authenticated,
      authPendingUrl: this.authPendingUrl,
      booting: this.booting,
      bootPhase: this.bootPhase,
      bootLog: [...this.bootLog],
      lastError: this.lastError,
      usage: this.usage ? { ...this.usage } : undefined,
      sessionStartBalance: this.sessionStartBalance,
      sessionStartedAt: this.sessionStartedAt,
      sessions: [...this.sessions],
      config: this.publicConfig(),
      assetSync: {
        ...this.assetSyncState,
        log: [...this.assetSyncState.log],
      },
    };
  }

  private broadcast() {
    this.deps.emit({ type: "colab", state: this.state() });
  }

  private pushLog(line: string) {
    // Never leak server tokens or secret assignments into logs.
    if (
      line.includes("CODEBIT_READY_TOKEN=") ||
      /Token de acesso:/i.test(line)
    ) {
      return;
    }
    const clean = line
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
      .replace(/\r/g, "")
      .trimEnd();
    if (!clean) return;
    this.bootLog.push(clean.slice(0, 1200));
    if (this.bootLog.length > 160) {
      this.bootLog.splice(0, this.bootLog.length - 160);
    }
    this.broadcast();
  }

  async ensureCli(): Promise<ColabCommandSpec> {
    if (this.spec) return this.spec;
    const found = await this.runner.detect();
    this.spec = found.spec;
    this.cliVersion = found.version;
    if (!this.spec) {
      throw new Error(
        "google-colab-cli não encontrado. Instale com: pip install google-colab-cli",
      );
    }
    return this.spec;
  }

  async detect(): Promise<ColabState> {
    if (this.detectPromise) return this.detectPromise;
    this.detectPromise = (async () => {
      const found = await this.runner.detect();
      this.spec = found.spec;
      this.cliVersion = found.version;
      this.detectedOnce = true;
      this.broadcast();
      return this.state();
    })().finally(() => {
      this.detectPromise = undefined;
    });
    return this.detectPromise;
  }

  async readyState(): Promise<ColabState> {
    if (!this.detectedOnce) {
      return this.detect();
    }
    return this.state();
  }

  saveConfig(input: {
    gpu?: ColabGpuType;
    highMem?: boolean;
    fallbackGpu?: boolean;
    repo?: string;
    branch?: string;
    tsHostname?: string;
    idleMinutes?: number;
    vaultPassphrase?: string;
    tsAuthKey?: string;
    githubToken?: string;
    rcloneConf?: string;
    clearVaultPassphrase?: boolean;
    clearTsAuthKey?: boolean;
    clearGithubToken?: boolean;
    clearRcloneConf?: boolean;
  }): ColabState {
    const cur = this.storedConfig();
    const next: StoredColabConfig = {
      id: "colab",
      gpu: input.gpu ?? cur.gpu,
      highMem: input.highMem ?? cur.highMem,
      fallbackGpu: input.fallbackGpu ?? cur.fallbackGpu,
      repo: input.repo?.trim() || cur.repo,
      branch: input.branch?.trim() || cur.branch,
      tsHostname: input.tsHostname?.trim() || cur.tsHostname,
      idleMinutes:
        input.idleMinutes !== undefined
          ? Math.max(0, Math.min(240, Math.round(input.idleMinutes)))
          : cur.idleMinutes,
      idlePolicy: COLAB_IDLE_POLICY,
    };
    this.deps.store.put("colab-config", next);

    const secrets = this.storedSecrets();
    let secretsChanged = false;
    const applySecret = (
      field: keyof StoredColabSecrets,
      value?: string,
      clear?: boolean,
    ) => {
      if (clear) {
        delete secrets[field];
        secretsChanged = true;
      } else if (typeof value === "string" && value.trim()) {
        secrets[field] = value.trim();
        secretsChanged = true;
      }
    };
    applySecret("vaultPassphrase", input.vaultPassphrase, input.clearVaultPassphrase);
    applySecret("tsAuthKey", input.tsAuthKey, input.clearTsAuthKey);
    applySecret("githubToken", input.githubToken, input.clearGithubToken);
    applySecret("rcloneConf", input.rcloneConf, input.clearRcloneConf);

    if (secretsChanged) {
      this.deps.store.setSecret(
        "colab-boot-secrets",
        this.deps.crypto.encrypt(JSON.stringify(secrets)),
      );
    }
    this.broadcast();
    return this.state();
  }

  // Exports a compact gzip+base64url QR bundle so the Android APK can import
  // boot secrets (Drive rclone, Tailscale key, CLI vault passphrase) in 1 scan
  // and boot/stop Colab VMs autonomously even when the PC is off.
  exportMobileBundle(): { uri: string; hasRclone: boolean; hasTailscale: boolean; hasVault: boolean } {
    const cfg = this.storedConfig();
    const tsAuthKey = this.resolveTailscaleAuthKey().value;
    const vaultPassphrase = this.resolveSecret("vaultPassphrase", [
      "CODEBIT_VAULT_PASSPHRASE",
    ]).value;
    const githubToken = this.resolveSecret("githubToken", ["GITHUB_TOKEN"]).value;
    const rcloneRaw = this.resolveSecret("rcloneConf", ["RCLONE_CONF"]).value;
    const rcloneConf = rcloneRaw ? compactRcloneConfForQr(rcloneRaw) : "";

    // Omit default values and empty secrets so the QR stays compact and easy for phone cameras to scan.
    const compact: Record<string, unknown> = {};
    if (cfg.gpu !== DEFAULT_CONFIG.gpu) compact.gpu = cfg.gpu;
    if (cfg.highMem !== DEFAULT_CONFIG.highMem) compact.highMem = cfg.highMem;
    if (cfg.fallbackGpu !== DEFAULT_CONFIG.fallbackGpu) compact.fallbackGpu = cfg.fallbackGpu;
    if (cfg.repo !== DEFAULT_CONFIG.repo) compact.repo = cfg.repo;
    if (cfg.branch !== DEFAULT_CONFIG.branch) compact.branch = cfg.branch;
    if (cfg.tsHostname !== DEFAULT_CONFIG.tsHostname) compact.tsHostname = cfg.tsHostname;
    // Always sent: an APK that predates the one-hour default would keep its own.
    compact.idleMinutes = cfg.idleMinutes;
    if (tsAuthKey) compact.tsAuthKey = tsAuthKey;
    if (vaultPassphrase) compact.vaultPassphrase = vaultPassphrase;
    if (githubToken) compact.githubToken = githubToken;
    if (rcloneConf) compact.rcloneConf = rcloneConf;

    const encoded = gzipSync(Buffer.from(JSON.stringify(compact), "utf8"), {
      level: 9,
    }).toString("base64url");
    return {
      uri: `codebit-colab://v1/${encoded}`,
      hasRclone: !!rcloneConf,
      hasTailscale: !!tsAuthKey,
      hasVault: !!vaultPassphrase,
    };
  }

  private async ensureRcloneBinary(): Promise<string> {
    const exe = process.platform === "win32" ? "rclone.exe" : "rclone";
    const toolDir = join(
      this.deps.dataDir || join(homedir(), ".codebit-tools"),
      "tools",
      "rclone",
    );
    const localBin = join(toolDir, exe);
    if (existsSync(localBin)) return localBin;

    const onPath = await runSubprocess(exe, ["--version"], { timeoutMs: 5000 });
    if (onPath.code === 0) return exe;

    if (process.platform !== "win32") {
      throw new Error(
        "rclone não encontrado no PATH. Instale com: curl https://rclone.org/install.sh | sudo bash",
      );
    }

    mkdirSync(toolDir, { recursive: true });
    const scratch = mkdtempSync(join(tmpdir(), "codebit-rclone-dl-"));
    try {
      const zipPath = join(scratch, "rclone.zip");
      const extractDir = join(scratch, "unzipped");
      const resp = await fetch(
        "https://downloads.rclone.org/rclone-current-windows-amd64.zip",
      );
      if (!resp.ok) {
        throw new Error(`Falha ao baixar rclone oficial (HTTP ${resp.status}).`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      writeFileSync(zipPath, buf);
      const unzip = await runSubprocess(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
        ],
        { timeoutMs: 60_000 },
      );
      if (unzip.code !== 0) {
        throw new Error(
          `Falha ao extrair rclone.zip: ${(unzip.stderr || unzip.stdout).trim()}`,
        );
      }
      let foundExe = "";
      for (const entry of readdirSync(extractDir)) {
        const candidate = join(extractDir, entry, "rclone.exe");
        if (existsSync(candidate)) {
          foundExe = candidate;
          break;
        }
      }
      if (!foundExe) {
        throw new Error("rclone.exe não encontrado dentro do pacote baixado.");
      }
      copyFileSync(foundExe, localBin);
      return localBin;
    } finally {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* Ignore cleanup errors. */
      }
    }
  }

  private async runRclone(
    args: string[],
    timeoutMs = 30_000,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    if (this.deps.rcloneExec) {
      return this.deps.rcloneExec(args, { timeoutMs });
    }
    const bin = await this.ensureRcloneBinary();
    const res = await runSubprocess(bin, args, { timeoutMs });
    return { code: res.code, stdout: res.stdout, stderr: res.stderr };
  }

  async testRclone(overrideConf?: string): Promise<{
    ok: boolean;
    remote?: string;
    hasRefreshToken?: boolean;
    totalBytes?: number;
    usedBytes?: number;
    freeBytes?: number;
    error?: string;
  }> {
    const raw =
      overrideConf?.trim() ||
      this.resolveSecret("rcloneConf", ["RCLONE_CONF"]).value;
    if (!raw) {
      return {
        ok: false,
        hasRefreshToken: false,
        error: "Nenhum RCLONE_CONF configurado ainda.",
      };
    }
    const normalized = normalizeRcloneConf(raw);
    const hasRefreshToken = rcloneConfHasRefreshToken(normalized);
    // When a refresh_token is present, test the QR-compacted config (expired access_token)
    // so rclone performs a real refresh_token exchange right now and proves it works on Colab/APK.
    const testConf = hasRefreshToken
      ? compactRcloneConfForQr(normalized)
      : normalized;
    const m = /^\[([^\]]+)\]/m.exec(normalized);
    const remote = m ? m[1].trim() : "gdrive";
    const scratch = mkdtempSync(join(tmpdir(), "codebit-rclone-test-"));
    const confPath = join(scratch, "rclone.conf");
    try {
      writeFileSync(confPath, testConf + "\n", { encoding: "utf8", mode: 0o600 });
      const res = await this.runRclone(
        [
          "about",
          `${remote}:`,
          "--json",
          "--config",
          confPath,
          "--retries",
          "1",
          "--low-level-retries",
          "2",
          "--timeout",
          "12s",
          "--contimeout",
          "10s",
        ],
        30_000,
      );
      if (res.code !== 0) {
        return {
          ok: false,
          remote,
          hasRefreshToken,
          error: formatRcloneDriveHint(res.stderr || res.stdout),
        };
      }
      let totalBytes: number | undefined;
      let usedBytes: number | undefined;
      let freeBytes: number | undefined;
      try {
        const parsed = JSON.parse(res.stdout) as {
          total?: number;
          used?: number;
          free?: number;
        };
        totalBytes = parsed.total;
        usedBytes = parsed.used;
        freeBytes = parsed.free;
      } catch {
        /* Some Drive configs omit quota JSON. */
      }
      if (!hasRefreshToken) {
        return {
          ok: false,
          remote,
          hasRefreshToken: false,
          totalBytes,
          usedBytes,
          freeBytes,
          error:
            'Atenção: este RCLONE_CONF funciona agora, mas NÃO possui refresh_token e vai expirar em 1 hora! Clique em "Conectar Google Drive (1 clique)" para gerar um token fixo permanente.',
        };
      }
      return { ok: true, remote, hasRefreshToken: true, totalBytes, usedBytes, freeBytes };
    } catch (e) {
      return { ok: false, remote, hasRefreshToken, error: (e as Error).message };
    } finally {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* Ignore cleanup errors. */
      }
    }
  }

  cancelRcloneAuthorize(): void {
    if (this.rcloneAuthChild) {
      try {
        this.rcloneAuthChild.kill();
      } catch {
        /* Ignore. */
      }
      this.rcloneAuthChild = undefined;
    }
  }

  detectLocalAssetPaths(): ColabLocalAssetPaths {
    const pickFirst = (candidates: string[], fallback: string) =>
      candidates.find((p) => existsSync(p)) || fallback;
    const home = homedir();
    return {
      erGamePath: pickFirst(
        [
          "D:\\SteamLibrary\\steamapps\\common\\ELDEN RING\\Game",
          "C:\\Program Files (x86)\\Steam\\steamapps\\common\\ELDEN RING\\Game",
        ],
        "D:\\SteamLibrary\\steamapps\\common\\ELDEN RING\\Game",
      ),
      smithboxPath: pickFirst(
        [
          process.env.SMITHBOX_DIR || "",
          join(home, "OneDrive", "Documentos", "Smithbox"),
          join(home, "OneDrive", "Documents", "Smithbox"),
          join(home, "Documents", "Smithbox"),
          "D:\\AI\\GameDev\\tools\\Smithbox",
        ].filter(Boolean),
        join(home, "OneDrive", "Documentos", "Smithbox"),
      ),
      videoWorksPath: pickFirst(["D:\\Video Works"], "D:\\Video Works"),
      bodyrefPath: pickFirst(
        ["D:\\AI\\GameDev\\Bodyref"],
        "D:\\AI\\GameDev\\Bodyref",
      ),
      docsPath: pickFirst(
        ["D:\\AI\\GameDev\\docs\\elden-ring"],
        "D:\\AI\\GameDev\\docs\\elden-ring",
      ),
      erpatchPath: pickFirst(
        ["D:\\AI\\GameDev\\tools\\modding\\erpatch"],
        "D:\\AI\\GameDev\\tools\\modding\\erpatch",
      ),
      generatedLocalPath: "D:\\AI\\GameDev\\generated-assets",
    };
  }

  private pushAssetLog(line: string) {
    const clean = line
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
      .replace(/\r/g, "")
      .trim();
    if (!clean) return;
    if (/Transferred:/i.test(clean) && /\d+\s*%/.test(clean)) {
      this.assetSyncState.progress = clean.slice(0, 220);
      this.broadcast();
      return;
    }
    this.assetSyncState.log.push(clean.slice(0, 400));
    if (this.assetSyncState.log.length > 120) {
      this.assetSyncState.log.splice(0, this.assetSyncState.log.length - 120);
    }
    this.broadcast();
  }

  cancelAssetSync(): ColabState {
    this.assetSyncCancelled = true;
    if (this.assetSyncChild) {
      try {
        this.assetSyncChild.kill();
      } catch {
        /* Ignore. */
      }
      this.assetSyncChild = undefined;
    }
    if (this.assetSyncState.running) {
      this.assetSyncState.running = false;
      this.assetSyncState.phase = "Cancelado";
      this.assetSyncState.lastError = "Sincronização cancelada pelo usuário.";
      this.pushAssetLog("[codebit] Sincronização cancelada.");
    }
    this.broadcast();
    return this.state();
  }

  private async runRcloneStream(
    args: string[],
  ): Promise<{ code: number; stderr: string }> {
    if (this.deps.rcloneExec) {
      const res = await this.deps.rcloneExec(args, { timeoutMs: 3600_000 });
      for (const l of (res.stdout + "\n" + res.stderr).split(/\r?\n/)) {
        if (l.trim()) this.pushAssetLog(l);
      }
      return { code: res.code, stderr: res.stderr };
    }
    const bin = await this.ensureRcloneBinary();
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.assetSyncChild = child;
      let errTail = "";
      let outBuf = "";
      let errBuf = "";
      const feed = (chunk: string, isErr: boolean) => {
        if (isErr) {
          errTail = (errTail + chunk).slice(-4000);
          errBuf += chunk;
          const lines = errBuf.split(/\r?\n/);
          errBuf = lines.pop() ?? "";
          for (const l of lines) this.pushAssetLog(l);
        } else {
          outBuf += chunk;
          const lines = outBuf.split(/\r?\n/);
          outBuf = lines.pop() ?? "";
          for (const l of lines) this.pushAssetLog(l);
        }
      };
      child.stdout?.on("data", (d: Buffer) => feed(d.toString("utf8"), false));
      child.stderr?.on("data", (d: Buffer) => feed(d.toString("utf8"), true));
      child.on("error", (err) => {
        if (this.assetSyncChild === child) this.assetSyncChild = undefined;
        reject(err);
      });
      child.on("close", (code) => {
        if (this.assetSyncChild === child) this.assetSyncChild = undefined;
        if (outBuf.trim()) this.pushAssetLog(outBuf);
        if (errBuf.trim()) this.pushAssetLog(errBuf);
        resolve({ code: code ?? 1, stderr: errTail });
      });
    });
  }

  // Additive (`rclone copy`) upload from PC -> Google Drive (MyDrive/CodebitCloud).
  // Never deletes files created by the Colab VM on Drive.
  async pushAssetsToDrive(opts: {
    includeSmithbox?: boolean;
    includeQuadro?: boolean;
    includeEldenRing?: boolean;
    erGamePath?: string;
    smithboxPath?: string;
    videoWorksPath?: string;
  }): Promise<ColabState> {
    if (this.assetSyncState.running) {
      throw new Error("Já existe uma sincronização com o Google Drive em andamento.");
    }
    const rawConf = this.resolveSecret("rcloneConf", ["RCLONE_CONF"]).value;
    if (!rawConf) {
      throw new Error(
        "Configure o Google Drive (RCLONE_CONF) primeiro em Segredos de boot.",
      );
    }
    const normalized = normalizeRcloneConf(rawConf);
    const m = /^\[([^\]]+)\]/m.exec(normalized);
    const remote = m ? m[1].trim() : "gdrive";
    const defaults = this.detectLocalAssetPaths();

    const includeSmithbox = opts.includeSmithbox ?? true;
    const includeQuadro = opts.includeQuadro ?? true;
    const includeEldenRing = opts.includeEldenRing ?? true;
    if (!includeSmithbox && !includeQuadro && !includeEldenRing) {
      throw new Error("Selecione ao menos um pacote para enviar ao Google Drive.");
    }

    const jobs: Array<{
      label: string;
      src: string;
      dst: string;
      filter?: string;
      optional?: boolean;
    }> = [];

    if (includeSmithbox) {
      const sbPath = opts.smithboxPath?.trim() || defaults.smithboxPath;
      if (existsSync(sbPath)) {
        jobs.push({
          label: "Smithbox (Defs/EMEDF/TAE/DLLs)",
          src: sbPath,
          dst: `${remote}:CodebitCloud/assets/Smithbox`,
          filter: SMITHBOX_FILTERS,
        });
      }
      if (existsSync(defaults.bodyrefPath)) {
        jobs.push({
          label: "Bodyref v003 (armaduras)",
          src: defaults.bodyrefPath,
          dst: `${remote}:CodebitCloud/assets/Bodyref`,
          optional: true,
        });
      }
      if (existsSync(defaults.docsPath)) {
        jobs.push({
          label: "Docs técnicos Elden Ring",
          src: defaults.docsPath,
          dst: `${remote}:CodebitCloud/assets/docs/elden-ring`,
          optional: true,
        });
      }
      if (existsSync(defaults.erpatchPath)) {
        jobs.push({
          label: "Ferramenta erpatch",
          src: defaults.erpatchPath,
          dst: `${remote}:CodebitCloud/assets/tools/erpatch`,
          optional: true,
        });
      }
    }

    if (includeQuadro) {
      const vwPath = opts.videoWorksPath?.trim() || defaults.videoWorksPath;
      if (!existsSync(vwPath)) {
        throw new Error(`Pasta do Quadro não encontrada: ${vwPath}`);
      }
      jobs.push({
        label: "Assets reutilizáveis do Quadro (D:\\Video Works)",
        src: vwPath,
        dst: `${remote}:CodebitCloud/quadro-assets`,
        filter: QUADRO_REUSABLE_FILTERS,
      });
    }

    if (includeEldenRing) {
      const erPath = opts.erGamePath?.trim() || defaults.erGamePath;
      if (!existsSync(erPath)) {
        throw new Error(`Pasta descompactada do Elden Ring não encontrada: ${erPath}`);
      }
      jobs.push({
        label: "Elden Ring descompactado (Essencial modding ~13,4 GB)",
        src: erPath,
        dst: `${remote}:CodebitCloud/elden-ring/Game`,
        filter: ELDEN_RING_ESSENTIAL_FILTERS,
      });
    }

    if (jobs.length === 0) {
      throw new Error("Nenhuma das pastas selecionadas foi encontrada neste PC.");
    }

    this.assetSyncCancelled = false;
    this.assetSyncState = {
      running: true,
      direction: "push",
      phase: "Preparando rclone…",
      progress: undefined,
      log: [],
      lastError: undefined,
    };
    this.broadcast();

    const scratch = mkdtempSync(join(tmpdir(), "codebit-assets-sync-"));
    const confPath = join(scratch, "rclone.conf");
    try {
      writeFileSync(confPath, normalized + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      for (let i = 0; i < jobs.length; i++) {
        if (this.assetSyncCancelled) break;
        const job = jobs[i];
        this.assetSyncState.phase = `[${i + 1}/${jobs.length}] Enviando ${job.label}…`;
        this.assetSyncState.progress = undefined;
        this.pushAssetLog(
          `[codebit] [${i + 1}/${jobs.length}] Copiando ${job.label} -> ${job.dst}`,
        );
        const args = [
          "copy",
          job.src,
          job.dst,
          "--config",
          confPath,
          "--transfers",
          "6",
          "--checkers",
          "12",
          "--fast-list",
          "--drive-chunk-size",
          "64M",
          "--stats",
          "3s",
          "--stats-one-line",
          "--stats-log-level",
          "NOTICE",
        ];
        if (job.filter) {
          const filterFile = join(scratch, `filter-${i}.txt`);
          writeFileSync(filterFile, job.filter + "\n", "utf8");
          args.push("--filter-from", filterFile);
        }
        const res = await this.runRcloneStream(args);
        if (this.assetSyncCancelled) break;
        if (res.code !== 0) {
          throw new Error(
            formatRcloneDriveHint(
              res.stderr || `rclone copy falhou (código ${res.code}) em ${job.label}.`,
            ),
          );
        }
        this.pushAssetLog(`[codebit] Concluído: ${job.label}`);
      }

      if (!this.assetSyncCancelled) {
        this.assetSyncState.running = false;
        this.assetSyncState.phase = "Sincronização concluída!";
        this.assetSyncState.progress = undefined;
        this.assetSyncState.lastCompletedAt = new Date().toISOString();
        this.pushAssetLog(
          "[codebit] Todos os pacotes selecionados foram enviados ao Google Drive (MyDrive/CodebitCloud)!",
        );
      }
      this.broadcast();
      return this.state();
    } catch (e) {
      this.assetSyncState.running = false;
      this.assetSyncState.lastError = (e as Error).message;
      this.pushAssetLog(`[erro] ${this.assetSyncState.lastError}`);
      this.broadcast();
      throw e;
    } finally {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* Ignore cleanup errors. */
      }
    }
  }

  // Additive (`rclone copy --update`) download of new assets generated on the Colab VM back to PC.
  // Never overwrites newer local files and never deletes anything.
  async pullAssetsFromDrive(opts?: {
    videoWorksPath?: string;
    generatedLocalPath?: string;
  }): Promise<ColabState> {
    if (this.assetSyncState.running) {
      throw new Error("Já existe uma sincronização com o Google Drive em andamento.");
    }
    const rawConf = this.resolveSecret("rcloneConf", ["RCLONE_CONF"]).value;
    if (!rawConf) {
      throw new Error(
        "Configure o Google Drive (RCLONE_CONF) primeiro em Segredos de boot.",
      );
    }
    const normalized = normalizeRcloneConf(rawConf);
    const m = /^\[([^\]]+)\]/m.exec(normalized);
    const remote = m ? m[1].trim() : "gdrive";
    const defaults = this.detectLocalAssetPaths();
    const vwPath = opts?.videoWorksPath?.trim() || defaults.videoWorksPath;
    const genPath =
      opts?.generatedLocalPath?.trim() || defaults.generatedLocalPath;

    mkdirSync(vwPath, { recursive: true });
    mkdirSync(genPath, { recursive: true });

    this.assetSyncCancelled = false;
    this.assetSyncState = {
      running: true,
      direction: "pull",
      phase: "Baixando novos assets da VM (Drive → PC)…",
      progress: undefined,
      log: [],
      lastError: undefined,
    };
    this.broadcast();

    const scratch = mkdtempSync(join(tmpdir(), "codebit-assets-pull-"));
    const confPath = join(scratch, "rclone.conf");
    try {
      writeFileSync(confPath, normalized + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      const pulls = [
        {
          label: "Novos assets do Quadro (quadro-assets → Video Works)",
          src: `${remote}:CodebitCloud/quadro-assets`,
          dst: vwPath,
        },
        {
          label: "Novos assets gerados na VM (generated-assets)",
          src: `${remote}:CodebitCloud/generated-assets`,
          dst: genPath,
        },
      ];
      for (let i = 0; i < pulls.length; i++) {
        if (this.assetSyncCancelled) break;
        const job = pulls[i];
        this.assetSyncState.phase = `[${i + 1}/${pulls.length}] ${job.label}…`;
        this.assetSyncState.progress = undefined;
        this.pushAssetLog(`[codebit] Baixando ${job.src} -> ${job.dst}`);
        const res = await this.runRcloneStream([
          "copy",
          job.src,
          job.dst,
          "--config",
          confPath,
          "--update",
          "--transfers",
          "6",
          "--checkers",
          "12",
          "--fast-list",
          "--stats",
          "3s",
          "--stats-one-line",
          "--stats-log-level",
          "NOTICE",
        ]);
        if (this.assetSyncCancelled) break;
        if (res.code !== 0) {
          // Ignore missing folder on Drive for generated-assets before first VM write.
          if (/directory not found/i.test(res.stderr)) {
            this.pushAssetLog(
              `[codebit] Pasta ainda não criada no Drive (${job.src}); pulando.`,
            );
            continue;
          }
          throw new Error(
            formatRcloneDriveHint(
              res.stderr || `rclone copy falhou (código ${res.code}).`,
            ),
          );
        }
      }
      if (!this.assetSyncCancelled) {
        this.assetSyncState.running = false;
        this.assetSyncState.phase = "Download concluído!";
        this.assetSyncState.progress = undefined;
        this.assetSyncState.lastCompletedAt = new Date().toISOString();
        this.pushAssetLog("[codebit] Novos assets da VM sincronizados no PC!");
      }
      this.broadcast();
      return this.state();
    } catch (e) {
      this.assetSyncState.running = false;
      this.assetSyncState.lastError = (e as Error).message;
      this.pushAssetLog(`[erro] ${this.assetSyncState.lastError}`);
      this.broadcast();
      throw e;
    } finally {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* Ignore cleanup errors. */
      }
    }
  }

  async authorizeRclone(opts?: {
    clientId?: string;
    clientSecret?: string;
  }): Promise<{
    ok: boolean;
    state: ColabState;
    totalBytes?: number;
    usedBytes?: number;
    freeBytes?: number;
    error?: string;
  }> {
    this.cancelRcloneAuthorize();
    const clientId = opts?.clientId?.trim() || "";
    const clientSecret = opts?.clientSecret?.trim() || "";
    if ((clientId && !clientSecret) || (!clientId && clientSecret)) {
      throw new Error(
        "Informe tanto o client_id quanto o client_secret (ou deixe ambos em branco).",
      );
    }
    const baseAuthArgs =
      clientId && clientSecret
        ? ["authorize", "drive", clientId, clientSecret]
        : ["authorize", "drive"];

    let combined = "";
    if (this.deps.rcloneExec) {
      const res = await this.deps.rcloneExec(baseAuthArgs, {
        timeoutMs: 180_000,
      });
      if (res.code !== 0) {
        throw new Error(
          formatRcloneDriveHint(
            res.stderr || res.stdout || "Autorização do Google Drive falhou.",
          ),
        );
      }
      combined = res.stdout + "\n" + res.stderr;
    } else {
      const bin = await this.ensureRcloneBinary();
      combined = await new Promise<string>((resolve, reject) => {
        // Use --auth-no-open-browser so we can intercept rclone's local /auth redirect
        // and append prompt=consent — guaranteeing Google ALWAYS issues a permanent refresh_token
        // even if the user previously authorized rclone on their Google account.
        const args = this.deps.openExternal
          ? [...baseAuthArgs, "--auth-no-open-browser"]
          : baseAuthArgs;
        const child = spawn(bin, args, {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        this.rcloneAuthChild = child;
        let out = "";
        let err = "";
        let browserOpened = false;
        const timer = setTimeout(() => {
          this.cancelRcloneAuthorize();
          reject(
            new Error(
              "Tempo esgotado aguardando autorização do Google Drive no navegador (3 min).",
            ),
          );
        }, 180_000);
        const maybeOpenAuthBrowser = (chunk: string) => {
          if (browserOpened || !this.deps.openExternal) return;
          const m = /http:\/\/127\.0\.0\.1:\d+\/auth\S+/.exec(chunk);
          if (!m) return;
          browserOpened = true;
          const localUrl = m[0];
          void (async () => {
            try {
              const resp = await fetch(localUrl, { redirect: "manual" });
              const loc = resp.headers.get("location") || "";
              if (loc.startsWith("https://accounts.google.com/")) {
                const u = new URL(loc);
                u.searchParams.set("prompt", "consent");
                u.searchParams.set("access_type", "offline");
                this.deps.openExternal?.(u.toString());
                return;
              }
            } catch {
              /* Fallback to rclone's local redirect URL. */
            }
            this.deps.openExternal?.(localUrl);
          })();
        };
        child.stdout?.on("data", (d: Buffer) => {
          const text = d.toString("utf8");
          out += text;
          maybeOpenAuthBrowser(text);
        });
        child.stderr?.on("data", (d: Buffer) => {
          const text = d.toString("utf8");
          err += text;
          maybeOpenAuthBrowser(text);
        });
        child.on("error", (e) => {
          clearTimeout(timer);
          if (this.rcloneAuthChild === child) this.rcloneAuthChild = undefined;
          reject(e);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (this.rcloneAuthChild === child) this.rcloneAuthChild = undefined;
          if (code === 0) {
            resolve(out + "\n" + err);
          } else {
            reject(
              new Error(
                err.trim() ||
                  "Autorização do Google Drive cancelada ou interrompida.",
              ),
            );
          }
        });
      });
    }

    const tokenJson = extractRcloneAuthorizeToken(combined);
    if (!tokenJson) {
      throw new Error(
        "O rclone concluiu, mas não retornou um token JSON válido do Google Drive.",
      );
    }
    const confLines = ["[gdrive]", "type = drive", "scope = drive"];
    if (clientId && clientSecret) {
      confLines.push(`client_id = ${clientId}`);
      confLines.push(`client_secret = ${clientSecret}`);
    }
    confLines.push(`token = ${tokenJson}`);
    const rcloneConf = confLines.join("\n");
    if (!rcloneConfHasRefreshToken(rcloneConf)) {
      throw new Error(
        "O Google não emitiu um refresh_token permanente (provavelmente o rclone já estava autorizado antes). Remova o acesso do rclone em https://myaccount.google.com/permissions e clique em Conectar Google Drive novamente.",
      );
    }
    this.saveConfig({ rcloneConf });
    const tested = await this.testRclone();
    return {
      ok: tested.ok,
      state: this.state(),
      totalBytes: tested.totalBytes,
      usedBytes: tested.usedBytes,
      freeBytes: tested.freeBytes,
      error: tested.error,
    };
  }

  async refresh(): Promise<ColabState> {
    try {
      const spec = await this.ensureCli();
      const prevAssignments = this.usage?.assignmentsCount ?? 0;
      const usageRes = await this.runner.run(spec, ["--auth", "oauth2", "usage"], {
        timeoutMs: 20_000,
        abortOnAuthPrompt: true,
      });
      if (usageRes.needsAuth) {
        this.authenticated = false;
        this.lastError = undefined;
        this.broadcast();
        return this.state();
      }
      if (usageRes.code !== 0) {
        this.lastError =
          usageRes.stderr.trim() ||
          usageRes.stdout.trim() ||
          "Falha ao consultar Compute Units no Google Colab.";
        this.broadcast();
        return this.state();
      }
      const parsedUsage = parseColabUsage(usageRes.stdout + "\n" + usageRes.stderr);
      if (parsedUsage) {
        this.authenticated = true;
        this.usage = parsedUsage;
        this.lastError = undefined;
        if (
          parsedUsage.assignmentsCount > 0 &&
          (this.sessionStartBalance === undefined || prevAssignments === 0)
        ) {
          this.sessionStartBalance = parsedUsage.currentBalance;
          this.sessionStartedAt = new Date().toISOString();
        } else if (parsedUsage.assignmentsCount === 0) {
          this.sessionStartBalance = undefined;
          this.sessionStartedAt = undefined;
        }
      }

      const sessRes = await this.runner.run(
        spec,
        ["--auth", "oauth2", "sessions"],
        { timeoutMs: 20_000, abortOnAuthPrompt: true },
      );
      if (sessRes.code === 0) {
        this.sessions = parseColabSessions(sessRes.stdout + "\n" + sessRes.stderr);
      }
    } catch (e) {
      this.lastError = (e as Error).message;
    }
    this.broadcast();
    return this.state();
  }

  async startAuth(): Promise<{ url?: string; alreadyAuthenticated: boolean }> {
    const spec = await this.ensureCli();
    this.cancelAuth();
    this.lastError = undefined;

    return new Promise((resolve, reject) => {
      const child = this.runner.spawnInteractive(spec, [
        "--auth",
        "oauth2",
        "usage",
      ]);
      this.authChild = child;
      let combined = "";
      let resolved = false;

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          this.cancelAuth();
          reject(
            new Error(
              "Tempo esgotado aguardando URL de autenticação do Google Colab.",
            ),
          );
        }
      }, 20_000);

      const handleChunk = (text: string) => {
        combined += text;
        const urlMatch = AUTH_URL_RE.exec(combined);
        if (urlMatch && !resolved) {
          resolved = true;
          clearTimeout(timer);
          this.authPendingUrl = urlMatch[0];
          this.broadcast();
          resolve({ url: this.authPendingUrl, alreadyAuthenticated: false });
        }
      };

      child.stdout?.on("data", (d: Buffer) => handleChunk(d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => handleChunk(d.toString("utf8")));
      child.on("error", (err) => {
        clearTimeout(timer);
        this.authChild = undefined;
        if (!resolved) {
          resolved = true;
          reject(err);
        }
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (this.authChild === child) this.authChild = undefined;
        if (!resolved) {
          resolved = true;
          const usage = parseColabUsage(combined);
          if (code === 0 && usage) {
            this.authenticated = true;
            this.usage = usage;
            this.authPendingUrl = undefined;
            this.broadcast();
            resolve({ alreadyAuthenticated: true });
          } else {
            reject(
              new Error(
                combined.trim() ||
                  "Não foi possível iniciar o login do Google Colab.",
              ),
            );
          }
        }
      });
    });
  }

  async completeAuth(code: string): Promise<ColabState> {
    const trimmed = code.trim();
    if (!trimmed) throw new Error("Cole o código de autorização exibido pelo Google.");
    const child = this.authChild;
    if (!child || !child.stdin) {
      throw new Error("Nenhum login em andamento. Clique em Conectar conta Google novamente.");
    }

    await new Promise<void>((resolve, reject) => {
      let out = "";
      const onData = (d: Buffer) => {
        out += d.toString("utf8");
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* Ignore. */
        }
        reject(new Error("Tempo esgotado validando o código de autorização."));
      }, 30_000);
      child.once("close", (exitCode) => {
        clearTimeout(timer);
        this.authChild = undefined;
        this.authPendingUrl = undefined;
        if (exitCode === 0) {
          this.authenticated = true;
          const usage = parseColabUsage(out);
          if (usage) this.usage = usage;
          resolve();
        } else {
          reject(
            new Error(
              out.trim() ||
                "Código de autorização recusado ou expirado. Tente novamente.",
            ),
          );
        }
      });
      child.stdin!.write(trimmed + "\n");
      child.stdin!.end();
    });

    return this.refresh();
  }

  cancelAuth(): ColabState {
    if (this.authChild) {
      try {
        this.authChild.kill();
      } catch {
        /* Ignore. */
      }
      this.authChild = undefined;
    }
    this.authPendingUrl = undefined;
    this.broadcast();
    return this.state();
  }

  async startVm(opts?: {
    gpu?: ColabGpuType;
    highMem?: boolean;
    fallbackGpu?: boolean;
    sessionName?: string;
  }): Promise<ColabBootResult> {
    if (this.booting) {
      throw new Error("Já existe um boot de VM Colab em andamento.");
    }
    const spec = await this.ensureCli();
    const cfg = this.storedConfig();
    const sessionName = opts?.sessionName?.trim() || "codebit";
    const requestedGpu = opts?.gpu ?? cfg.gpu;
    const highMem = opts?.highMem ?? cfg.highMem;
    const allowFallback = opts?.fallbackGpu ?? cfg.fallbackGpu;

    this.booting = true;
    this.bootLog = [];
    this.lastError = undefined;
    this.bootPhase = "Consultando conta Google Colab…";
    this.broadcast();

    try {
      // Snapshot CU balance before provisioning to measure session burn.
      const preUsage = await this.runner.run(spec, ["--auth", "oauth2", "usage"], {
        timeoutMs: 20_000,
        abortOnAuthPrompt: true,
      });
      if (preUsage.needsAuth) {
        this.authenticated = false;
        throw new Error(
          "Conta Google Colab não autenticada. Clique em Conectar conta Google primeiro.",
        );
      }
      const parsedPre = parseColabUsage(preUsage.stdout + "\n" + preUsage.stderr);
      if (parsedPre) {
        this.authenticated = true;
        this.usage = parsedPre;
        this.sessionStartBalance = parsedPre.currentBalance;
        this.sessionStartedAt = new Date().toISOString();
      }

      // Fallback ordered by highest GPU VRAM first.
      const gpuQueue: ColabGpuType[] = [requestedGpu];
      if (allowFallback && requestedGpu === "G4") {
        gpuQueue.push("A100", "H100", "L4", "T4");
      } else if (allowFallback && requestedGpu === "A100") {
        gpuQueue.push("H100", "G4", "L4", "T4");
      } else if (allowFallback && requestedGpu === "H100") {
        gpuQueue.push("G4", "A100", "L4", "T4");
      } else if (allowFallback && requestedGpu === "L4") {
        gpuQueue.push("T4");
      }

      let allocatedGpu: ColabGpuType | undefined;
      let lastAllocError = "";

      for (const candidate of gpuQueue) {
        this.bootPhase =
          candidate === "CPU"
            ? "Provisionando VM Colab (CPU)…"
            : `Provisionando VM Colab (${candidate})…`;
        this.pushLog(`[codebit] Solicitando runtime ${candidate} (sessão '${sessionName}')…`);

        const args = ["--auth", "oauth2", "new", "-s", sessionName];
        if (candidate !== "CPU") args.push("--gpu", candidate);
        if (highMem || (allowFallback && candidate === "A100")) {
          args.push("--high-mem");
        }

        const res = await this.runner.run(spec, args, {
          timeoutMs: 120_000,
          abortOnAuthPrompt: true,
          onLine: (line) => this.pushLog(line),
        });
        if (res.needsAuth) {
          this.authenticated = false;
          throw new Error("Sessão Google expirada. Autentique novamente.");
        }
        if (res.code === 0) {
          allocatedGpu = candidate;
          break;
        }
        lastAllocError = (res.stderr || res.stdout).trim();
        this.pushLog(
          `[codebit] ${candidate} indisponível (${lastAllocError.split(/\r?\n/)[0] || "sem capacidade"}).`,
        );
      }

      if (!allocatedGpu) {
        throw new Error(
          lastAllocError ||
            `Não foi possível alocar a VM Colab (${gpuQueue.join(" → ")}).`,
        );
      }

      return await this.runBootstrapOnSession(spec, sessionName, allocatedGpu);
    } catch (e) {
      this.lastError = (e as Error).message;
      this.pushLog(`[erro] ${this.lastError}`);
      throw e;
    } finally {
      this.booting = false;
      this.broadcast();
    }
  }

  // Re-runs Drive mount + git sync + bootstrap.sh on the ALREADY RUNNING Colab VM
  // without unassigning the GPU or allocating a new runtime.
  async restartService(
    sessionName = "codebit",
    endpoint?: string,
  ): Promise<ColabBootResult> {
    if (this.booting) {
      throw new Error("Já existe uma inicialização ou reinício em andamento.");
    }
    const spec = await this.ensureCli();
    const targetEndpoint =
      endpoint?.trim() ||
      this.sessions.find((s) => s.name === sessionName)?.endpoint ||
      (sessionName === "?" || sessionName === "codebit"
        ? this.sessions[0]?.endpoint
        : undefined);
    let effectiveName = sessionName;

    this.booting = true;
    this.bootLog = [];
    this.lastError = undefined;
    this.bootPhase = "Reiniciando Codebit na VM já ligada (mantendo GPU)…";
    this.pushLog(
      `[codebit] Reiniciando serviço na sessão ativa '${sessionName === "?" ? targetEndpoint || "externa" : sessionName}' sem desligar a VM…`,
    );
    this.broadcast();

    try {
      effectiveName = await this.adoptIfExternal(
        spec,
        sessionName,
        targetEndpoint,
      );

      const activeGpu =
        this.sessions.find(
          (s) =>
            (targetEndpoint && s.endpoint === targetEndpoint) ||
            s.name === sessionName,
        )?.hardware || this.storedConfig().gpu;
      return await this.runBootstrapOnSession(spec, effectiveName, activeGpu);
    } catch (e) {
      this.lastError = (e as Error).message;
      this.pushLog(`[erro] ${this.lastError}`);
      throw e;
    } finally {
      this.booting = false;
      this.broadcast();
    }
  }

  // A VM started from the Android APK or another PC is listed by colab-cli as
  // "[?]", with no local sessions.json entry. Adopting it as "codebit" lets
  // `colab exec` reach it. Returns the session name to use from here on.
  private async adoptIfExternal(
    spec: ColabCommandSpec,
    sessionName: string,
    targetEndpoint?: string,
  ): Promise<string> {
    const isExternal =
      sessionName === "?" ||
      (!!targetEndpoint &&
        !this.sessions.some(
          (s) => s.endpoint === targetEndpoint && s.name !== "?",
        ));
    if (!isExternal || !this.runner.runPython) return sessionName;
    this.pushLog(
      `[codebit] Adotando VM iniciada externamente (${targetEndpoint || "ativa"}) para controlar pelo Desktop…`,
    );
    const adoptPy = [
      "import sys",
      "from colab_cli.common import state",
      "from colab_cli.state import SessionState",
      "target = sys.argv[1] if len(sys.argv) > 1 else ''",
      "name = sys.argv[2] if len(sys.argv) > 2 else 'codebit'",
      "assignments = state.client.list_assignments()",
      "match = [a for a in assignments if not target or a.endpoint == target]",
      "if not match:",
      "    raise SystemExit(f'Nenhuma VM ativa encontrada para {target!r}.')",
      "a = match[0]",
      "s = SessionState(name=name, token=a.runtime_proxy_info.token, url=a.runtime_proxy_info.url, endpoint=a.endpoint, token_expires_at=a.runtime_proxy_info.expires_at(), variant=a.variant.name, accelerator=a.accelerator.value, machine_shape=a.machine_shape.name)",
      "state.store.add(s)",
      "print(f'[colab] Sessão externa {a.endpoint} adotada como {name}.', flush=True)",
    ].join("\n");
    const adoptRes = await this.runner.runPython(
      spec,
      adoptPy,
      [targetEndpoint || "", "codebit"],
      {
        timeoutMs: 30_000,
        abortOnAuthPrompt: true,
        onLine: (l) => this.pushLog(l),
      },
    );
    if (adoptRes.needsAuth) {
      this.authenticated = false;
      throw new Error("Sessão Google expirada. Autentique novamente.");
    }
    if (adoptRes.code !== 0) {
      throw new Error(
        (adoptRes.stderr || adoptRes.stdout).trim() ||
          "Não foi possível adotar a sessão externa do Colab.",
      );
    }
    return "codebit";
  }

  // Connects to a VM that is already running, whoever started it, without
  // touching its services: agents working there keep working.
  async attachVm(
    sessionName = "codebit",
    endpoint?: string,
  ): Promise<ColabBootResult> {
    if (this.booting) {
      throw new Error("Já existe uma inicialização ou reinício em andamento.");
    }
    const spec = await this.ensureCli();
    if (this.sessions.length === 0) await this.refresh();
    const targetEndpoint =
      endpoint?.trim() ||
      this.sessions.find((s) => s.name === sessionName)?.endpoint ||
      (sessionName === "?" || sessionName === "codebit"
        ? this.sessions[0]?.endpoint
        : undefined);
    const known = this.sessions.find((s) => s.endpoint === targetEndpoint);
    if (!known) {
      throw new Error(
        "Nenhuma VM ativa encontrada na sua conta Google Colab. Clique em Ligar VM.",
      );
    }

    this.booting = true;
    this.bootLog = [];
    this.lastError = undefined;
    this.bootPhase = "Conectando à VM que já está ligada…";
    this.pushLog(
      `[codebit] Conectando à VM ativa (${known.hardware} · ${known.endpoint}) sem reiniciar o serviço…`,
    );
    this.broadcast();

    try {
      const effectiveName = await this.adoptIfExternal(
        spec,
        known.name,
        known.endpoint,
      );
      let readyUrl = "";
      let readyDns = "";
      let readyToken = "";
      let readyGpu = known.hardware;
      let health = "";
      let protection = "";
      // A fresh tunnel token lets the VM's keeper reopen anything it lost.
      const creds = await this.readVmCredentials(
        spec,
        effectiveName,
        known.endpoint,
      );
      const execRes = await this.runner.run(
        spec,
        ["--auth", "oauth2", "exec", "-s", effectiveName, "--timeout", "90"],
        {
          stdin:
            buildColabAttachPython(this.storedConfig().tsHostname, creds) +
            "\n",
          timeoutMs: 120_000,
          abortOnAuthPrompt: true,
          onLine: (line) => {
            const plain = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").trim();
            if (plain.startsWith(READY_MARKERS.url))
              readyUrl = plain.slice(READY_MARKERS.url.length).trim();
            else if (plain.startsWith(READY_MARKERS.dns))
              readyDns = plain.slice(READY_MARKERS.dns.length).trim();
            else if (plain.startsWith(READY_MARKERS.token))
              readyToken = plain.slice(READY_MARKERS.token.length).trim();
            else if (plain.startsWith(READY_MARKERS.gpu))
              readyGpu =
                plain.slice(READY_MARKERS.gpu.length).trim() || known.hardware;
            else if (plain.startsWith(READY_MARKERS.health))
              health = plain.slice(READY_MARKERS.health.length).trim();
            else if (plain.startsWith(READY_MARKERS.protection))
              protection = plain
                .slice(READY_MARKERS.protection.length)
                .trim();
            else this.pushLog(plain);
          },
        },
      );
      if (execRes.needsAuth) {
        this.authenticated = false;
        throw new Error("Sessão Google expirada. Autentique novamente.");
      }
      if (execRes.code !== 0) {
        throw new Error(
          execRes.stderr.trim() ||
            "Não foi possível consultar a VM ativa no Colab.",
        );
      }
      const finalUrl = readyUrl || readyDns;
      if (health !== "ok" || !finalUrl || !readyToken) {
        throw new Error(
          "A VM está ligada, mas o Codebit não está respondendo nela. Use Reiniciar serviço (manter VM).",
        );
      }
      const vmProtected = protection.startsWith("protegida");
      this.bootPhase = "Conectado à VM!";
      this.pushLog(`[codebit] Codebit ativo em ${finalUrl}.`);
      this.pushLog(
        vmProtected
          ? `[codebit] Proteção contra a ociosidade do Colab ativa (${protection.split(":")[1] || "ok"} vigílias conectadas).`
          : `[aviso] VM sem proteção contra a ociosidade do Colab (${protection || "sem resposta"}): ela pode ser recolhida em ~20 min. Use Reiniciar serviço (manter VM).`,
      );
      return {
        url: finalUrl,
        dnsUrl: readyDns || undefined,
        token: readyToken,
        gpu: readyGpu,
        sessionName: effectiveName,
        vmProtected,
      };
    } catch (e) {
      this.lastError = (e as Error).message;
      this.pushLog(`[erro] ${this.lastError}`);
      throw e;
    } finally {
      this.booting = false;
      this.broadcast();
    }
  }

  // The tunnel token Colab issues for a running VM, plus the account's OAuth
  // credential that lets the VM renew that token on its own.
  private async readVmCredentials(
    spec: ColabCommandSpec,
    sessionName: string,
    endpoint?: string,
  ): Promise<ColabVmCredentials | undefined> {
    if (!this.runner.runPython) return undefined;
    try {
      const py = [
        "import json, sys, time",
        "from colab_cli.common import state",
        "name = sys.argv[1] if len(sys.argv) > 1 else 'codebit'",
        "target = sys.argv[2] if len(sys.argv) > 2 else ''",
        "s = state.store.get(name)",
        "ep = target or (getattr(s, 'endpoint', '') if s else '')",
        "out = {}",
        "for a in state.client.list_assignments():",
        "    if ep and a.endpoint != ep:",
        "        continue",
        "    ep = a.endpoint",
        "    i = a.runtime_proxy_info",
        "    out['proxy'] = {'url': i.url, 'token': i.token, 'expiresAtMs': int((time.time() + i.token_expires_in_seconds) * 1000)}",
        "    break",
        "try:",
        "    from colab_cli.auth import _get_token_from_keyring",
        "    d = json.loads(_get_token_from_keyring() or '{}')",
        "    if out.get('proxy') and d.get('refresh_token'):",
        "        out['oauth'] = {'endpoint': ep, 'accessToken': d.get('token') or '', 'refreshToken': d.get('refresh_token') or '', 'clientId': d.get('client_id') or '', 'clientSecret': d.get('client_secret') or ''}",
        "except Exception:",
        "    pass",
        "print(json.dumps(out))",
      ].join("\n");
      const res = await this.runner.runPython(
        spec,
        py,
        [sessionName, endpoint ?? ""],
        { timeoutMs: 20_000 },
      );
      if (res.code !== 0) return undefined;
      const line = res.stdout.trim().split(/\r?\n/).pop()?.trim();
      if (!line || !line.startsWith("{")) return undefined;
      const parsed = JSON.parse(line) as ColabVmCredentials;
      return parsed.proxy?.url && parsed.proxy.token ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  private async runBootstrapOnSession(
    spec: ColabCommandSpec,
    sessionName: string,
    allocatedGpu: string,
  ): Promise<ColabBootResult> {
    const cfg = this.storedConfig();
    const vault = this.resolveSecret("vaultPassphrase", [
      "CODEBIT_VAULT_PASSPHRASE",
    ]).value;
    const tsKey = this.resolveTailscaleAuthKey().value;
    if (tsKey.startsWith("tskey-api-")) {
      throw new Error(
        "A chave configurada em TS_AUTHKEY é uma API key (tskey-api-...), mas o Tailscale precisa de uma Auth Key (tskey-auth-...).",
      );
    }
    const ghToken = this.resolveSecret("githubToken", ["GITHUB_TOKEN"]).value;
    const rcloneConf = this.resolveSecret("rcloneConf", ["RCLONE_CONF"]).value;
    const vmCredentials = await this.readVmCredentials(spec, sessionName);
    if (!vmCredentials) {
      this.pushLog(
        "[aviso] Não foi possível obter o token do túnel desta VM; sem ele a VM fica sem proteção contra a ociosidade do Colab.",
      );
    }

    if (!rcloneConf) {
      this.pushLog(
        "[aviso] RCLONE_CONF não está salvo em Nuvem & VM → Segredos de boot. Google Drive não será montado (evitando popup no navegador).",
      );
    }

    this.bootPhase = "Executando bootstrap.sh + Tailscale + codebit-server…";
    this.broadcast();

    const script = buildColabBootstrapPython({
      repo: cfg.repo,
      branch: cfg.branch,
      tsHostname: cfg.tsHostname,
      idleMinutes: cfg.idleMinutes,
      vaultPassphrase: vault || undefined,
      tsAuthKey: tsKey || undefined,
      githubToken: ghToken || undefined,
      rcloneConf: rcloneConf || undefined,
      vmCredentials,
    });

    let readyUrl = "";
    let readyDns = "";
    let readyToken = "";
    let readyGpu: string = allocatedGpu;
    let kernelError = "";

    const execRes = await this.runner.run(
      spec,
      ["--auth", "oauth2", "exec", "-s", sessionName, "--timeout", "0"],
      {
        stdin: script + "\n",
        timeoutMs: 12 * 60_000,
        abortOnAuthPrompt: true,
        onLine: (line) => {
          const plain = line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
          if (plain.startsWith("CODEBIT_READY_URL=")) {
            readyUrl = plain.slice("CODEBIT_READY_URL=".length).trim();
            this.pushLog(`[codebit] Servidor pronto em ${readyUrl}`);
            return;
          }
          if (plain.startsWith("CODEBIT_READY_DNS=")) {
            readyDns = plain.slice("CODEBIT_READY_DNS=".length).trim();
            return;
          }
          if (plain.startsWith("CODEBIT_READY_TOKEN=")) {
            readyToken = plain.slice("CODEBIT_READY_TOKEN=".length).trim();
            this.pushLog("[codebit] Token de acesso recebido com segurança.");
            return;
          }
          if (plain.startsWith("CODEBIT_READY_GPU=")) {
            readyGpu =
              plain.slice("CODEBIT_READY_GPU=".length).trim() || allocatedGpu;
            return;
          }
          if (
            /^(RuntimeError|CalledProcessError|backend error):/i.test(
              plain.trim(),
            )
          ) {
            kernelError = plain.trim();
          }
          this.pushLog(plain);
        },
      },
    );

    if (execRes.code !== 0 || kernelError) {
      throw new Error(
        kernelError ||
          execRes.stderr.trim() ||
          "Falha ao executar bootstrap.sh na VM Colab. Veja o log acima.",
      );
    }

    const finalUrl = readyUrl || readyDns;
    if (!finalUrl || !readyToken) {
      throw new Error(
        "Bootstrap concluiu, mas não retornou URL Tailscale ou token. Verifique se TS_AUTHKEY está configurada.",
      );
    }

    this.bootPhase = "VM pronta!";
    await this.refresh();
    return {
      url: finalUrl,
      dnsUrl: readyDns || undefined,
      token: readyToken,
      gpu: readyGpu,
      sessionName,
    };
  }

  async stopVm(
    sessionName = "codebit",
    endpoint?: string,
    opts?: { selfStopping?: boolean },
  ): Promise<ColabState> {
    const spec = await this.ensureCli();
    const targetEndpoint =
      endpoint?.trim() ||
      this.sessions.find((s) => s.name === sessionName)?.endpoint ||
      (sessionName === "?" || sessionName === "codebit"
        ? this.sessions[0]?.endpoint
        : undefined);
    const label =
      sessionName === "?" ? targetEndpoint || "externa" : sessionName;
    this.bootPhase = `Encerrando sessão '${label}' no Colab…`;
    this.pushLog(`[codebit] Encerrando VM Colab '${label}'…`);

    // The VM was already told to shut itself down (final backup, then release):
    // releasing it from here right away would cut that backup short.
    if (opts?.selfStopping && targetEndpoint) {
      this.pushLog(
        "[codebit] Aguardando a VM salvar o trabalho em Git, concluir o backup, terminar os envios ao Drive e se desligar sozinha…",
      );
      const pollMs = this.deps.selfStopPollMs ?? 5000;
      // Covers stop.sh's worst case: saving unsent Git work, the final backup
      // and waiting for the Drive uploads.
      const deadline = Date.now() + (this.deps.selfStopWaitMs ?? 30 * 60_000);
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        await this.refresh();
        if (!this.sessions.some((s) => s.endpoint === targetEndpoint)) {
          this.pushLog("[codebit] VM desligada após o backup.");
          this.bootPhase = undefined;
          this.broadcast();
          return this.state();
        }
      }
      this.pushLog(
        "[codebit] A VM não se desligou a tempo; encerrando pela API do Colab…",
      );
    }

    let needDirectUnassign = sessionName === "?";
    if (!needDirectUnassign) {
      const backup = await this.runner.run(
        spec,
        ["--auth", "oauth2", "exec", "-s", sessionName, "--timeout", "0"],
        {
          stdin: buildColabStopPython() + "\n",
          timeoutMs: 35 * 60_000,
          abortOnAuthPrompt: true,
          onLine: (l) => {
            if (!l.includes("CODEBIT_STOP_DONE=")) this.pushLog(l);
          },
        },
      );
      if (backup.needsAuth) {
        this.authenticated = false;
        this.broadcast();
        throw new Error("Sessão Google expirada. Autentique novamente.");
      }
      const res = await this.runner.run(
        spec,
        ["--auth", "oauth2", "stop", "-s", sessionName],
        {
          timeoutMs: 60_000,
          abortOnAuthPrompt: true,
          onLine: (l) => this.pushLog(l),
        },
      );
      if (res.needsAuth) {
        this.authenticated = false;
        this.broadcast();
        throw new Error("Sessão Google expirada. Autentique novamente.");
      }
      const combined = `${res.stdout}\n${res.stderr}`.trim();
      if (/Session .+ not found|No active session/i.test(combined)) {
        // VM was started externally (e.g. Android APK) so it isn't in local sessions.json;
        // fall back to direct backend unassign by endpoint.
        needDirectUnassign = true;
      } else if (res.code !== 0) {
        this.lastError = combined || "Não foi possível encerrar a sessão Colab.";
        this.broadcast();
        throw new Error(this.lastError);
      }
    }

    if (needDirectUnassign && this.runner.runPython) {
      this.pushLog(
        `[codebit] Encerrando runtime externo (${targetEndpoint || "ativo"}) diretamente na API do Colab…`,
      );
      const unassignPy = [
        "import sys",
        "from colab_cli.common import state",
        "from colab_cli.runtime import ColabRuntime",
        "target = sys.argv[1] if len(sys.argv) > 1 else ''",
        "assignments = state.client.list_assignments()",
        "match = [a for a in assignments if not target or a.endpoint == target]",
        "if not match:",
        "    print(f'[colab] Nenhuma sessão ativa encontrada para {target!r}.', flush=True)",
        "    sys.exit(0)",
        "a = match[0]",
        "try:",
        "    rt = ColabRuntime(a.runtime_proxy_info.url, a.runtime_proxy_info.token)",
        "    try:",
        "        rt.execute_code(sys.argv[2], timeout=2100)",
        "    except Exception:",
        "        pass",
        "    try:",
        "        rt.stop(shutdown_kernel=True)",
        "    except Exception:",
        "        pass",
        "except Exception:",
        "    pass",
        "state.client.unassign(a.endpoint)",
        "for s in list(state.store.list().values()):",
        "    if s.endpoint == a.endpoint:",
        "        state.store.remove(s.name)",
        "print(f'[colab] Runtime {a.endpoint} encerrado no Google Colab.', flush=True)",
      ].join("\n");
      const pyRes = await this.runner.runPython(
        spec,
        unassignPy,
        [targetEndpoint || "", buildColabStopPython()],
        {
          timeoutMs: 37 * 60_000,
          abortOnAuthPrompt: true,
          onLine: (l) => this.pushLog(l),
        },
      );
      if (pyRes.needsAuth) {
        this.authenticated = false;
        this.broadcast();
        throw new Error("Sessão Google expirada. Autentique novamente.");
      }
      if (pyRes.code !== 0) {
        this.lastError =
          (pyRes.stderr || pyRes.stdout).trim() ||
          "Não foi possível encerrar a VM externa no Colab.";
        this.broadcast();
        throw new Error(this.lastError);
      }
    }

    this.bootPhase = undefined;
    return this.refresh();
  }
}
