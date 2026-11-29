import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { gunzipSync } from "node:zlib";
import {
  ColabService,
  buildColabBootstrapPython,
  type ColabRunner,
} from "../src/main/colab";
import { createFileCrypto } from "../src/main/platform";
import { Store } from "../src/main/store";
import { collectMachineTelemetry, readVmProtection } from "../src/main/telemetry";

// The Colab VM lifecycle helpers (cloud/colab/keeper.py and watchdog.py) run
// here against local doubles only: a fake Jupyter kernel API and a fake
// codebit-server on 127.0.0.1. Nothing reaches Colab or any paid service.

const PYTHON = process.platform === "win32" ? "python" : "python3";
const KEEPER = resolve("cloud/colab/keeper.py");
const WATCHDOG = resolve("cloud/colab/watchdog.py");

const temps: string[] = [];
const children: ChildProcess[] = [];
const servers: Server[] = [];
// Upgraded sockets and processes started by the scripts under test.
const openSockets = new Set<Duplex>();
const pidFiles: string[] = [];
const closers: (() => void)[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "codebit-lifecycle-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const close of closers.splice(0)) close();
  for (const file of pidFiles.splice(0)) {
    const pid = Number(readJsonText(file));
    if (pid > 1 && pid !== process.pid) {
      try {
        process.kill(pid);
      } catch {
        /* Already gone. */
      }
    }
  }
  await Promise.all(
    children.splice(0).map(
      (child) =>
        new Promise<void>((r) => {
          if (child.exitCode !== null || child.signalCode !== null) return r();
          child.once("close", () => r());
          child.kill();
        }),
    ),
  );
  for (const socket of openSockets) socket.destroy();
  openSockets.clear();
  for (const srv of servers.splice(0)) {
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (temps.length) {
    rmSync(temps.pop()!, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 100,
    });
  }
});

