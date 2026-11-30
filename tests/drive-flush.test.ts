import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// cloud/colab/drive_flush.py runs here against local doubles only: a fake rclone
// remote-control endpoint on 127.0.0.1 and a fake VFS cache folder.

const PYTHON = process.platform === "win32" ? "python" : "python3";
const SCRIPT = resolve("cloud/colab/drive_flush.py");
const temps: string[] = [];
const servers: Server[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(undefined)));
  }
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "codebit-flush-"));
  temps.push(dir);
  return dir;
}
type QueueItem = { name: string; size: number; uploading?: boolean };
// The part of rclone's remote control the script uses: POST /vfs/queue.
async function fakeRc(initial: QueueItem[]) {
  const state = { queue: initial, calls: 0 };
  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/vfs/queue") {
      res.writeHead(404).end();
      return;
    }
    state.calls++;
    // Answer only after the request body was read, as a real server does.
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ queue: state.queue }));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, url, server };
}
async function closedPort() {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  await new Promise((r) => server.close(() => r(undefined)));
  return `http://127.0.0.1:${port}`;
}
function writeMeta(cache: string, name: string, dirty: boolean, size = 1000) {
  const dir = join(cache, "vfsMeta", "gdrive", "CodebitCloud", "projects");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, name),
    JSON.stringify({ ModTime: "2026-11-30T00:00:00Z", Size: size, Dirty: dirty }),
  );
}
function flush(dir: string, env: Record<string, string>) {
  let out = "";
  const child = spawn(PYTHON, ["-u", SCRIPT], {
    env: {
      ...process.env,
      PYTHONUTF8: "1",
      CODEBIT_STATE_DIR: dir,
      CODEBIT_VM_JOURNAL: join(dir, "journal.log"),
      CODEBIT_RCLONE_CACHE: join(dir, "cache"),
      CODEBIT_DRIVE_FLUSH_POLL_SEC: "0.05",
      CODEBIT_DRIVE_FLUSH_STALL_SEC: "30",
      CODEBIT_DRIVE_FLUSH_MAX_SEC: "30",
      // Other traffic on this machine must not count as upload progress.
      CODEBIT_PROC_NET_DEV: join(dir, "sem-proc-net"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  children.push(child);
  child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  child.stderr?.on("data", (d: Buffer) => (out += d.toString("utf8")));
  const exited = new Promise<number>((r) => child.on("close", (code) => r(code ?? -1)));
  return { output: () => out, exited };
}
// Waits for a line of the script instead of a fixed time: Python starts slowly on Windows.
async function said(run: { output: () => string }, text: RegExp, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (!text.test(run.output())) {
    if (Date.now() > end)
      throw new Error(`Saída esperada não apareceu (${text}): ${run.output()}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
const journal = (dir: string) => {
  try {
    return readFileSync(join(dir, "journal.log"), "utf8");
  } catch {
    return "";
  }
};

describe("Espera dos envios ao Drive antes de desligar (cloud/colab/drive_flush.py)", () => {
  it("não espera nada quando a VM não tem montagem do rclone", async () => {
    const dir = tempDir();
    const run = flush(dir, { CODEBIT_RCLONE_RC: await closedPort() });
    expect(await run.exited).toBe(0);
    expect(run.output()).toContain("nada a esperar");
    expect(journal(dir)).toBe("");
  });

  it("espera a fila do rclone zerar e registra no diário", async () => {
    const dir = tempDir();
    const rc = await fakeRc([
      { name: "projects/Elmo/entregas/elmo-v2.blend", size: 300 * 1024 * 1024, uploading: true },
      { name: "data/codebit.sqlite", size: 4 * 1024 * 1024 },
    ]);
    const run = flush(dir, { CODEBIT_RCLONE_RC: rc.url });
    await said(run, /falta\(m\) 2 arquivo\(s\), 304 MB/);
    rc.state.queue = [rc.state.queue[0]];
    await new Promise((r) => setTimeout(r, 300));
    rc.state.queue = [];
    expect(await run.exited).toBe(0);
    expect(run.output()).toMatch(/Envio ao Google Drive concluído em \d+s/);
    expect(journal(dir)).toMatch(/drive-flush ok arquivos=2 bytes=318767104 espera_s=\d+/);
  });

  it("sem o controle remoto, usa a marca de pendente do cache (VM montada por cliente antigo)", async () => {
    const dir = tempDir();
    writeMeta(join(dir, "cache"), "armadura-v3.blend", true, 2 * 1024 ** 3);
    writeMeta(join(dir, "cache"), "ja-enviado.glb", false);
    const run = flush(dir, { CODEBIT_RCLONE_RC: await closedPort() });
    await said(run, /falta\(m\) 1 arquivo\(s\), 2\.0 GB/);
    writeMeta(join(dir, "cache"), "armadura-v3.blend", false, 2 * 1024 ** 3);
    expect(await run.exited).toBe(0);
    expect(journal(dir)).toMatch(/drive-flush ok arquivos=1 /);
  });

  it("só dá por enviado quando a fila e o cache concordam", async () => {
    const dir = tempDir();
    // The queue is already empty, but the cache still marks the file as not sent.
    const rc = await fakeRc([]);
    writeMeta(join(dir, "cache"), "peca.glb", true);
    const run = flush(dir, { CODEBIT_RCLONE_RC: rc.url });
    await said(run, /falta\(m\) 1 arquivo\(s\)/);
    const callsThen = rc.state.calls;
    await new Promise((r) => setTimeout(r, 400));
    // It kept asking, and an empty queue alone did not end the wait.
    expect(rc.state.calls).toBeGreaterThan(callsThen);
    expect(run.output()).not.toContain("concluído");
    writeMeta(join(dir, "cache"), "peca.glb", false);
    expect(await run.exited).toBe(0);
    expect(run.output()).toContain("concluído");
  });

  it("desiste avisando quando o envio para de andar ou passa do tempo máximo", async () => {
    const stalledDir = tempDir();
    const stalled = await fakeRc([{ name: "preso.blend", size: 1024 * 1024 }]);
    const a = flush(stalledDir, {
      CODEBIT_RCLONE_RC: stalled.url,
      CODEBIT_DRIVE_FLUSH_STALL_SEC: "0.5",
    });
    expect(await a.exited).toBe(2);
    expect(a.output()).toMatch(/1 arquivo\(s\) \(1 MB\) não terminaram de subir.*envio parado/);
    expect(journal(stalledDir)).toMatch(
      /drive-flush incompleto pendentes=1 bytes=1048576 motivo=sem-progresso/,
    );

    // Still making progress (the queue shrinks), but past the time limit.
    const slowDir = tempDir();
    const slow = await fakeRc(
      Array.from({ length: 40 }, (_, i) => ({ name: `f${i}`, size: 10 })),
    );
    const shrink = setInterval(() => {
      if (slow.state.queue.length > 5) slow.state.queue = slow.state.queue.slice(1);
    }, 60);
    try {
      const b = flush(slowDir, {
        CODEBIT_RCLONE_RC: slow.url,
        CODEBIT_DRIVE_FLUSH_STALL_SEC: "20",
        CODEBIT_DRIVE_FLUSH_MAX_SEC: "1",
      });
      expect(await b.exited).toBe(2);
      expect(b.output()).toContain("tempo máximo atingido");
      expect(journal(slowDir)).toMatch(/motivo=tempo-maximo/);
    } finally {
      clearInterval(shrink);
    }
  });

  it("para de esperar se o rclone some no meio do envio", async () => {
    const dir = tempDir();
    const rc = await fakeRc([{ name: "a.blend", size: 5 }]);
    const run = flush(dir, { CODEBIT_RCLONE_RC: rc.url });
    await said(run, /falta\(m\) 1 arquivo\(s\)/);
    rc.server.closeAllConnections();
    await new Promise((r) => rc.server.close(() => r(undefined)));
    expect(await run.exited).toBe(2);
    expect(run.output()).toContain("parou de responder");
    expect(journal(dir)).toMatch(/motivo=rclone-ausente/);
  });
});
