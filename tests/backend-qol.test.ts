import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Worker } from "node:worker_threads";

import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { SecretVault } from "../src/main/secrets";
import { StudioService } from "../src/main/studio";
import { MobileBridge } from "../src/main/mobile-bridge";
import { createRpcHandler } from "../src/main/rpc";
import { browseDirectory, type CryptoBox } from "../src/main/platform";
import { files, fileContent, changes } from "../src/main/workspace";
import { blastRadius } from "../src/main/blast";
import { startCodebitServer } from "../src/server/index";
import type { AgentId, AppEvent, Installation } from "../src/shared/types";

const FIXTURE = resolve("tests/fixtures/agent.mjs");
const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_1X1 = Buffer.from(PNG_1X1_B64, "base64");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore cleanup errors */
    }
  }
});

async function tempDir(prefix = "codebit-qol-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }),
  );
  return dir;
}

function fakeInstallation(agent: AgentId): Installation {
  return {
    agent,
    path: FIXTURE,
    command: process.execPath,
    args: [FIXTURE, agent],
    version: "1.0.0",
  };
}

function makeCrypto(): CryptoBox {
  return {
    isAvailable: () => true,
    encrypt: (v) => Buffer.from(v, "utf8").toString("base64"),
    decrypt: (v) => Buffer.from(v, "base64").toString("utf8"),
  };
}

function makeGitRepo(dir: string) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "qol@local.test"], {
    cwd: dir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "QoL Test"], {
    cwd: dir,
    stdio: "ignore",
  });
  writeFileSync(join(dir, "README.md"), "# Demo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
}

async function waitFor(fn: () => boolean, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Condição não atendida no tempo esperado");
}