async function waitFor<T>(
  probe: () => T | undefined | false,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Tempo esgotado: ${label}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

function readJsonText(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function readJson(path: string): any {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function runPython(
  script: string,
  args: string[],
  env: Record<string, string>,
): { child: ChildProcess; output: () => string; exited: Promise<number> } {
  let out = "";
  const child = spawn(PYTHON, ["-u", script, ...args], {
    env: { ...process.env, PYTHONUTF8: "1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  children.push(child);
  child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  child.stderr?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  const exited = new Promise<number>((r) =>
    child.on("close", (code) => r(code ?? -1)),
  );
  return { child, output: () => out, exited };
}

// ---------------------------------------------------------------- fake Jupyter

function serverFrame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  let header: Buffer;
  if (n < 126) header = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(n, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([header, payload]);
}

function clientFrames(onFrame: (opcode: number, payload: Buffer) => void) {
  let buf = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let pos = 2;
      if (len === 126) {
        if (buf.length < pos + 2) return;
        len = buf.readUInt16BE(pos);
        pos += 2;
      } else if (len === 127) {
        if (buf.length < pos + 8) return;
        len = Number(buf.readBigUInt64BE(pos));
        pos += 8;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < pos + maskLen + len) return;
      const mask = masked ? buf.subarray(pos, pos + 4) : undefined;
      pos += maskLen;
      const payload = Buffer.from(buf.subarray(pos, pos + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      buf = buf.subarray(pos + len);
      onFrame(opcode, payload);
    }
  };
}

// One local server plays both roles the keeper talks to on a Colab VM: the
// Jupyter API reached locally (no credentials, used only to delete kernels)
// and the same API reached through the Colab tunnel, where the runtime-proxy
// token is required. Only a client connected through the tunnel keeps a VM.
interface FakeJupyter {
  base: string;
  // The token the tunnel accepts right now.
  token: string;
  created: string[];
  deleted: string[];
  // Kernel creations or connections attempted without the accepted token.
  refused: string[];
  origins: string[];
  unmasked: number;
  requests: { kernel: string; msgId: string }[];
  // Depth of a kernel's queue each time one execution finished (the request
  // that follows it included): 0 would mean the kernel went idle.
  depthAtReply: number[];
  // Open tunnel connections, by kernel.
  sockets: Map<Duplex, string>;
  behavior: { execMs: number; mute: boolean };
}

async function fakeJupyter(): Promise<FakeJupyter> {
  const state: FakeJupyter = {
    base: "",
    token: "proxy-token-da-vm",
    created: [],
    deleted: [],
    refused: [],
    origins: [],
    unmasked: 0,
    requests: [],
    depthAtReply: [],
    sockets: new Map(),
    behavior: { execMs: 400, mute: false },
  };
  const hasToken = (req: IncomingMessage) =>
    req.headers["x-colab-runtime-proxy-token"] === state.token &&
    req.headers["x-colab-client-agent"] === "colab-cli";
  const srv = createServer((req, res) => {
    const url = req.url || "";
    if (req.method === "POST" && url === "/api/kernels") {
      if (!hasToken(req)) {
        state.refused.push(`POST ${url}`);
        res.writeHead(401).end();
        return;
      }
      const id = `kernel-${state.created.length + 1}`;
      state.created.push(id);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id, name: "python3", execution_state: "starting" }));
      return;
    }
    const del = /^\/api\/kernels\/([^/]+)$/.exec(url);
    if (req.method === "DELETE" && del) {
      state.deleted.push(del[1]);
      res.writeHead(204).end();
      return;
    }
    res.writeHead(404).end();
  });
  srv.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const match = /^\/api\/kernels\/([^/]+)\/channels$/.exec(url.pathname);
    const key = String(req.headers["sec-websocket-key"] || "");
    const authed =
      hasToken(req) &&
      url.searchParams.get("colab-runtime-proxy-token") === state.token &&
      !!url.searchParams.get("session_id");
    if (!match || !key) {
      socket.destroy();
      return;
    }
    if (!authed) {
      state.refused.push(`WS ${url.pathname}`);
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const kernel = match[1];
    state.origins.push(String(req.headers.origin || ""));
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    state.sockets.set(socket, kernel);
    openSockets.add(socket);
    const forget = () => {
      state.sockets.delete(socket);
      openSockets.delete(socket);
    };
    socket.on("close", forget);
    socket.on("error", forget);
    socket.on("end", () => socket.destroy());

    const queue: string[] = [];
    let running = false;
    const send = (msgType: string, parent: string, content: object, channel = "iopub") => {
      if (state.behavior.mute || socket.destroyed) return;
      socket.write(
        serverFrame(
          0x1,
          Buffer.from(
            JSON.stringify({
              channel,
              header: { msg_id: `srv-${Math.random()}`, msg_type: msgType },
              parent_header: { msg_id: parent },
              content,
            }),
          ),
        ),
      );
    };
    const pump = () => {
      if (running || queue.length === 0) return;
      running = true;
      const msgId = queue[0];
      send("status", msgId, { execution_state: "busy" });
      send("stream", msgId, { name: "stdout", text: "codebit-keeper\n" });
      setTimeout(() => {
        queue.shift();
        state.depthAtReply.push(queue.length);
        send("status", msgId, { execution_state: "idle" });
        send("execute_reply", msgId, { status: "ok" }, "shell");
        running = false;
        pump();
      }, state.behavior.execMs);
    };

    socket.on(
      "data",
      clientFrames((opcode, payload) => {
        if (opcode === 0x9) {
          socket.write(serverFrame(0xa, payload));
          return;
        }
        if (opcode === 0x8) {
          socket.destroy();
          return;
        }
        if (opcode !== 0x1) return;
        const msg = JSON.parse(payload.toString("utf8"));
        if (msg?.header?.msg_type !== "execute_request") return;
        state.requests.push({ kernel, msgId: msg.header.msg_id });
        queue.push(msg.header.msg_id);
        pump();
      }),
    );
    // A real server rejects unmasked client frames; count them instead.
    socket.on("data", (chunk: Buffer) => {
      if (chunk.length >= 2 && (chunk[1] & 0x80) === 0) state.unmasked++;
    });
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  state.base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return state;
}

function writeProxy(dir: string, jupyter: FakeJupyter, validForMs = 3_600_000) {
  writeFileSync(
    join(dir, "proxy.json"),
    JSON.stringify({
      url: jupyter.base,
      token: jupyter.token,
      expiresAtMs: Date.now() + validForMs,
    }),
  );
}

function keeperEnv(dir: string, jupyter: FakeJupyter, extra: Record<string, string> = {}) {
  return {
    CODEBIT_KEEPER_LOCAL_BASE: jupyter.base,
    CODEBIT_COLAB_PROXY_FILE: join(dir, "proxy.json"),
    CODEBIT_COLAB_KEEPALIVE_FILE: join(dir, "oauth.json"),
    CODEBIT_VM_ENV: join(dir, "missing-vm.env"),
    CODEBIT_KEEPER_STATUS: join(dir, "keeper.status"),
    CODEBIT_KEEPER_KERNEL_FILE: join(dir, "keeper.kernels"),
    CODEBIT_KEEPER_PID_FILE: join(dir, "keeper.pid"),
    CODEBIT_STOP_FLAG: join(dir, "stopping"),
    CODEBIT_WATCHDOG_PID_FILE: join(dir, "watchdog.pid"),
    CODEBIT_WATCHDOG_LOG: join(dir, "watchdog.log"),
    CODEBIT_SCRIPTS_DIR: join(dir, "scripts"),
    CODEBIT_KEEPER_SUPERVISE: "0",
    CODEBIT_KEEPER_STALE_SEC: "4",
    CODEBIT_KEEPER_STATUS_SEC: "0.3",
    CODEBIT_KEEPER_RENEW_MIN_SEC: "0.5",
    ...extra,
  };
}

const keeperStatus = (dir: string) => readJson(join(dir, "keeper.status"));
const protectedWith = (dir: string, cells: number) => () => {
  const s = keeperStatus(dir);
  return s?.state === "protegida" && s.cells === cells ? s : undefined;
};

describe("Colab keeper (cloud/colab/keeper.py)", () => {
  it("stays connected through the Colab tunnel with kernels that never go idle", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    runPython(KEEPER, [], keeperEnv(dir, jupyter));

    const status = await waitFor(protectedWith(dir, 2), 20_000, "VM protegida com 2 vigílias");
    await waitFor(() => jupyter.requests.length >= 10, 20_000, "execuções encadeadas");

    // Two dedicated kernels, each with its own live connection through the tunnel.
    expect(jupyter.created).toEqual(["kernel-1", "kernel-2"]);
    expect([...jupyter.sockets.values()].sort()).toEqual(["kernel-1", "kernel-2"]);
    expect(status.kernels.slice().sort()).toEqual(["kernel-1", "kernel-2"]);
    expect(jupyter.refused).toEqual([]);
    // The next execution is always queued before the current one ends.
    expect(jupyter.depthAtReply.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...jupyter.depthAtReply)).toBeGreaterThanOrEqual(1);
    // The Colab proxy refuses upgrades without Origin and unmasked frames.
    expect(jupyter.origins).toEqual([jupyter.base, jupyter.base]);
    expect(jupyter.unmasked).toBe(0);

    const later = await waitFor(
      () => (keeperStatus(dir)?.executions >= 4 && keeperStatus(dir).lastBeatAt > 0 ? keeperStatus(dir) : undefined),
      15_000,
      "batimentos",
    );
    expect(later.sessions).toBe(2);
    expect(later.canRearm).toBe(true);
    expect(readJson(join(dir, "keeper.kernels")).slice().sort()).toEqual(["kernel-1", "kernel-2"]);
    // Still the same two connections: nothing was reopened.
    expect(jupyter.created).toHaveLength(2);
  }, 60_000);

  it("reopens a dropped connection on a fresh kernel", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    runPython(KEEPER, [], keeperEnv(dir, jupyter));
    await waitFor(protectedWith(dir, 2), 20_000, "2 vigílias");

    const [victim] = [...jupyter.sockets].find(([, kernel]) => kernel === "kernel-1")!;
    victim.destroy();

    await waitFor(() => jupyter.created.length === 3, 20_000, "vigília reaberta");
    const status = await waitFor(
      () => (keeperStatus(dir)?.sessions === 3 && keeperStatus(dir).cells === 2 ? keeperStatus(dir) : undefined),
      15_000,
      "2 vigílias de novo",
    );
    expect(jupyter.deleted).toContain("kernel-1");
    expect(status.kernels.slice().sort()).toEqual(["kernel-2", "kernel-3"]);
    // The other vigil was never touched.
    expect([...jupyter.sockets.values()]).toContain("kernel-2");
  }, 60_000);

  it("replaces a connection whose kernel went silent", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    runPython(KEEPER, [], keeperEnv(dir, jupyter, { CODEBIT_KEEPER_CELLS: "1" }));
    await waitFor(protectedWith(dir, 1), 20_000, "1 vigília");

    jupyter.behavior.mute = true;
    // Connected but mute is not protection: the screens are told before the retry.
    await waitFor(() => keeperStatus(dir)?.state === "desprotegida", 20_000, "silêncio detectado");
    await waitFor(() => jupyter.created.length >= 2, 30_000, "kernel substituído");
    jupyter.behavior.mute = false;

    await waitFor(protectedWith(dir, 1), 30_000, "vigília recuperada");
    expect(jupyter.deleted).toContain("kernel-1");
  }, 90_000);

  it("keeps the VM on one vigil when the token stops working, says so when none is left, and recovers", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    const run = runPython(KEEPER, [], keeperEnv(dir, jupyter));
    await waitFor(protectedWith(dir, 2), 20_000, "2 vigílias");

    // The token expires on Colab's side: open connections live on, new ones are refused.
    const oldToken = jupyter.token;
    jupyter.token = "proxy-token-novo";
    const socketOf = (kernel: string) => [...jupyter.sockets].find(([, k]) => k === kernel)![0];
    socketOf("kernel-1").destroy();

    const oneLeft = await waitFor(
      () => (keeperStatus(dir)?.cells === 1 && keeperStatus(dir).canRearm === false ? keeperStatus(dir) : undefined),
      30_000,
      "1 vigília e sem como reabrir",
    );
    expect(oneLeft.state).toBe("protegida");
    expect(jupyter.refused.length).toBeGreaterThanOrEqual(1);
    // Refused once, it does not hammer the tunnel with a token it knows is dead.
    const refusedSoFar = jupyter.refused.length;
    await new Promise((r) => setTimeout(r, 2500));
    expect(jupyter.refused.length).toBe(refusedSoFar);

    socketOf("kernel-2").destroy();
    const none = await waitFor(
      () => (keeperStatus(dir)?.state === "desprotegida" ? keeperStatus(dir) : undefined),
      20_000,
      "VM desprotegida",
    );
    expect(none.cells).toBe(0);
    expect(none.unprotectedSince).toBeGreaterThan(0);
    expect(oldToken).not.toBe(jupyter.token);

    // A Codebit client connects and leaves a fresh token: back to full strength.
    writeProxy(dir, jupyter);
    const back = await waitFor(protectedWith(dir, 2), 30_000, "vigílias reabertas");
    expect(back.canRearm).toBe(true);
    expect(run.output()).not.toContain(jupyter.token);
  }, 120_000);

  it("reports the VM unprotected and opens nothing when no token was ever provided", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    const run = runPython(
      KEEPER,
      [],
      keeperEnv(dir, jupyter, { CODEBIT_KEEPER_STALE_SEC: "1" }),
    );

    const status = await waitFor(
      () => (keeperStatus(dir)?.state === "desprotegida" && keeperStatus(dir).unprotectedSince > 0 ? keeperStatus(dir) : undefined),
      20_000,
      "desprotegida",
    );
    expect(status.canRearm).toBe(false);
    await waitFor(() => run.output().includes("sem token do túnel"), 40_000, "aviso no log");
    expect(jupyter.created).toEqual([]);
    expect(jupyter.refused).toEqual([]);
  }, 60_000);

  it("renews its own tunnel token with the credential the client left, with no client around", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    // Stand-in for the Colab account API and Google's token endpoint.
    const seen: { method: string; url: string; auth: string; agent: string }[] = [];
    const colab = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen.push({
          method: req.method || "",
          url: req.url || "",
          auth: String(req.headers.authorization || ""),
          agent: String(req.headers["x-colab-client-agent"] || ""),
        });
        if (req.url === "/token" && req.method === "POST") {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const ok =
            form.get("grant_type") === "refresh_token" &&
            form.get("refresh_token") === "refresh-do-cliente" &&
            form.get("client_id") === "cid" &&
            form.get("client_secret") === "csec";
          res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json" });
          res.end(JSON.stringify(ok ? { access_token: "acesso-novo", expires_in: 3600 } : {}));
          return;
        }
        if (req.url === "/tun/m/assignments?authuser=0") {
          if (req.headers.authorization !== "Bearer acesso-novo") {
            res.writeHead(401).end();
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            ")]}'\n" +
              JSON.stringify({
                assignments: [
                  { endpoint: "gpu-outra-vm", runtimeProxyInfo: { url: "http://127.0.0.1:1", token: "x" } },
                  {
                    endpoint: "gpu-t4-s-esta-vm",
                    runtimeProxyInfo: {
                      url: jupyter.base,
                      token: jupyter.token,
                      tokenExpiresInSeconds: 3600,
                    },
                  },
                ],
              }),
          );
          return;
        }
        res.writeHead(404).end();
      });
    });
    servers.push(colab);
    await new Promise<void>((r) => colab.listen(0, "127.0.0.1", () => r()));
    const colabBase = `http://127.0.0.1:${(colab.address() as AddressInfo).port}`;
    writeFileSync(
      join(dir, "oauth.json"),
      JSON.stringify({
        endpoint: "gpu-t4-s-esta-vm",
        accessToken: "acesso-vencido",
        refreshToken: "refresh-do-cliente",
        expiresAtMs: Date.now() - 60_000,
        clientId: "cid",
        clientSecret: "csec",
      }),
    );
    // No tunnel token at all (what a VM booted by the previous APK looks like).
    const run = runPython(
      KEEPER,
      [],
      keeperEnv(dir, jupyter, {
        CODEBIT_COLAB_DOMAIN: colabBase,
        CODEBIT_OAUTH_TOKEN_URL: `${colabBase}/token`,
      }),
    );

    const first = await waitFor(protectedWith(dir, 2), 30_000, "protegida sem token inicial");
    expect(first.canRenewToken).toBe(true);
    expect(seen.slice(0, 2).map((s) => `${s.method} ${s.url}`)).toEqual([
      "POST /token",
      "GET /tun/m/assignments?authuser=0",
    ]);
    expect(seen[1].agent).toBe("colab-cli");
    // The tunnel token of THIS VM, picked by endpoint, is what gets stored.
    expect(readJson(join(dir, "proxy.json"))).toMatchObject({ url: jupyter.base, token: jupyter.token });

    // An hour later Colab only accepts a newer token and every connection drops.
    jupyter.token = "proxy-token-da-hora-seguinte";
    for (const socket of [...jupyter.sockets.keys()]) socket.destroy();

    const renewed = await waitFor(
      () => (keeperStatus(dir)?.tokenRenewals >= 2 && keeperStatus(dir).cells === 2 ? keeperStatus(dir) : undefined),
      40_000,
      "token renovado e vigílias reabertas",
    );
    expect(renewed.state).toBe("protegida");
    expect(readJson(join(dir, "proxy.json")).token).toBe("proxy-token-da-hora-seguinte");
    // The refreshed access token is reused instead of spending another refresh.
    expect(seen.filter((s) => s.url === "/token")).toHaveLength(1);
    for (const secret of ["refresh-do-cliente", "acesso-novo", "csec", jupyter.token])
      expect(run.output()).not.toContain(secret);
  }, 120_000);

  it("closes its connections, removes its kernels and reports stopped on an orderly exit", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    const run = runPython(
      KEEPER,
      [],
      keeperEnv(dir, jupyter, { CODEBIT_KEEPER_MAX_HOURS: "0.001" }),
    );

    expect(await run.exited).toBe(0);
    expect(jupyter.created).toEqual(["kernel-1", "kernel-2"]);
    expect([...jupyter.deleted].sort()).toEqual(["kernel-1", "kernel-2"]);
    await waitFor(() => jupyter.sockets.size === 0, 5_000, "conexões fechadas");
    expect(keeperStatus(dir).state).toBe("stopped");
    expect(keeperStatus(dir).cells).toBe(0);
    expect(existsSync(join(dir, "keeper.pid"))).toBe(false);
    expect(existsSync(join(dir, "keeper.kernels"))).toBe(false);
  }, 40_000);

  it("clears the kernels of a keeper that was killed and connects again", async () => {
    const dir = tempDir();
    const jupyter = await fakeJupyter();
    writeProxy(dir, jupyter);
    const first = runPython(KEEPER, [], keeperEnv(dir, jupyter));
    await waitFor(protectedWith(dir, 2), 20_000, "2 vigílias");
    // SIGKILL: no cleanup; its connections die with it.
    first.child.kill("SIGKILL");
    await first.exited;
    expect(jupyter.deleted).toEqual([]);

    runPython(KEEPER, [], keeperEnv(dir, jupyter));
    const status = await waitFor(
      () => {
        const s = keeperStatus(dir);
        return s?.pid !== first.child.pid && s?.state === "protegida" && s.cells === 2 ? s : undefined;
      },
      30_000,
      "novo keeper protegendo",
    );
    expect([...jupyter.deleted].sort()).toEqual(["kernel-1", "kernel-2"]);
    expect(status.kernels.slice().sort()).toEqual(["kernel-3", "kernel-4"]);
  }, 60_000);

  it("gives up when a failed boot never brings a watchdog, but not in the middle of a shutdown", async () => {
    const jupyter = await fakeJupyter();
    // Bootstrap starts the keeper first and the watchdog last; no watchdog
    // means nobody would ever stop this VM for being idle.
    const orphanDir = tempDir();
    writeProxy(orphanDir, jupyter);
    const orphan = runPython(
      KEEPER,
      [],
      keeperEnv(orphanDir, jupyter, { CODEBIT_KEEPER_ORPHAN_SEC: "2" }),
    );
    expect(await orphan.exited).toBe(0);
    expect(orphan.output()).toContain("nenhum watchdog apareceu");
    expect(keeperStatus(orphanDir).state).toBe("stopped");
    await waitFor(() => jupyter.sockets.size === 0, 5_000, "conexões fechadas");

    // stop.sh removes the watchdog and still needs the VM alive for its backup.
    const stoppingDir = tempDir();
    writeProxy(stoppingDir, jupyter);
    writeFileSync(join(stoppingDir, "stopping"), "usuario\n");
    const stopping = runPython(
      KEEPER,
      [],
      keeperEnv(stoppingDir, jupyter, { CODEBIT_KEEPER_ORPHAN_SEC: "2" }),
    );
    await waitFor(protectedWith(stoppingDir, 2), 20_000, "keeper em desligamento ativo");
    await new Promise((r) => setTimeout(r, 4000));
    expect(stopping.child.exitCode).toBeNull();
    expect(keeperStatus(stoppingDir).state).toBe("protegida");
  }, 70_000);

  it("revives a dead watchdog, but never during a shutdown", async () => {
    const jupyter = await fakeJupyter();
    const launch = (stopping: boolean) => {
      const dir = tempDir();
      mkdirSync(join(dir, "scripts"));
      const marker = join(dir, "watchdog-started");
      writeFileSync(
        join(dir, "scripts", "watchdog.sh"),
        `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "1");\n`,
      );
      writeFileSync(join(dir, "watchdog.pid"), "999999");
      if (stopping) writeFileSync(join(dir, "stopping"), "idle\n");
      writeProxy(dir, jupyter);
      runPython(
        KEEPER,
        [],
        keeperEnv(dir, jupyter, {
          CODEBIT_KEEPER_SUPERVISE: "1",
          CODEBIT_SHELL_BIN: process.execPath,
        }),
      );
      return { dir, marker };
    };

    const alive = launch(false);
    const stopping = launch(true);
    await waitFor(() => existsSync(alive.marker), 25_000, "watchdog reerguido");
    const status = await waitFor(
      () => (keeperStatus(alive.dir)?.watchdogRestarts >= 1 ? keeperStatus(alive.dir) : undefined),
      20_000,
      "contador de reinícios",
    );
    expect(status.watchdogRestarts).toBe(1);
    expect(readFileSync(join(alive.dir, "watchdog.pid"), "utf8")).not.toBe("999999");

    await waitFor(protectedWith(stopping.dir, 2), 20_000, "keeper em desligamento ativo");
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(stopping.marker)).toBe(false);
  }, 70_000);
});

