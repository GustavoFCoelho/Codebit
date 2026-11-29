import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startCodebitServer } from "../src/server/index";
import { browseDirectory, createFileCrypto } from "../src/main/platform";
import type { AgentId, Installation } from "../src/shared/types";

const fixture = resolve("tests/fixtures/agent.mjs");
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempDir(prefix = "codebit-cloud-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }),
  );
  return dir;
}

function fakeInstallation(agent: AgentId): Installation {
  return {
    agent,
    path: fixture,
    command: process.execPath,
    args: [fixture, agent],
    version: "1.0.0",
  };
}

describe("Codebit Headless Server e Camada Linux (Fase 1)", () => {
  it("cifra e decifra segredos com AES-256-GCM e rejeita adulteração", async () => {
    const dir = await tempDir();
    const keyFile = join(dir, "master.key");
    const box1 = createFileCrypto(keyFile, "");
    const ciphertext = box1.encrypt("minha-chave-secreta-123");
    expect(ciphertext.startsWith("v1:")).toBe(true);
    expect(ciphertext).not.toContain("minha-chave-secreta-123");

    // A second instance reading the persisted master.key decrypts cleanly.
    const box2 = createFileCrypto(keyFile, "");
    expect(box2.decrypt(ciphertext)).toBe("minha-chave-secreta-123");

    // Tampering with ciphertext fails GCM authentication.
    const parts = ciphertext.split(":");
    parts[3] = Buffer.from("adulterado").toString("base64");
    expect(() => box2.decrypt(parts.join(":"))).toThrow();
  });

  it("navega diretórios remotos e sinaliza repositórios Git", async () => {
    const root = await tempDir();
    await mkdir(join(root, "jogo-alpha", ".git"), { recursive: true });
    await mkdir(join(root, "videos"), { recursive: true });
    await mkdir(join(root, ".oculto"), { recursive: true });

    const listing = await browseDirectory(root);
    expect(listing.path).toBe(resolve(root));
    expect(listing.entries.map((e) => e.name)).toEqual([
      "jogo-alpha",
      "videos",
    ]);
    expect(listing.entries[0].isGit).toBe(true);
    expect(listing.entries[1].isGit).toBe(false);
  });

  it("expõe RPC autenticado, SSE, mídia e execução de agente via HTTP sem Electron", async () => {
    const dataDir = await tempDir("codebit-srv-data-");
    const workspace = await tempDir("codebit-srv-ws-");
    const projDir = join(workspace, "meu-jogo");
    await mkdir(projDir, { recursive: true });
    // Minimal 1x1 PNG inside the project folder to test authenticated /media/file.
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    await writeFile(join(projDir, "preview.png"), png1x1);
    await writeFile(join(projDir, "secret.txt"), "nao-servir-texto");

    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());

    srv.runtime.agents = (["claude", "codex", "antigravity"] as AgentId[]).map(
      (id) => ({
        id,
        name: id,
        auth: "ready",
        models: [],
        installations: [fakeInstallation(id)],
        selected: fakeInstallation(id),
      }),
    );

    const call = async (
      method: string,
      args: any = {},
      token = srv.token,
    ) => {
      const res = await fetch(`${srv.url}/api/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ method, args }),
      });
      return { status: res.status, body: await res.json() };
    };

    // 1. Health endpoint works without auth and leaks no sensitive data.
    const health = await fetch(`${srv.url}/api/health`).then((r) => r.json());
    expect(health.ok).toBe(true);
    expect(health.mode).toBe("headless");

    // 2. Unauthorized requests are blocked with 401.
    expect((await call("server.info", {}, "")).status).toBe(401);
    expect((await call("server.info", {}, "token-errado")).status).toBe(401);

    // 3. Unknown RPC method is blocked with 403.
    expect((await call("system.exec", {})).status).toBe(403);

    // 4. server.info reports headless mode and host metadata.
    const info = await call("server.info");
    expect(info.status).toBe(200);
    expect(info.body.ok).toBe(true);
    expect(info.body.result.mode).toBe("headless");

    // 5. Open SSE stream before creating/sending a task to verify live refresh events.
    const sseAbort = new AbortController();
    cleanups.push(() => sseAbort.abort());
    const sseRes = await fetch(
      `${srv.url}/api/events?token=${encodeURIComponent(srv.token)}`,
      { signal: sseAbort.signal },
    );
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const readPump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
        }
      } catch {
        /* Aborted during cleanup. */
      }
    })();

    // 6. Save a secret (encrypted with AES-256-GCM) and verify snapshot never leaks its value.
    const savedSecret = await call("secrets.save", {
      name: "CLOUD_TEST_TOKEN",
      value: "segredo-ultra-confidencial",
      description: "Teste",
    });
    expect(savedSecret.body.ok).toBe(true);
    const snap = await call("snapshot");
    expect(JSON.stringify(snap.body)).not.toContain(
      "segredo-ultra-confidencial",
    );

    // 7. Add remote project by path, trust it, create a task and run a turn with fixture CLI.
    const added = await call("project.add", { path: projDir });
    expect(added.body.ok).toBe(true);
    const project = added.body.result;
    await call("project.trust", { id: project.id, trusted: true });

    const created = await call("task.create", {
      projectId: project.id,
      title: "Teste Remoto",
      agent: "claude",
    });
    expect(created.body.ok).toBe(true);
    const taskId = created.body.result.id;

    const sent = await call("task.send", {
      id: taskId,
      text: "Oi servidor remoto",
    });
    expect(sent.body.ok).toBe(true);

    // Wait for fixture turn completion.
    let taskState: any;
    for (let i = 0; i < 40; i++) {
      const read = await call("task.read", { id: taskId });
      taskState = read.body.result;
      if (
        taskState.task.status === "idle" &&
        taskState.entries.some((e: any) => e.kind === "assistant")
      )
        break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(taskState.task.status).toBe("idle");
    expect(
      taskState.entries.some(
        (e: any) =>
          e.kind === "assistant" && e.text.includes("Olá, ação concluída."),
      ),
    ).toBe(true);

    // 8. Media endpoint serves images inside the task folder and refuses non-images.
    const imgRes = await fetch(
      `${srv.url}/media/file/${encodeURIComponent(taskId)}?path=preview.png&token=${encodeURIComponent(srv.token)}`,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-type")).toBe("image/png");

    const txtRes = await fetch(
      `${srv.url}/media/file/${encodeURIComponent(taskId)}?path=secret.txt&token=${encodeURIComponent(srv.token)}`,
    );
    expect(txtRes.status).toBe(404);

    // 9. SSE stream received refresh events during execution.
    expect(sseBuffer).toContain('"type":"refresh"');
    sseAbort.abort();
    await readPump;
  });

  it("cria CODEBIT_SCRATCH efêmero por tarefa e limpa automaticamente ao arquivar ou chamar task.cleanScratch", async () => {
    const dataDir = await tempDir("codebit-scr-data-");
    const scratchRoot = await tempDir("codebit-scr-root-");
    const prevRoot = process.env.CODEBIT_SCRATCH_ROOT;
    const prevEphemeral = process.env.CODEBIT_EPHEMERAL_VM;
    process.env.CODEBIT_SCRATCH_ROOT = scratchRoot;
    process.env.CODEBIT_EPHEMERAL_VM = "1";
    cleanups.push(() => {
      if (prevRoot === undefined) delete process.env.CODEBIT_SCRATCH_ROOT;
      else process.env.CODEBIT_SCRATCH_ROOT = prevRoot;
      if (prevEphemeral === undefined) delete process.env.CODEBIT_EPHEMERAL_VM;
      else process.env.CODEBIT_EPHEMERAL_VM = prevEphemeral;
    });

    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());

    const call = async (method: string, args: any = {}) => {
      const res = await fetch(`${srv.url}/api/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${srv.token}`,
        },
        body: JSON.stringify({ method, args }),
      });
      return res.json();
    };

    const created = await call("task.create", {
      projectId: "",
      title: "Armadura Elden Ring",
      agent: "claude",
    });
    const taskId = created.result.id as string;
    const scratchDir = srv.runtime.taskScratchDir(taskId)!;
    await mkdir(scratchDir, { recursive: true });
    await writeFile(join(scratchDir, "armadura_temp.blend"), "heavy-blend-data");

    // Manual cleanup via RPC removes the heavy temporary folder.
    const cleaned = await call("task.cleanScratch", { id: taskId });
    expect(cleaned.ok).toBe(true);
    expect(cleaned.result.cleaned).toBe(true);
    const { existsSync } = await import("node:fs");
    expect(existsSync(scratchDir)).toBe(false);

    // Archiving a finished task also cleans its ephemeral scratch automatically.
    await mkdir(scratchDir, { recursive: true });
    await writeFile(join(scratchDir, "bake_temp.png"), "heavy-bake");
    const archived = await call("task.update", {
      id: taskId,
      patch: { archived: true },
    });
    expect(archived.ok).toBe(true);
    for (let i = 0; i < 20 && existsSync(scratchDir); i++)
      await new Promise((r) => setTimeout(r, 25));
    expect(existsSync(scratchDir)).toBe(false);
  });

  it("registra o MCP oficial do Higgsfield de forma idempotente no banco SQLite via register-mcp.mjs", async () => {
    const dataDir = await tempDir("codebit-mcp-reg-");
    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    // Persist default settings record so register-mcp.mjs can update it.
    srv.store.saveSettings(srv.store.settings());
    await srv.close();

    const { capture } = await import("../src/main/process");
    const script = resolve("cloud/colab/register-mcp.mjs");
    const r1 = await capture(process.execPath, [script, dataDir]);
    expect(r1.code).toBe(0);
    const r2 = await capture(process.execPath, [script, dataDir]);
    expect(r2.code).toBe(0);

    const { Store } = await import("../src/main/store");
    const reopened = new Store(dataDir);
    cleanups.push(() => reopened.close());
    const hf = reopened.settings().mcp.filter((m) => m.name === "higgsfield");
    expect(hf).toHaveLength(1);
    expect(hf[0].transport).toBe("http");
    expect(hf[0].url).toBe("https://mcp.higgsfield.ai/mcp");
  });

  it("recria automaticamente a pasta scratch ausente ao retomar conversa sem projeto em VM efêmera", async () => {
    const dataDir = await tempDir("codebit-resume-scratch-");
    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());
    srv.runtime.agents = [
      {
        id: "claude",
        name: "Claude",
        auth: "ready",
        models: [],
        installations: [fakeInstallation("claude")],
        selected: fakeInstallation("claude"),
      },
    ];

    const task = await srv.runtime.createTask({
      projectId: "",
      title: "Conversa restaurada do Drive",
      agent: "claude",
    });
    // Simulate ephemeral VM restart wiping /tmp/codebit-data/scratch/<id>.
    await rm(task.cwd, { recursive: true, force: true });

    await srv.runtime.send(task.id, "teste apos reinicio");
    for (let i = 0; i < 40; i++) {
      if (srv.runtime.task(task.id).status === "idle") break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(srv.runtime.task(task.id).status).toBe("idle");
    const entries = srv.store.entries(task.id);
    expect(entries.some((e) => e.kind === "assistant")).toBe(true);
  });
});

describe("Sinal de atividade para o auto-stop da VM (server.info)", () => {
  it("conta só agente atuando: nem clientes conectados nem tarefa aguardando o usuário", async () => {
    const dataDir = await tempDir("codebit-act-data-");
    const workspace = await tempDir("codebit-act-ws-");
    const startedBefore = Date.now();
    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());
    srv.runtime.agents = (["claude"] as AgentId[]).map((id) => ({
      id,
      name: id,
      auth: "ready",
      models: [],
      installations: [fakeInstallation(id)],
      selected: fakeInstallation(id),
    }));

    const call = async (method: string, args: any = {}) => {
      const res = await fetch(`${srv.url}/api/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${srv.token}`,
        },
        body: JSON.stringify({ method, args }),
      });
      const body = await res.json();
      expect(body.ok).toBe(true);
      return body.result;
    };
    const info = async () =>
      (await call("server.info")) as {
        activeTasks: number;
        workingTasks: number;
        waitingTasks: number;
        lastWorkAt: number;
      };

    // A client connected to the event stream and polling the server is not activity.
    const sseAbort = new AbortController();
    cleanups.push(() => sseAbort.abort());
    const sse = await fetch(
      `${srv.url}/api/events?token=${encodeURIComponent(srv.token)}`,
      { signal: sseAbort.signal },
    );
    expect(sse.status).toBe(200);
    const boot = await info();
    expect(boot.workingTasks).toBe(0);
    expect(boot.waitingTasks).toBe(0);
    expect(boot.lastWorkAt).toBeGreaterThanOrEqual(startedBefore);
    await new Promise((r) => setTimeout(r, 30));
    for (let i = 0; i < 5; i++) await info();
    expect((await info()).lastWorkAt).toBe(boot.lastWorkAt);

    const projDir = join(workspace, "proj");
    await mkdir(projDir, { recursive: true });
    const project = await call("project.add", { path: projDir });
    const task = await call("task.create", {
      projectId: project.id,
      title: "Atividade",
      agent: "claude",
    });
    const setTask = (patch: Record<string, unknown>) =>
      srv.store.put("task", { ...srv.runtime.task(task.id), ...patch });

    // Parked on an approval or a question: waiting for the user, not acting.
    setTask({ status: "waiting" });
    const waiting = await info();
    expect(waiting.workingTasks).toBe(0);
    expect(waiting.waitingTasks).toBe(1);
    expect(waiting.activeTasks).toBe(1);
    expect(waiting.lastWorkAt).toBe(boot.lastWorkAt);

    // A turn in progress is an agent acting.
    setTask({ status: "running" });
    const beforeRun = Date.now();
    const running = await info();
    expect(running.workingTasks).toBe(1);
    expect(running.waitingTasks).toBe(0);
    expect(running.lastWorkAt).toBeGreaterThanOrEqual(beforeRun);

    // Once it ends, the mark stays at the last moment of work.
    setTask({ status: "idle" });
    await new Promise((r) => setTimeout(r, 20));
    const done = await info();
    expect(done.workingTasks).toBe(0);
    expect(done.lastWorkAt).toBe(running.lastWorkAt);

    // Queued turns and background work (also behind a pending approval) count.
    setTask({ status: "queued" });
    expect((await info()).workingTasks).toBe(1);
    setTask({ status: "idle", background: 2 });
    expect((await info()).workingTasks).toBe(1);
    setTask({ status: "waiting", background: 1 });
    const mixed = await info();
    expect(mixed.workingTasks).toBe(1);
    expect(mixed.waitingTasks).toBe(0);

    setTask({ status: "idle", background: undefined });
    sseAbort.abort();
  });
});