describe("Backend QoL, integridade e paridade HTTP/Mobile", () => {
  it("apara espaços em Secrets ao salvar e mascara mesmo se já houver espaços legados", async () => {
    const dir = await tempDir();
    const store = new Store(dir);
    cleanups.push(() => store.close());
    const crypto = makeCrypto();
    const vault = new SecretVault(store, crypto);

    vault.save({ name: "  API_TOKEN  ", value: "  segredo-muito-forte-999  " });
    expect(vault.value("API_TOKEN")).toBe("segredo-muito-forte-999");
    expect(vault.redact("Header: Bearer segredo-muito-forte-999")).toBe(
      "Header: Bearer [secret API_TOKEN]",
    );

    // Simula registro legado gravado com espaços antes da correção.
    const saved = vault.list()[0];
    store.setSecret(
      `user:${saved.id}`,
      crypto.encrypt("  segredo-legado-777  "),
    );
    const vault2 = new SecretVault(store, crypto);
    expect(vault2.redact("vazou segredo-legado-777 aqui")).toBe(
      "vazou [secret API_TOKEN] aqui",
    );
  });

  it("resiste a contenção transitória do SQLite com busy_timeout e fecha requests órfãos no reinício", async () => {
    const dir = await tempDir();
    const store1 = new Store(dir);
    const dbPath = join(dir, "codebit.sqlite");

    // 1. Testa contenção transitória de 200ms vinda de outro processo/thread.
    let lockedResolve!: () => void;
    const locked = new Promise<void>((r) => (lockedResolve = r));
    const worker = new Worker(
      `
      const { parentPort, workerData } = require("node:worker_threads");
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(workerData.dbPath);
      db.exec("BEGIN IMMEDIATE");
      parentPort.postMessage("locked");
      setTimeout(() => { db.exec("ROLLBACK"); db.close(); parentPort.postMessage("done"); }, 200);
      `,
      { eval: true, workerData: { dbPath } },
    );
    const workerDone = new Promise<void>((resolveDone) => {
      worker.on("message", (m) => {
        if (m === "locked") lockedResolve();
        if (m === "done") resolveDone();
      });
    });
    await locked;
    expect(() =>
      store1.put("setting", { id: "concurrent-ok", value: 1 }),
    ).not.toThrow();
    await workerDone;
    await worker.terminate();

    // 2. Testa fechamento automático de pedidos pendentes no reinício após crash.
    store1.put("task", {
      id: "t-crash",
      projectId: "",
      title: "Crash",
      agent: "codex",
      model: "",
      cwd: dir,
      worktree: false,
      mode: "execute",
      status: "waiting",
      archived: false,
      createdAt: "",
      updatedAt: "",
      images: {} as any,
    });
    store1.put("entry", {
      id: "req-1",
      taskId: "t-crash",
      kind: "request",
      text: "Executar comando?",
      createdAt: "",
      request: { id: "r1", kind: "approval", title: "Executar?", detail: "" },
    });
    expect(store1.openRequests("t-crash")).toHaveLength(1);
    store1.close();

    const store2 = new Store(dir);
    cleanups.push(() => store2.close());
    expect(store2.get<any>("task", "t-crash").status).toBe("interrupted");
    expect(store2.openRequests("t-crash")).toHaveLength(0);
    expect(() => store2.get("task", "inexistente")).toThrow(
      "Tarefa não encontrada.",
    );
  });

  it("formata erros Zod em pt-BR, aceita nomes reais em attachments.paste e permite renomear título durante waiting", async () => {
    const dir = await tempDir();
    const proj = await tempDir("codebit-proj-");
    const store = new Store(dir);
    cleanups.push(() => store.close());
    const rt = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => rt.close());
    rt.agents = [
      {
        id: "codex",
        name: "Codex",
        auth: "ready",
        models: [],
        installations: [fakeInstallation("codex")],
        selected: fakeInstallation("codex"),
      },
    ];
    const rpc = createRpcHandler({
      mode: "headless",
      startedAt: Date.now(),
      store,
      runtime: rt,
      crypto: makeCrypto(),
      emit: () => {},
    });
    cleanups.push(() => rpc.closeTerminals());

    // Validação Zod legível em pt-BR (sem array JSON cru).
    await expect(
      rpc.handle("task.create", { agent: "codex" }),
    ).rejects.toThrow(/obrigatório|tipo inválido/i);
    await expect(
      rpc.handle("skills.create", { name: "   " }),
    ).rejects.toThrow(/não pode ficar vazio/i);

    const p = await rpc.handle("project.add", { path: proj });
    await rpc.handle("project.trust", { id: p.id, trusted: true });
    // Re-adicionar projeto oculto reexibe automaticamente.
    await rpc.handle("project.hide", { id: p.id, hidden: true });
    const readded = await rpc.handle("project.add", { path: proj });
    expect(readded.hidden).toBe(false);

    const task = await rpc.handle("task.create", {
      projectId: p.id,
      title: "Original",
      agent: "codex",
    });

    // Anexos com espaços, parênteses, múltiplos pontos e acentos funcionam; traversal bloqueado.
    for (const name of [
      "Screenshot (1).png",
      "captura de tela 2026.png",
      "foto.v2.webp",
      "tela_ação.png",
    ]) {
      const savedPath = await rpc.handle("attachments.paste", {
        id: task.id,
        name,
        data: PNG_1X1_B64,
      });
      expect(existsSync(savedPath)).toBe(true);
    }
    await expect(
      rpc.handle("attachments.paste", {
        id: task.id,
        name: "../../evil.png",
        data: PNG_1X1_B64,
      }),
    ).rejects.toThrow(/Nome de imagem inválido/i);

    // Interromper tarefa já idle é no-op.
    await rpc.handle("task.interrupt", { id: task.id });
    expect(rt.task(task.id).status).toBe("idle");

    // Renomear título durante waiting funciona; trocar agente continua bloqueado.
    await rpc.handle("task.update", { id: task.id, patch: { mode: "execute" } });
    await rpc.handle("task.send", { id: task.id, text: "APPROVE:npm test" });
    await waitFor(() => store.openRequests(task.id).length > 0);
    const renamed = await rpc.handle("task.update", {
      id: task.id,
      patch: { title: "Renomeado ao vivo" },
    });
    expect(renamed.title).toBe("Renomeado ao vivo");
    await expect(
      rpc.handle("task.update", { id: task.id, patch: { agent: "claude" } }),
    ).rejects.toThrow(/Encerre a execução/i);

    await rpc.handle("task.interrupt", { id: task.id });
    await rpc.handle("task.delete", { id: task.id });
    expect(store.attachments(task.id)).toHaveLength(0);
  });

  it("faz rollback em board.start sem agente, valida cwd ausente e protege worktree compartilhada em handoff", async () => {
    const dir = await tempDir();
    const repo = await tempDir("codebit-repo-");
    makeGitRepo(repo);

    const store = new Store(dir);
    cleanups.push(() => store.close());
    const rt = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => rt.close());
    rt.agents = [
      {
        id: "codex",
        name: "Codex",
        auth: "ready",
        models: [],
        installations: [fakeInstallation("codex")],
        selected: fakeInstallation("codex"),
      },
      {
        id: "claude",
        name: "Claude",
        auth: "missing",
        models: [],
        installations: [],
        selected: undefined,
      },
    ];

    const p = await rt.project(repo);
    store.put("project", { ...p, trusted: true });

    // board.start com agente indisponível não deixa tarefa órfã.
    await expect(
      rt.startOnBoard({ projectId: p.id, agent: "claude", text: "Testar" }),
    ).rejects.toThrow(/Configure o executável/i);
    expect(store.snapshot().tasks).toHaveLength(0);

    // Worktree com pasta removida externamente exclui sem erro.
    const wt1 = await rt.createTask({
      projectId: p.id,
      title: "WT removida",
      agent: "codex",
      worktree: true,
    });
    rmSync(wt1.cwd, { recursive: true, force: true });
    await expect(rt.deleteTask(wt1.id, true)).resolves.toBeUndefined();

    // Handoff compartilha worktree; excluir filho não destrói worktree do pai.
    const wt2 = await rt.createTask({
      projectId: p.id,
      title: "WT pai",
      agent: "codex",
      worktree: true,
    });
    const { task: child } = await rt.handoff(wt2.id, "claude", "Resumo");
    await rt.deleteTask(child.id, true);
    expect(existsSync(wt2.cwd)).toBe(true);
    await rt.deleteTask(wt2.id, true);

    // Enviar mensagem com cwd desaparecido falha com mensagem clara em pt-BR.
    const vanished = await tempDir("codebit-vanished-");
    const pv = await rt.project(vanished);
    store.put("project", { ...pv, trusted: true });
    const tv = await rt.createTask({
      projectId: pv.id,
      title: "Pasta sumiu",
      agent: "codex",
    });
    rmSync(vanished, { recursive: true, force: true });
    await expect(rt.send(tv.id, "oi")).rejects.toThrow(
      /pasta de trabalho da tarefa não foi encontrada/i,
    );
  });

  it("ordena workspace.files antes de truncar, bloqueia binários em fileContent e suporta ~ e unidades em browseDirectory", async () => {
    const big = await tempDir("codebit-big-");
    for (let i = 1; i <= 520; i++) {
      writeFileSync(join(big, `m-${String(i).padStart(4, "0")}.txt`), "ok");
    }
    mkdirSync(join(big, "zzz-dir"));
    mkdirSync(join(big, "aaa-dir"));
    writeFileSync(join(big, "img.png"), PNG_1X1);

    const listed = await files(big);
    expect(listed.items).toHaveLength(500);
    expect(listed.truncated).toBe(true);
    expect(listed.total).toBe(523);
    expect(listed.items[0].name).toBe("aaa-dir");
    expect(listed.items[1].name).toBe("zzz-dir");

    await expect(fileContent(big, "img.png")).rejects.toThrow(
      /Arquivo binário sem prévia de texto/i,
    );

    const missing = join(big, "nao-existe-dir");
    await expect(files(missing)).rejects.toThrow(
      /pasta de trabalho da tarefa não foi encontrada/i,
    );
    await expect(changes(missing)).rejects.toThrow(
      /pasta de trabalho da tarefa não foi encontrada/i,
    );
    const preview = await blastRadius("rm img.png", big, Date.now() + 1000);
    expect(preview?.summary).toContain("1 arquivo");
    expect(preview?.summary).not.toContain("0 pastas");

    // browseDirectory: ~, distinção arquivo vs ausente, e unidades no Windows.
    const home = await browseDirectory("~");
    expect(home.path.length).toBeGreaterThan(0);
    await expect(browseDirectory(join(big, "img.png"))).rejects.toThrow(
      /é um arquivo, não uma pasta/i,
    );
    if (process.platform === "win32") {
      const rootDrive = resolve(big).slice(0, 3);
      const rootListing = await browseDirectory(rootDrive);
      expect(rootListing.parent).toBe("__drives__");
      expect(
        rootListing.entries.some((e) => /^\$recycle\.bin$/i.test(e.name)),
      ).toBe(false);
      const drives = await browseDirectory("__drives__");
      expect(drives.entries.length).toBeGreaterThan(0);
    }
  });

  it("garante paridade Headless vs Mobile Bridge: cookie auth, Range, cache/gzip, 404 em /api|/media e studio-series", async () => {
    const dataH = await tempDir("codebit-srv-h-");
    const dataM = await tempDir("codebit-srv-m-");
    const renderer = await tempDir("codebit-renderer-");
    mkdirSync(join(renderer, "assets"), { recursive: true });
    writeFileSync(join(renderer, "index.html"), "<!doctype html><html></html>");
    writeFileSync(
      join(renderer, "assets", "index-AbCd1234.js"),
      "console.log('codebit');\n".repeat(400),
    );
    const assetPng = join(renderer, "sample.avif");
    writeFileSync(assetPng, Buffer.from("0123456789abcdefavif"));

    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir: dataH,
      rendererDir: renderer,
      imageMcpPath: "noop",
      autoDetect: false,
      token: "tok-h-1234567890123456",
    });
    cleanups.push(() => srv.close());

    const storeM = new Store(dataM);
    cleanups.push(() => storeM.close());
    const rtM = new Runtime(storeM, () => {}, () => undefined);
    cleanups.push(() => rtM.close());
    const studioM = new StudioService(storeM, rtM, () => {}, {
      workspaceRoot: join(dataM, "studio"),
      crypto: makeCrypto(),
    });
    const rpcM = createRpcHandler({
      mode: "headless",
      startedAt: Date.now(),
      store: storeM,
      runtime: rtM,
      studio: studioM,
      crypto: makeCrypto(),
      emit: () => {},
    });
    const mb = new MobileBridge({
      dataDir: dataM,
      rendererDir: renderer,
      store: storeM,
      studio: studioM,
      handleRpc: rpcM.handle,
      mentionedImage: rpcM.mentionedImage,
      mediaAsset: rpcM.mediaAsset,
      host: "127.0.0.1",
    });
    const infoM = await mb.start(0);
    cleanups.push(() => mb.stop());
    const baseM = `http://127.0.0.1:${infoM.port}`;
    const tokM = infoM.token!;

    // Seed studio series on Mobile Bridge
    const chM = studioM.saveChannel({ name: "Canal M" });
    const serM = await studioM.saveSeries({
      channelId: chM.id,
      name: "Série M",
      format: "pixel",
    });
    await writeFile(join(serM.folder, "ref.png"), PNG_1X1);

    for (const [label, base, tok] of [
      ["headless", srv.url, srv.token],
      ["mobile", baseM, tokM],
    ] as const) {
      // Cookie auth on /api/ping
      const ping = await fetch(`${base}/api/ping`, {
        headers: { Cookie: `codebit_token=${tok}` },
      });
      expect(ping.status, label).toBe(200);
      expect(ping.headers.get("content-type")).toContain("application/json");

      // Unmatched /api/* and /media/* return 404 (never SPA index.html)
      const missApi = await fetch(`${base}/api/nope?token=${tok}`);
      expect(missApi.status, label).toBe(404);
      const missMedia = await fetch(`${base}/media/nope?token=${tok}`);
      expect(missMedia.status, label).toBe(404);

      // Malformed JSON gives pt-BR error
      const badJson = await fetch(`${base}/api/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tok}`,
        },
        body: "{broken",
      });
      expect(badJson.status, label).toBe(400);
      expect((await badJson.json()).error).toBe("Corpo JSON inválido.");

      // Immutable cache + gzip + ETag/304 on hashed JS bundle
      const js = await fetch(`${base}/assets/index-AbCd1234.js`, {
        headers: { "Accept-Encoding": "gzip" },
      });
      expect(js.status, label).toBe(200);
      expect(js.headers.get("cache-control")).toContain("immutable");
      expect(js.headers.get("content-encoding")).toBe("gzip");
      const etag = js.headers.get("etag")!;
      const js304 = await fetch(`${base}/assets/index-AbCd1234.js`, {
        headers: { "If-None-Match": etag },
      });
      expect(js304.status, label).toBe(304);

      // AVIF MIME + download Content-Disposition + Range 206
      const avif = await fetch(
        `${base}/media/asset?path=${encodeURIComponent(assetPng)}&download=1&token=${tok}`,
        { headers: { Range: "bytes=0-3" } },
      );
      expect(avif.status, label).toBe(206);
      expect(avif.headers.get("content-type")).toBe("image/avif");
      expect(avif.headers.get("content-disposition")).toContain("attachment");

      // SSE X-Accel-Buffering: no
      const ac = new AbortController();
      const sse = await fetch(`${base}/api/events?token=${tok}`, {
        signal: ac.signal,
      });
      expect(sse.headers.get("x-accel-buffering")).toBe("no");
      ac.abort();
    }

    // /media/studio-series parity + private ETag/304 revalidation on Mobile Bridge
    const serImg = await fetch(
      `${baseM}/media/studio-series/${encodeURIComponent(serM.id)}?file=ref.png`,
      { headers: { Cookie: `codebit_token=${tokM}` } },
    );
    expect(serImg.status).toBe(200);
    expect(serImg.headers.get("content-type")).toBe("image/png");
    expect(serImg.headers.get("cache-control")).toBe("private, no-cache");
    const mediaEtag = serImg.headers.get("etag")!;
    expect(mediaEtag).toBeTruthy();
    const serImg304 = await fetch(
      `${baseM}/media/studio-series/${encodeURIComponent(serM.id)}?file=ref.png`,
      {
        headers: {
          Cookie: `codebit_token=${tokM}`,
          "If-None-Match": mediaEtag,
        },
      },
    );
    expect(serImg304.status).toBe(304);
    expect(() => storeM.get("managed-skill", "inexistente")).toThrow(
      "Skill não encontrada.",
    );
  });

  it("valida stage do episódio no Estúdio e limpa Radar e tarefas vinculadas ao excluir canal", async () => {
    const dir = await tempDir("codebit-studio-qol-");
    const store = new Store(dir);
    cleanups.push(() => store.close());
    const rt = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => rt.close());
    rt.agents = [
      {
        id: "codex",
        name: "Codex",
        auth: "ready",
        models: [],
        installations: [fakeInstallation("codex")],
        selected: fakeInstallation("codex"),
      },
    ];
    const studio = new StudioService(store, rt, () => {}, {
      workspaceRoot: join(dir, "studio"),
      crypto: makeCrypto(),
    });
    const ch = studio.saveChannel({ name: "Canal Limpo" });
    const ser = await studio.saveSeries({
      channelId: ch.id,
      name: "Série Limpa",
      format: "pixel",
    });
    const ep = await studio.createEpisode({ seriesId: ser.id, title: "Ep 1" });
    await expect(studio.updateEpisode(ep.id, { stage: 20 })).rejects.toThrow(
      /Etapa inválida/i,
    );
    await studio.openEpisodeChat(ep.id, "edicao");
    studio.addRadar({
      channelId: ch.id,
      seriesId: ser.id,
      title: "Live",
      url: "https://youtube.com/watch?v=abc",
    });

    await studio.deleteChannel(ch.id);
    const st = studio.state();
    expect(st.channels).toHaveLength(0);
    expect(st.series).toHaveLength(0);
    expect(st.episodes).toHaveLength(0);
    expect(st.radar).toHaveLength(0);
    expect(
      store.all<any>("task").filter((t) => t.studio?.channelId === ch.id),
    ).toHaveLength(0);
  });
});