// ---------------------------------------------------------------- fake codebit-server

interface FakeServer {
  base: string;
  info: Record<string, unknown> | undefined;
  calls: number;
  down: boolean;
}

async function fakeCodebitServer(): Promise<FakeServer> {
  const state: FakeServer = {
    base: "",
    info: { activeTasks: 0, workingTasks: 0, waitingTasks: 0, lastWorkAt: 0 },
    calls: 0,
    down: false,
  };
  const srv = createServer((req, res) => {
    if (state.down) {
      req.socket.destroy();
      return;
    }
    if (req.url === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/call" && req.method === "POST") {
      if (req.headers.authorization !== "Bearer test-token") {
        res.writeHead(401).end();
        return;
      }
      state.calls++;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: state.info }));
      return;
    }
    res.writeHead(404).end();
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  state.base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return state;
}

function watchdogFixture(server: FakeServer, opts: { keeperHealthy?: boolean } = {}) {
  const dir = tempDir();
  const scripts = join(dir, "scripts");
  const data = join(dir, "data");
  mkdirSync(scripts);
  mkdirSync(data);
  writeFileSync(join(data, "server.token"), "test-token\n");
  const mark = (name: string) => join(dir, `ran-${name}`);
  const js = (name: string) =>
    `require("node:fs").appendFileSync(${JSON.stringify(mark(name))}, process.argv.slice(2).join(" ") + "\\n");\n`;
  writeFileSync(join(scripts, "stop.sh"), js("stop"));
  writeFileSync(join(scripts, "sync-drive.sh"), js("sync"));
  writeFileSync(join(scripts, "server-start"), js("server-start"));
  // Stand-in keeper: reports itself healthy the way the real one does.
  writeFileSync(
    join(scripts, "keeper.py"),
    [
      "import json, os, time",
      `open(${JSON.stringify(mark("keeper"))}, "a").write("start\\n")`,
      "for _ in range(40):",
      "    now = int(time.time())",
      `    json.dump({"pid": os.getpid(), "state": "protegida", "cells": 2, "cellsWanted": 2, "canRearm": True, "updatedAt": now}, open(${JSON.stringify(join(dir, "codebit-keeper.status"))}, "w"))`,
      "    time.sleep(0.3)",
    ].join("\n"),
  );
  if (opts.keeperHealthy !== false) {
    // A live process with a fresh status file: this test process itself.
    writeFileSync(join(dir, "codebit-keeper.pid"), String(process.pid));
    const nowSec = Math.floor(Date.now() / 1000) + 3600;
    writeFileSync(
      join(dir, "codebit-keeper.status"),
      JSON.stringify({
        pid: process.pid,
        state: "protegida",
        cells: 2,
        cellsWanted: 2,
        canRearm: true,
        updatedAt: nowSec,
      }),
    );
  }
  // Whatever the watchdog starts (the stand-in keeper) is ended with the test.
  pidFiles.push(join(dir, "codebit-keeper.pid"));
  const env: Record<string, string> = {
    CODEBIT_STATE_DIR: dir,
    CODEBIT_VM_ENV: join(dir, "missing-vm.env"),
    CODEBIT_DATA_DIR: data,
    CODEBIT_SCRIPTS_DIR: scripts,
    CODEBIT_SCRATCH_ROOT: join(dir, "scratch"),
    CODEBIT_SERVER_BASE: server.base,
    CODEBIT_SERVER_START: join(scripts, "server-start"),
    CODEBIT_SHELL_BIN: process.execPath,
    CODEBIT_WATCHDOG_TICK_SEC: "0.25",
    CODEBIT_HEARTBEAT_EVERY_SEC: "0.25",
    CODEBIT_SYNC_EVERY_SEC: "3600",
    CODEBIT_KEEPER_HEALTH_SEC: "5",
    CODEBIT_SERVER_DOWN_TICKS: "2",
  };
  const journal = () => {
    try {
      return readFileSync(join(dir, "codebit-vm-journal.log"), "utf8");
    } catch {
      return "";
    }
  };
  const ran = (name: string) => {
    try {
      return readFileSync(mark(name), "utf8");
    } catch {
      return "";
    }
  };
  return { dir, env, journal, ran };
}

