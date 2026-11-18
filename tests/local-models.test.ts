import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { LocalModels, validateGguf } from "../src/main/local-models";
import { LocalSession } from "../src/main/agents/local";
import { apiAuthArgs } from "../src/main/agents/api-auth";
import {
  defaultImages,
  secretBlockedFor,
  type Task,
  type AgentEvent,
} from "../src/shared/types";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return {
    ...original,
    spawn: vi.fn((command, args, options) => {
      if (String(command).endsWith("llama-server.mjs"))
        return original.spawn(process.execPath, [command, ...args], options);
      return original.spawn(command, args, options);
    }),
  };
});
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "codebit-local-test-"));
  cleanups.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  const manager = new LocalModels(root);
  cleanups.push(() => manager.close());
  const path = join(root, "test.gguf");
  const bytes = Buffer.from([71, 71, 85, 70, 3, 0, 0, 0, 0, 0, 0, 0]);
  await writeFile(path, bytes);
  return { root, manager, path, bytes };
}
function fixture(manager: LocalModels) {
  manager.configure({
    enginePath: resolve("tests/fixtures/llama-server.mjs"),
    context: 8192,
    gpuLayers: 0,
  });
}

describe("modelos locais gerenciados", () => {
  it("expõe as operações locais na ponte restrita do renderer", async () => {
    const preload = await readFile(resolve("src/preload/index.ts"), "utf8");
    const main = await readFile(resolve("src/main/index.ts"), "utf8");
    for (const name of ["state", "configure", "enginePath", "install", "import", "download", "remove", "stop", "cancel"]) {
      expect(preload).toContain(`"local.${name}"`);
      expect(main).toContain(`case "local.${name}"`);
    }
  });
  it("cancela download em andamento, limpa o parcial e libera a operação", async () => {
    const { manager, root } = await setup();
    vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
      const stream = new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array([71, 71, 85, 70]));
        options.signal.addEventListener("abort", () => controller.error(new Error("cancelled")), { once: true });
      } });
      const response = new Response(stream);
      Object.defineProperty(response, "url", { value: "https://models.example/test.gguf" });
      return response;
    }));
    const pending = manager.downloadModel("https://models.example/test.gguf", "a".repeat(64));
    const result = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(manager.state().downloaded).toBe(4));
    await expect(manager.downloadModel("https://models.example/test.gguf", "a".repeat(64))).rejects.toThrow("Aguarde");
    manager.cancelDownload();
    await result;
    expect(manager.state().busy).toBeUndefined();
    expect(await readdir(join(root, "local-models", "models"))).toEqual([]);
  });
  it("valida GGUF, persiste o catálogo e remove apenas o registro", async () => {
    const { manager, path, root } = await setup();
    const model = await manager.importModel(path);
    expect(await manager.importModel(path)).toEqual(model);
    expect(new LocalModels(root).catalog()).toHaveLength(1);
    manager.remove(model.id);
    expect(manager.catalog()).toHaveLength(0);
    expect(existsSync(path)).toBe(true);
    await writeFile(path, "not gguf");
    await expect(validateGguf(path)).rejects.toThrow("GGUF inválido");
    expect(spawn).not.toHaveBeenCalled();
  });
  it("verifica hash antes de registrar e limpa downloads rejeitados", async () => {
    const { manager, bytes, root } = await setup();
    const mockFetch = vi.fn(async () => {
      const response = new Response(bytes, {
        headers: { "content-length": String(bytes.length) },
      });
      Object.defineProperty(response, "url", {
        value: "https://models.example/test.gguf",
      });
      return response;
    });
    vi.stubGlobal("fetch", mockFetch);
    await expect(
      manager.downloadModel("http://models.example/test.gguf", "a".repeat(64)),
    ).rejects.toThrow("HTTPS");
    expect(mockFetch).not.toHaveBeenCalled();
    await expect(
      manager.downloadModel("https://models.example/test.gguf", "a".repeat(64)),
    ).rejects.toThrow("SHA-256 divergente");
    expect(await readdir(join(root, "local-models", "models"))).toEqual([]);
    const model = await manager.downloadModel(
      "https://models.example/test.gguf",
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(model.name).toBe("test");
    expect(manager.catalog()[0].id).toBe(model.id);
    expect(manager.state().busy).toBeUndefined();
  });
  it("compartilha somente o mesmo modelo e encerra o servidor na última liberação", async () => {
    const { manager, path } = await setup();
    fixture(manager);
    const model = await manager.importModel(path);
    vi.stubEnv("LLAMA_ARG_HOST", "0.0.0.0");
    vi.stubEnv("SAMPLE_API_KEY", "never-pass-to-server");
    const [a, b] = await Promise.all([
      manager.acquire(model.id),
      manager.acquire(model.id),
    ]);
    expect(a.url).toBe(b.url);
    const calls = vi
      .mocked(spawn)
      .mock.calls.filter((call) =>
        String(call[0]).endsWith("llama-server.mjs"),
      );
    expect(calls).toHaveLength(1);
    const env = (calls[0][2] as any).env;
    expect(env.SAMPLE_API_KEY).toBeUndefined();
    expect(env.LLAMA_ARG_HOST).toBeUndefined();
    await expect(manager.acquire("other")).rejects.toThrow("Outro modelo");
    expect(() => manager.stop()).toThrow("Encerre");
    a.release();
    expect(manager.state().running).toBe(model.id);
    b.release();
    expect(manager.state().running).toBeUndefined();
    b.release();
  });
  it("cancela carregamento e não inicia um motor ao ler o catálogo", async () => {
    const { manager, path } = await setup();
    fixture(manager);
    const model = await manager.importModel(path);
    manager.catalog();
    expect(spawn).not.toHaveBeenCalled();
    const controller = new AbortController();
    const pending = manager.acquire(model.id, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(manager.state().running).toBeUndefined());
  });
  it("mantém streaming, modo Planejar e aprovação de ferramentas no protocolo existente", async () => {
    const { manager, path, root } = await setup();
    fixture(manager);
    const model = await manager.importModel(path);
    const events: AgentEvent[] = [];
    const task: Task = {
      id: "local-test",
      projectId: "p",
      title: "Local",
      cwd: root,
      agent: "local",
      model: model.id,
      mode: "plan",
      worktree: false,
      status: "idle",
      archived: false,
      createdAt: "",
      updatedAt: "",
      images: defaultImages,
    };
    const inspect = vi.fn(async () => undefined);
    const session = new LocalSession(
      manager,
      {
        agent: "local",
        command: process.execPath,
        args: [resolve("tests/fixtures/agent.mjs"), "codex"],
        path: process.execPath,
        version: "fixture",
      },
      task,
      {},
      (e) => events.push(e),
      "",
      inspect,
    );
    cleanups.push(() => session.close());
    await session.send("MODE", []);
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === "done")).toBe(true),
    );
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => e.text)
        .join(""),
    ).toContain("read-only");
    events.length = 0;
    await session.send("APPROVE:Remove-Item example.txt", []);
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === "request")).toBe(true),
    );
    expect(inspect).toHaveBeenCalled();
    const approval = events.find((e) => e.type === "request");
    if (approval?.type === "request")
      session.respond(approval.request.id, { decision: "decline" });
    session.close();
    expect(manager.state().running).toBeUndefined();
  });
  it("fixa a inferência no loopback, sem chave OpenAI nem fallback pago", () => {
    const base = {
      agent: "local" as const,
      command: "fixture",
      args: [],
      path: "fixture",
      version: "test",
    };
    const args = apiAuthArgs({
      ...base,
      env: {
        CODEBIT_LOCAL_URL: "http://127.0.0.1:12345/v1",
        CODEX_API_KEY: "ignored",
      },
    }).join(" ");
    expect(args).toContain('model_provider="codebit_local"');
    expect(args).not.toContain("ignored");
    expect(args).not.toContain("api.openai.com");
    expect(() =>
      apiAuthArgs({
        ...base,
        env: { CODEBIT_LOCAL_URL: "https://example.com/v1" },
      }),
    ).toThrow("Endpoint local inválido");
    expect(secretBlockedFor("CODEBIT_LOCAL_TOKEN", "local")).toBe(true);
    expect(secretBlockedFor("CODEX_API_KEY", "local")).toBe(true);
  });
});