describe("Colab watchdog (cloud/colab/watchdog.py)", () => {
  it("never stops the VM while an agent is acting, however long the limit was exceeded", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 1, workingTasks: 1, waitingTasks: 0, lastWorkAt: 0 };
    const fx = watchdogFixture(server);
    // Limit of 0.02 min (1.2 s) and 12 quarter-second cycles: only activity holds it.
    const run = runPython(WATCHDOG, ["0.02"], {
      ...fx.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "12",
    });

    expect(await run.exited).toBe(0);
    expect(fx.ran("stop")).toBe("");
    expect(existsSync(join(fx.dir, "codebit-stopping"))).toBe(false);
    expect(fx.journal()).not.toContain("idle-stop");
    expect(fx.journal()).toMatch(/heartbeat .*working=1/);
    expect(server.calls).toBeGreaterThanOrEqual(10);
  }, 40_000);

  it("stops the VM once the idle limit passes with no agent acting, connected clients or not", async () => {
    const server = await fakeCodebitServer();
    // Clients polling server.info are the only thing happening.
    server.info = { activeTasks: 0, workingTasks: 0, waitingTasks: 0, lastWorkAt: 0 };
    const fx = watchdogFixture(server);
    const started = Date.now();
    const run = runPython(WATCHDOG, ["0.05"], fx.env);

    expect(await run.exited).toBe(0);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(2900);
    expect(fx.journal()).toContain("idle-stop");
    await waitFor(() => fx.ran("stop").trim() === "idle", 10_000, "stop.sh idle");
    // The mark is there before stop.sh runs, so the keeper never revives the watchdog.
    expect(readFileSync(join(fx.dir, "codebit-stopping"), "utf8")).toContain("idle");
  }, 40_000);

  it("does not let a task waiting for the user hold the VM", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 2, workingTasks: 0, waitingTasks: 2, lastWorkAt: 0 };
    const fx = watchdogFixture(server);
    const run = runPython(WATCHDOG, ["0.03"], fx.env);

    expect(await run.exited).toBe(0);
    expect(fx.journal()).toMatch(/idle-stop .*waiting=2/);
    await waitFor(() => fx.ran("stop").trim() === "idle", 10_000, "stop.sh idle");
  }, 40_000);

  it("counts a turn that began and ended between two polls", async () => {
    const server = await fakeCodebitServer();
    const fx = watchdogFixture(server);
    // Nothing is acting at any poll, yet the server saw work a moment ago.
    const bump = setInterval(() => {
      server.info = {
        activeTasks: 0,
        workingTasks: 0,
        waitingTasks: 0,
        lastWorkAt: Date.now(),
      };
    }, 200);
    try {
      const run = runPython(WATCHDOG, ["0.03"], {
        ...fx.env,
        CODEBIT_WATCHDOG_MAX_TICKS: "14",
      });
      expect(await run.exited).toBe(0);
    } finally {
      clearInterval(bump);
    }
    expect(fx.ran("stop")).toBe("");
    expect(fx.journal()).not.toContain("idle-stop");
  }, 40_000);

  it("falls back to activeTasks on a server that predates workingTasks", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 1 };
    const fx = watchdogFixture(server);
    const run = runPython(WATCHDOG, ["0.02"], {
      ...fx.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "10",
    });

    expect(await run.exited).toBe(0);
    expect(fx.ran("stop")).toBe("");
  }, 40_000);

  it("keeps the VM up with auto-stop disabled", async () => {
    const server = await fakeCodebitServer();
    const fx = watchdogFixture(server);
    const run = runPython(WATCHDOG, ["0"], {
      ...fx.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "4",
    });

    expect(await run.exited).toBe(0);
    expect(fx.ran("stop")).toBe("");
    expect(fx.journal()).toContain("watchdog-start idle_limit_min=0");
  }, 40_000);

  it("keeps the VM on while a live server cannot tell whether anyone is working", async () => {
    const server = await fakeCodebitServer();
    // Healthy, but server.info comes back without a result.
    server.info = undefined;
    const fx = watchdogFixture(server);
    const run = runPython(WATCHDOG, ["0.02"], {
      ...fx.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "10",
    });

    expect(await run.exited).toBe(0);
    expect(fx.ran("stop")).toBe("");
    expect(fx.journal()).not.toContain("idle-stop");
    expect(fx.journal()).toContain("atividade-desconhecida ciclos=1");
    expect(fx.journal()).toMatch(/heartbeat .*idle_min=0 .*server=ok/);
  }, 40_000);

  it("takes the idle limit recorded at boot over the one it inherits", async () => {
    const server = await fakeCodebitServer();
    const fx = watchdogFixture(server);
    // An old client asked for 25 min; bootstrap settled on another value and
    // wrote it down. A watchdog revived without arguments must follow the file.
    const vmEnv = join(fx.dir, "codebit-vm.env");
    writeFileSync(vmEnv, "# boot\nCODEBIT_IDLE_MINUTES=0.04\n");
    const started = Date.now();
    const run = runPython(WATCHDOG, [], {
      ...fx.env,
      CODEBIT_VM_ENV: vmEnv,
      CODEBIT_IDLE_MINUTES: "25",
    });

    expect(await run.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(fx.journal()).toContain("watchdog-start idle_limit_min=0.04");
    expect(fx.journal()).toContain("idle-stop");
  }, 40_000);

  it("re-raises an unreachable server and does not treat the outage as activity", async () => {
    const server = await fakeCodebitServer();
    server.down = true;
    const fx = watchdogFixture(server);
    const run = runPython(WATCHDOG, ["0.08"], fx.env);

    expect(await run.exited).toBe(0);
    expect(fx.journal()).toContain("server-restart");
    expect(fx.ran("server-start")).not.toBe("");
    // The idle clock kept running through the outage.
    expect(fx.journal()).toMatch(/heartbeat .*server=fora/);
    expect(fx.journal()).toContain("idle-stop");
  }, 40_000);

  it("gives a busy server time before restarting it, since a restart would cut working agents", async () => {
    const server = await fakeCodebitServer();
    server.down = true;
    const hungServer = (hungTicks: string, maxTicks: string) => {
      const fx = watchdogFixture(server);
      // The server process exists but does not answer: a stand-in we can lose.
      const standIn = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        windowsHide: true,
      });
      children.push(standIn);
      writeFileSync(join(fx.dir, "codebit-server.pid"), String(standIn.pid));
      const run = runPython(WATCHDOG, ["60"], {
        ...fx.env,
        CODEBIT_SERVER_HUNG_TICKS: hungTicks,
        CODEBIT_WATCHDOG_MAX_TICKS: maxTicks,
      });
      return { fx, run, standIn };
    };

    // Unresponsive for 3 cycles with a 5-cycle tolerance: left alone.
    const patient = hungServer("5", "3");
    expect(await patient.run.exited).toBe(0);
    expect(patient.fx.journal()).not.toContain("server-restart");
    expect(patient.fx.ran("server-start")).toBe("");
    expect(patient.standIn.exitCode).toBeNull();

    // Past the tolerance it is replaced.
    const replaced = hungServer("3", "4");
    expect(await replaced.run.exited).toBe(0);
    expect(replaced.fx.journal()).toMatch(/server-restart reason=sem_resposta/);
    expect(replaced.fx.ran("server-start")).not.toBe("");
  }, 60_000);

  it("writes down when the VM is left without protection against Colab's idle reclaim", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 1, workingTasks: 1, waitingTasks: 0, lastWorkAt: 0 };
    const fx = watchdogFixture(server);
    // The keeper is alive and reporting, but has no vigil cell and no token to arm one.
    writeFileSync(
      join(fx.dir, "codebit-keeper.status"),
      JSON.stringify({
        pid: process.pid,
        state: "desprotegida",
        cells: 0,
        cellsWanted: 2,
        canRearm: false,
        lastError: "",
        updatedAt: Math.floor(Date.now() / 1000) + 3600,
      }),
    );
    const run = runPython(WATCHDOG, ["60"], {
      ...fx.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "3",
    });

    expect(await run.exited).toBe(0);
    expect(fx.journal()).toMatch(/vm-desprotegida ciclos=2 pode_rearmar=0/);
    expect(fx.journal()).toMatch(/heartbeat .*keeper=desprotegida celulas=0\/2 pode_rearmar=0/);
    // Restarting the keeper would not help: it is not restarted.
    expect(fx.journal()).not.toContain("keeper-restart");
  }, 40_000);

  it("restarts a missing keeper and leaves a healthy one alone", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 1, workingTasks: 1, waitingTasks: 0, lastWorkAt: 0 };

    const missing = watchdogFixture(server, { keeperHealthy: false });
    const first = runPython(WATCHDOG, ["60"], {
      ...missing.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "12",
    });
    expect(await first.exited).toBe(0);
    expect(missing.journal()).toMatch(/keeper-restart reason=processo_ausente/);
    // One restart over twelve cycles: the stand-in keeper then reports itself healthy.
    await waitFor(() => missing.ran("keeper").trim() !== "", 10_000, "keeper substituto");
    expect(missing.ran("keeper").trim().split("\n")).toEqual(["start"]);
    expect(missing.journal().match(/keeper-restart/g)).toHaveLength(1);

    const healthy = watchdogFixture(server);
    const second = runPython(WATCHDOG, ["60"], {
      ...healthy.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "3",
    });
    expect(await second.exited).toBe(0);
    expect(healthy.journal()).not.toContain("keeper-restart");
    expect(healthy.ran("keeper")).toBe("");
  }, 60_000);

  it("resumes the idle clock after being revived instead of starting it over", async () => {
    const server = await fakeCodebitServer();
    const fx = watchdogFixture(server);
    // Last activity 57 s ago with a 1-minute limit: 3 s left, not a fresh minute.
    writeFileSync(
      join(fx.dir, "codebit-last-activity"),
      String(Math.floor(Date.now() / 1000) - 57),
    );
    const started = Date.now();
    const run = runPython(WATCHDOG, ["1"], fx.env);

    expect(await run.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(fx.journal()).toContain("resumed=1");
    expect(fx.journal()).not.toContain(" boot ");
    expect(fx.journal()).toContain("idle-stop");
  }, 60_000);

  it("records at boot whether the previous VM was shut down or reclaimed", async () => {
    const server = await fakeCodebitServer();
    server.info = { activeTasks: 1, workingTasks: 1, waitingTasks: 0, lastWorkAt: 0 };

    const reclaimed = watchdogFixture(server);
    writeFileSync(
      join(reclaimed.dir, "codebit-vm-journal.log"),
      [
        "2026-11-29T19:16:00Z boot host=old commit=abc",
        "2026-11-29T19:36:00Z heartbeat up_min=20 idle_min=20",
        "",
      ].join("\n"),
    );
    const first = runPython(WATCHDOG, ["60"], {
      ...reclaimed.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "1",
    });
    expect(await first.exited).toBe(0);
    expect(reclaimed.journal()).toMatch(
      /sessao-anterior-sem-desligamento iniciada=2026-11-29T19:16:00Z ultimo_registro=2026-11-29T19:36:00Z/,
    );

    const orderly = watchdogFixture(server);
    writeFileSync(
      join(orderly.dir, "codebit-vm-journal.log"),
      [
        "2026-11-29T19:16:00Z boot host=old commit=abc",
        "2026-11-29T20:16:00Z stop-begin reason=idle skip_unassign=0",
        "",
      ].join("\n"),
    );
    const second = runPython(WATCHDOG, ["60"], {
      ...orderly.env,
      CODEBIT_WATCHDOG_MAX_TICKS: "1",
    });
    expect(await second.exited).toBe(0);
    expect(orderly.journal()).not.toContain("sessao-anterior-sem-desligamento");
    expect(orderly.journal()).toMatch(/ boot /);
  }, 60_000);

  it("stands down without touching anything while a shutdown is in progress", async () => {
    const server = await fakeCodebitServer();
    const fx = watchdogFixture(server, { keeperHealthy: false });
    writeFileSync(join(fx.dir, "codebit-stopping"), "usuario\n");
    const run = runPython(WATCHDOG, ["0.02"], fx.env);

    expect(await run.exited).toBe(0);
    expect(fx.ran("stop")).toBe("");
    expect(fx.ran("keeper")).toBe("");
    expect(fx.journal()).toContain("watchdog-exit");
  }, 40_000);
});

// ---------------------------------------------------------------- desktop ColabService

interface FakeVm {
  name: string;
  endpoint: string;
  hardware: string;
}

const PROXY_TOKEN = "proxy-token-curto-da-vm";
const OAUTH_REFRESH = "1//refresh-da-conta-colab";

// The files a boot/attach script leaves for the VM's keeper, decoded.
function vmFilesIn(script: string): Record<string, any> {
  const files: Record<string, any> = {};
  const re =
    /_cb_os\.open\("([^"]+)", [^\n]+\n[^\n]+\n\s+_cb_f\.write\(_cb_b64\.b64decode\("([^"]+)"\)\)/g;
  for (const m of script.matchAll(re))
    files[m[1]] = JSON.parse(Buffer.from(m[2], "base64").toString("utf8"));
  return files;
}

function fakeColabRunner(opts: {
  vms: FakeVm[];
  health?: "ok" | "down";
  // What the VM's keeper reports after receiving the tunnel token.
  protection?: string;
  // Called on every `colab sessions`, so a test can make a VM vanish over time.
  onSessions?: (vms: FakeVm[]) => void;
}) {
  const cli: { args: string[]; stdin?: string }[] = [];
  const py: { code: string; args: string[] }[] = [];
  const runner: ColabRunner = {
    async detect() {
      return { spec: { bin: "mock-colab", prefixArgs: [] }, version: "colab 0.8.0" };
    },
    async run(_spec, args, runOpts) {
      cli.push({ args, stdin: runOpts?.stdin });
      if (args.includes("usage")) {
        return {
          code: 0,
          stdout: `Current balance: 100.00 compute units\nUsage rate: 1.00/hr\nActive assignments: ${opts.vms.length}\n`,
          stderr: "",
          needsAuth: false,
        };
      }
      if (args.includes("sessions")) {
        opts.onSessions?.(opts.vms);
        return {
          code: 0,
          stdout: opts.vms.length
            ? opts.vms
                .map(
                  (v) =>
                    `[${v.name}] ${v.endpoint} | Hardware: ${v.hardware} | Shape: Standard | Variant: GPU\n`,
                )
                .join("")
            : "[colab] No active sessions found on server.\n",
          stderr: "",
          needsAuth: false,
        };
      }
      if (args.includes("exec")) {
        if (runOpts?.stdin?.includes("CODEBIT_ATTACH_HEALTH")) {
          runOpts.onLine?.(`CODEBIT_ATTACH_HEALTH=${opts.health ?? "ok"}`, "stdout");
          runOpts.onLine?.("CODEBIT_READY_GPU=NVIDIA L4", "stdout");
          runOpts.onLine?.("CODEBIT_READY_URL=http://100.64.0.7:4789", "stdout");
          runOpts.onLine?.("CODEBIT_READY_DNS=http://codebit-colab:4789", "stdout");
          if ((opts.health ?? "ok") === "ok")
            runOpts.onLine?.("CODEBIT_READY_TOKEN=tok-live-vm", "stdout");
          runOpts.onLine?.(
            `CODEBIT_VM_PROTECTION=${opts.protection ?? "protegida:2/2"}`,
            "stdout",
          );
        } else if (runOpts?.stdin?.includes("stop.sh")) {
          runOpts.onLine?.("[stop] Backup concluído.", "stdout");
          runOpts.onLine?.("CODEBIT_STOP_DONE=1", "stdout");
        }
        return { code: 0, stdout: "", stderr: "", needsAuth: false };
      }
      if (args.includes("stop")) {
        const name = args[args.indexOf("-s") + 1];
        const idx = opts.vms.findIndex((v) => v.name === name);
        if (idx >= 0) opts.vms.splice(idx, 1);
        return { code: 0, stdout: "stopped", stderr: "", needsAuth: false };
      }
      return { code: 0, stdout: "", stderr: "", needsAuth: false };
    },
    async runPython(_spec, code, args) {
      py.push({ code, args });
      // The Colab API's tunnel token for a running VM, plus the account's
      // OAuth credential from the colab-cli keyring.
      if (code.includes("token_expires_in_seconds")) {
        const vm = opts.vms.find((v) => !args[1] || v.endpoint === args[1]);
        return {
          code: 0,
          stdout:
            JSON.stringify(
              vm
                ? {
                    proxy: {
                      url: `https://${vm.endpoint}.prod.r.colab.dev`,
                      token: PROXY_TOKEN,
                      expiresAtMs: Date.now() + 3_600_000,
                    },
                    oauth: {
                      endpoint: vm.endpoint,
                      accessToken: "ya29.acesso",
                      refreshToken: OAUTH_REFRESH,
                      clientId: "cid.apps.googleusercontent.com",
                      clientSecret: "csec-oauth",
                    },
                  }
                : {},
            ) + "\n",
          stderr: "",
          needsAuth: false,
        };
      }
      if (code.includes("state.store.add")) {
        const vm = opts.vms.find((v) => v.endpoint === args[0]);
        if (vm) vm.name = "codebit";
      }
      if (code.includes("state.client.unassign")) {
        const idx = opts.vms.findIndex((v) => v.endpoint === args[0]);
        if (idx >= 0) opts.vms.splice(idx, 1);
      }
      return { code: 0, stdout: "ok", stderr: "", needsAuth: false };
    },
    spawnInteractive() {
      throw new Error("not used");
    },
  };
  return { runner, cli, py, vms: opts.vms };
}

function colabService(
  runner: ColabRunner,
  extra: { selfStopWaitMs?: number; selfStopPollMs?: number } = {},
) {
  const dir = tempDir();
  const store = new Store(dir);
  closers.push(() => store.close());
  const crypto = createFileCrypto(join(dir, "master.key"));
  const service = new ColabService({ store, crypto, emit: () => {}, runner, ...extra });
  return { service, store };
}

describe("ColabService: one VM shared by Desktop and phone", () => {
  it("attaches to a VM this PC started without restarting anything on it", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
    });
    const { service } = colabService(fake.runner);
    await service.refresh();
    fake.cli.length = 0;

    const res = await service.attachVm("codebit");
    expect(res).toMatchObject({
      url: "http://100.64.0.7:4789",
      dnsUrl: "http://codebit-colab:4789",
      token: "tok-live-vm",
      gpu: "NVIDIA L4",
      sessionName: "codebit",
    });
    const execs = fake.cli.filter((c) => c.args.includes("exec"));
    expect(execs).toHaveLength(1);
    // Read-only probe: no Drive mount, no git sync, no bootstrap, no stop.
    expect(execs[0].stdin).not.toContain("bootstrap.sh");
    expect(execs[0].stdin).not.toContain("git");
    expect(execs[0].stdin).not.toContain("stop.sh");
    expect(fake.cli.some((c) => c.args.includes("new"))).toBe(false);
    expect(fake.cli.some((c) => c.args.includes("stop"))).toBe(false);
    // The only extra call asks Colab for this VM's tunnel token, which the
    // probe leaves on the VM so its keeper can re-arm whatever it lost.
    expect(fake.py).toHaveLength(1);
    expect(fake.py[0].args).toEqual(["codebit", "gpu-l4-s-pc-1"]);
    const files = vmFilesIn(execs[0].stdin!);
    expect(files["/tmp/codebit-colab-proxy.json"]).toMatchObject({
      url: "https://gpu-l4-s-pc-1.prod.r.colab.dev",
      token: PROXY_TOKEN,
    });
    // And what lets the keeper renew that token by itself an hour later.
    expect(files["/run/codebit-colab-keepalive.json"]).toMatchObject({
      endpoint: "gpu-l4-s-pc-1",
      refreshToken: OAUTH_REFRESH,
    });
    expect(res.vmProtected).toBe(true);
    // No credential ever reaches the on-screen log.
    const log = service.state().bootLog.join("\n");
    for (const secret of ["tok-live-vm", PROXY_TOKEN, OAUTH_REFRESH, "csec-oauth", "ya29.acesso"])
      expect(log).not.toContain(secret);
    expect(log).toContain("Proteção contra a ociosidade do Colab ativa (2/2");
    expect(service.state().booting).toBe(false);
  });

  it("says so when the VM it attached to is not protected against Colab's idle reclaim", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
      protection: "desprotegida:0/2",
    });
    const { service } = colabService(fake.runner);
    await service.refresh();

    const res = await service.attachVm("codebit");
    expect(res.vmProtected).toBe(false);
    expect(service.state().bootLog.join("\n")).toContain(
      "[aviso] VM sem proteção contra a ociosidade do Colab (desprotegida:0/2)",
    );
  });

  it("attaches to a VM started from the phone by adopting it first", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "?", endpoint: "gpu-g4-s-apk-9", hardware: "G4" }],
    });
    const { service } = colabService(fake.runner);
    await service.refresh();
    expect(service.state().sessions[0].name).toBe("?");

    const res = await service.attachVm("?", "gpu-g4-s-apk-9");
    expect(res.token).toBe("tok-live-vm");
    expect(res.sessionName).toBe("codebit");
    // Adopted first, then asked for its tunnel token.
    expect(fake.py).toHaveLength(2);
    expect(fake.py[0].code).toContain("state.store.add");
    expect(fake.py[0].args).toEqual(["gpu-g4-s-apk-9", "codebit"]);
    expect(fake.py[1].args).toEqual(["codebit", "gpu-g4-s-apk-9"]);
    const exec = fake.cli.find((c) => c.args.includes("exec"))!;
    expect(exec.args[exec.args.indexOf("-s") + 1]).toBe("codebit");
  });

  it("finds the running VM on its own when asked to attach before any refresh", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "?", endpoint: "gpu-t4-s-apk-2", hardware: "T4" }],
    });
    const { service } = colabService(fake.runner);

    const res = await service.attachVm();
    expect(res.url).toBe("http://100.64.0.7:4789");
    expect(fake.py[0].args[0]).toBe("gpu-t4-s-apk-2");
  });

  it("explains what to do when the VM is on but Codebit is not answering on it", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
      health: "down",
    });
    const { service } = colabService(fake.runner);
    await service.refresh();

    await expect(service.attachVm("codebit")).rejects.toThrow(
      "A VM está ligada, mas o Codebit não está respondendo nela. Use Reiniciar serviço (manter VM).",
    );
    expect(service.state().booting).toBe(false);
  });

  it("refuses to attach when no VM is running", async () => {
    const fake = fakeColabRunner({ vms: [] });
    const { service } = colabService(fake.runner);

    await expect(service.attachVm()).rejects.toThrow(
      "Nenhuma VM ativa encontrada na sua conta Google Colab. Clique em Ligar VM.",
    );
    expect(fake.cli.some((c) => c.args.includes("exec"))).toBe(false);
  });

  it("lets a VM that is shutting itself down finish its backup instead of releasing it early", async () => {
    let polls = 0;
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
      // The VM releases itself after its backup, a few polls in.
      onSessions: (vms) => {
        polls++;
        if (polls >= 4) vms.length = 0;
      },
    });
    const { service } = colabService(fake.runner, {
      selfStopWaitMs: 5000,
      selfStopPollMs: 10,
    });
    await service.refresh();
    fake.cli.length = 0;

    const state = await service.stopVm("codebit", undefined, { selfStopping: true });
    expect(state.sessions).toHaveLength(0);
    expect(fake.cli.some((c) => c.args.includes("stop"))).toBe(false);
    expect(fake.cli.some((c) => c.args.includes("exec"))).toBe(false);
    expect(fake.py).toHaveLength(0);
  });

  it("releases the VM itself when the self-shutdown never completes", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
    });
    const { service } = colabService(fake.runner, {
      selfStopWaitMs: 60,
      selfStopPollMs: 10,
    });
    await service.refresh();
    fake.cli.length = 0;

    const state = await service.stopVm("codebit", undefined, { selfStopping: true });
    expect(state.sessions).toHaveLength(0);
    expect(fake.cli.some((c) => c.args.includes("stop"))).toBe(true);
  });

  it("runs the final backup on the VM before releasing it from the Desktop", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "codebit", endpoint: "gpu-l4-s-pc-1", hardware: "L4" }],
    });
    const { service } = colabService(fake.runner);
    await service.refresh();
    fake.cli.length = 0;

    await service.stopVm("codebit");
    const order = fake.cli
      .filter((c) => c.args.includes("exec") || c.args.includes("stop"))
      .map((c) => (c.args.includes("exec") ? "exec" : "stop"));
    expect(order).toEqual(["exec", "stop"]);
    const backup = fake.cli.find((c) => c.args.includes("exec"))!;
    expect(backup.stdin).toContain("/content/codebit/cloud/colab/stop.sh");
    // The Desktop releases the VM afterwards, so stop.sh must not do it mid-backup.
    expect(backup.stdin).toContain('env["CODEBIT_SKIP_UNASSIGN"] = "1"');
    expect(service.state().bootLog.join("\n")).not.toContain("CODEBIT_STOP_DONE");
  });

  it("hands the backup script to an externally started VM before unassigning it", async () => {
    const fake = fakeColabRunner({
      vms: [{ name: "?", endpoint: "gpu-g4-s-apk-9", hardware: "G4" }],
    });
    const { service } = colabService(fake.runner);
    await service.refresh();

    const state = await service.stopVm("?", "gpu-g4-s-apk-9");
    expect(state.sessions).toHaveLength(0);
    const unassign = fake.py.find((c) => c.code.includes("state.client.unassign"))!;
    expect(unassign.args[0]).toBe("gpu-g4-s-apk-9");
    expect(unassign.args[1]).toContain("stop.sh");
    expect(unassign.code).toContain("rt.execute_code(sys.argv[2]");
  });

  it("moves the old 25-minute default to one hour but keeps a deliberate choice", () => {
    const fake = fakeColabRunner({ vms: [] });
    const { service, store } = colabService(fake.runner);
    const legacy = {
      id: "colab",
      gpu: "G4",
      highMem: false,
      fallbackGpu: true,
      repo: "https://example.com/repo.git",
      branch: "main",
      tsHostname: "codebit-colab",
    };
    // What every install saved before the one-hour policy existed.
    store.put("colab-config", { ...legacy, idleMinutes: 25 });
    expect(service.state().config.idleMinutes).toBe(60);

    // Saving anything else keeps the migrated value.
    service.saveConfig({ gpu: "L4" });
    expect(service.state().config.idleMinutes).toBe(60);

    // 25 typed by the user under the new policy is a choice and stays.
    service.saveConfig({ idleMinutes: 25 });
    expect(service.state().config.idleMinutes).toBe(25);
    service.saveConfig({ gpu: "G4" });
    expect(service.state().config.idleMinutes).toBe(25);

    // A value that was never the default is untouched by the migration.
    store.put("colab-config", { ...legacy, idleMinutes: 40 });
    expect(service.state().config.idleMinutes).toBe(40);
  });

  it("boots the VM with its tunnel token and the means to renew it, before the keeper starts", async () => {
    const fake = fakeColabRunner({ vms: [] });
    const { service } = colabService(fake.runner);
    service.saveConfig({ tsAuthKey: "tskey-auth-teste" });
    // `colab new` allocates the VM the boot then runs on.
    const run = fake.runner.run.bind(fake.runner);
    fake.runner.run = async (spec, args, runOpts) => {
      if (args.includes("new")) {
        fake.vms.push({ name: "codebit", endpoint: "gpu-g4-s-novo-1", hardware: "G4" });
        return { code: 0, stdout: "ok", stderr: "", needsAuth: false };
      }
      if (args.includes("exec") && runOpts?.stdin?.includes("bootstrap.sh")) {
        runOpts.onLine?.("CODEBIT_READY_URL=http://100.64.0.9:4789", "stdout");
        runOpts.onLine?.("CODEBIT_READY_TOKEN=tok-boot", "stdout");
        fake.cli.push({ args, stdin: runOpts.stdin });
        return { code: 0, stdout: "", stderr: "", needsAuth: false };
      }
      return run(spec, args, runOpts);
    };

    const boot = await service.startVm({ gpu: "G4", fallbackGpu: false });
    expect(boot.url).toBe("http://100.64.0.9:4789");
    const script = fake.cli.find((c) => c.stdin?.includes("bootstrap.sh"))!.stdin!;
    const files = vmFilesIn(script);
    expect(files["/tmp/codebit-colab-proxy.json"]).toMatchObject({
      url: "https://gpu-g4-s-novo-1.prod.r.colab.dev",
      token: PROXY_TOKEN,
    });
    expect(files["/run/codebit-colab-keepalive.json"]).toEqual({
      endpoint: "gpu-g4-s-novo-1",
      accessToken: "ya29.acesso",
      refreshToken: OAUTH_REFRESH,
      clientId: "cid.apps.googleusercontent.com",
      clientSecret: "csec-oauth",
    });
    // Both are on the VM, owner-only, before bootstrap.sh starts the keeper.
    for (const file of Object.keys(files)) {
      expect(script.indexOf(file)).toBeLessThan(script.indexOf("bootstrap.sh"));
      expect(script).toContain(`_cb_os.open("${file}", _cb_os.O_WRONLY | _cb_os.O_CREAT | _cb_os.O_TRUNC, 0o600)`);
    }
    const log = service.state().bootLog.join("\n");
    for (const secret of [PROXY_TOKEN, OAUTH_REFRESH, "csec-oauth"])
      expect(log).not.toContain(secret);
  });

  it("tells the VM which idle policy the client speaks and always exports the idle limit", () => {
    const boot = buildColabBootstrapPython({
      repo: "https://example.com/repo.git",
      branch: "main",
      tsHostname: "codebit-colab",
      idleMinutes: 60,
    });
    expect(boot).toContain('env["CODEBIT_IDLE_POLICY"] = "2"');
    // Without credentials nothing is written for the keeper.
    expect(vmFilesIn(boot)).toEqual({});
    const payload = /base64\.b64decode\("([^"]+)"\)/.exec(boot)![1];
    expect(
      JSON.parse(Buffer.from(payload, "base64").toString("utf8")).idleMinutes,
    ).toBe("60");

    const fake = fakeColabRunner({ vms: [] });
    const { service } = colabService(fake.runner);
    const uri = service.exportMobileBundle().uri;
    const decoded = JSON.parse(
      gunzipSync(
        Buffer.from(uri.slice("codebit-colab://v1/".length), "base64url"),
      ).toString("utf8"),
    );
    expect(decoded.idleMinutes).toBe(60);
  });
});

describe("What the VM tells the screens about itself", () => {
  it("reports protection and the lifecycle diary, and treats a silent keeper as no protection", async () => {
    const dir = tempDir();
    const status = join(dir, "keeper.status");
    const diary = join(dir, "journal.log");
    writeFileSync(
      diary,
      Array.from({ length: 60 }, (_, i) => `2026-11-29T20:${String(i).padStart(2, "0")}:00Z heartbeat up_min=${i}`).join("\n") + "\n",
    );
    const telemetry = (updatedAt: number, state = "protegida") => {
      writeFileSync(
        status,
        JSON.stringify({ state, cells: state === "protegida" ? 2 : 0, cellsWanted: 2, canRearm: true, updatedAt }),
      );
      return collectMachineTelemetry({
        startedAt: Date.now(),
        activeTasks: 0,
        keeperStatusPath: status,
        vmJournalPath: diary,
        runner: async () => ({ stdout: "", stderr: "", code: 1 }),
      });
    };
    const nowSec = Math.floor(Date.now() / 1000);

    const fresh = await telemetry(nowSec);
    expect(fresh.vmProtection).toEqual({ state: "protegida", cells: 2, cellsWanted: 2, canRearm: true });
    // Newest 40 lines of the diary, newest last.
    expect(fresh.vmJournal).toHaveLength(40);
    expect(fresh.vmJournal!.at(-1)).toContain("up_min=59");

    expect((await telemetry(nowSec, "desprotegida")).vmProtection).toMatchObject({
      state: "desprotegida",
      cells: 0,
    });

    // A keeper that stopped reporting is not guarding anything, whatever it said last.
    expect((await telemetry(nowSec - 600)).vmProtection).toEqual({
      state: "ausente",
      cells: 0,
      cellsWanted: 2,
      canRearm: false,
    });

    rmSync(status);
    expect(readVmProtection(status)).toEqual({ state: "ausente", cells: 0, cellsWanted: 0, canRearm: false });
  });
});
