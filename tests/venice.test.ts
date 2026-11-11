import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ImageService } from "../src/main/images";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { SecretVault } from "../src/main/secrets";
import { apiAuthArgs } from "../src/main/agents/api-auth";
import {
  parseVeniceTextModels,
  veniceEditModel,
  veniceImageFields,
  type VeniceModel,
} from "../src/main/venice";
import {
  defaultImages,
  secretBlockedFor,
  type ImageOptions,
  type Settings,
} from "../src/shared/types";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function temp() {
  const path = await mkdtemp(join(resolve(tmpdir()), "codebit-venice-"));
  cleanups.push(() =>
    rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  return path;
}
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8uoAAAAASUVORK5CYII=",
  "base64",
);
const spec = (
  name: string,
  constraints: VeniceModel["model_spec"]["constraints"] = {},
  extra: Partial<VeniceModel["model_spec"]> = {},
) => ({ name, constraints, ...extra });
// A small Venice: catalogs, the key check and the image endpoints, which
// return the image itself, as the real one does.
async function fakeVenice() {
  const state = {
    key: "venice-key",
    calls: [] as { path: string; body: any }[],
    violation: false,
    broke: 0,
  };
  const models: Record<string, VeniceModel[]> = {
    image: [
      {
        id: "qwen-image-2-1-turbo",
        type: "image",
        model_spec: spec(
          "Qwen Image 2.1 Turbo",
          {
            aspectRatios: ["1:1", "3:2", "16:9", "2:3", "9:16"],
            resolutions: ["1K", "2K"],
            promptCharacterLimit: 100,
          },
          { uncensored: true },
        ),
      },
      {
        id: "lustify-v8",
        type: "image",
        model_spec: spec("Lustify v8", { widthHeightDivisor: 8 }),
      },
      {
        id: "gone",
        type: "image",
        model_spec: spec("Fora do ar", {}, { offline: true }),
      },
    ],
    inpaint: [
      {
        id: "qwen-image-2-1-turbo-edit",
        type: "inpaint",
        model_spec: spec("Qwen Image 2.1 Turbo", {
          aspectRatios: ["auto", "1:1", "3:2"],
          resolutions: ["1K", "2K"],
          qualities: ["low", "high"],
          maxInputImages: 2,
        }),
      },
      {
        id: "firered-image-edit",
        type: "inpaint",
        model_spec: spec("FireRed", { aspectRatios: ["auto", "1:1"] }),
      },
    ],
    text: [
      {
        id: "openai-gpt-6-luna",
        type: "text",
        model_spec: spec("GPT-6 Luna", undefined, {
          availableContextTokens: 1050000,
          capabilities: {
            supportsFunctionCalling: true,
            supportsReasoningEffort: true,
          },
        }),
      },
      {
        id: "deepseek-v4-pro-0813",
        type: "text",
        model_spec: spec("DeepSeek V4 Pro", undefined, {
          traits: ["default_code"],
          capabilities: { supportsFunctionCalling: true },
        }),
      },
    ],
  };
  const server: Server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const url = new URL(req.url!, "http://x");
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === "/api/v1/models")
      return json(200, {
        data: models[url.searchParams.get("type") ?? "text"],
      });
    if (req.headers.authorization !== `Bearer ${state.key}`)
      return json(401, { error: "Authentication failed" });
    if (url.pathname === "/api/v1/api_keys/rate_limits")
      return json(200, { data: { balances: { USD: 12.5, DIEM: 3 } } });
    state.calls.push({ path: url.pathname, body: JSON.parse(text) });
    if (state.broke) {
      state.broke--;
      return json(402, { error: "INSUFFICIENT_BALANCE" });
    }
    res.writeHead(200, {
      "Content-Type": "image/png",
      ...(state.violation ? { "x-venice-is-content-violation": "true" } : {}),
    });
    res.end(png);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  vi.stubEnv(
    "CODEBIT_VENICE_API",
    `http://127.0.0.1:${(server.address() as any).port}/api/v1`,
  );
  return { state, models };
}
const venice = (model: string, extra: Partial<ImageOptions> = {}) => ({
  ...defaultImages,
  provider: "venice" as const,
  model,
  ...extra,
});
describe("Venice", () => {
  it("ajusta tamanho, qualidade e fundo ao que cada modelo aceita", () => {
    const ratio: VeniceModel = {
      id: "r",
      type: "image",
      model_spec: spec("R", {
        aspectRatios: ["1:1", "3:2", "16:9", "2:3"],
        resolutions: ["1K", "2K", "4K"],
        qualities: ["low", "medium"],
      }),
    };
    expect(
      veniceImageFields(ratio, venice("r", { size: "1536x1024" }), false),
    ).toEqual({ aspect_ratio: "3:2", resolution: "1K" });
    expect(
      veniceImageFields(
        ratio,
        venice("r", { size: "2048x1152", quality: "medium" }),
        false,
      ),
    ).toEqual({ aspect_ratio: "16:9", resolution: "2K", quality: "medium" });
    // A quality the model lacks is left to its default.
    expect(
      veniceImageFields(ratio, venice("r", { quality: "high" }), false),
    ).not.toHaveProperty("quality");
    const pixels: VeniceModel = {
      id: "p",
      type: "image",
      model_spec: spec("P", { widthHeightDivisor: 16 }),
    };
    expect(
      veniceImageFields(pixels, venice("p", { size: "1536x1024" }), false),
    ).toEqual({ width: 1280, height: 848 });
    expect(() =>
      veniceImageFields(
        pixels,
        venice("p", { background: "transparent" }),
        false,
      ),
    ).toThrow("fundo transparente");
    // An edit keeps the proportions of its image when the model can.
    const edit: VeniceModel = {
      id: "e",
      type: "inpaint",
      model_spec: spec("E", { aspectRatios: ["auto", "1:1"] }),
    };
    expect(veniceImageFields(edit, venice("e"), true)).toEqual({
      aspect_ratio: "auto",
    });
  });
  it("lista modelos de texto com ferramentas, a escolha para código primeiro", () => {
    const models = parseVeniceTextModels({
      data: [
        {
          id: "chat-only",
          model_spec: { name: "Sem ferramentas", capabilities: {} },
        },
        {
          id: "e2ee-glm",
          model_spec: {
            name: "Cifrado",
            capabilities: { supportsFunctionCalling: true, supportsE2EE: true },
          },
        },
        {
          id: "openai-gpt-6-luna",
          model_spec: {
            name: "GPT-6 Luna",
            availableContextTokens: 1050000,
            capabilities: {
              supportsFunctionCalling: true,
              supportsReasoningEffort: true,
            },
          },
        },
        {
          id: "deepseek-v4-pro-0813",
          model_spec: {
            name: "DeepSeek V4 Pro",
            uncensored: true,
            traits: ["default_code"],
            capabilities: { supportsFunctionCalling: true },
          },
        },
      ],
    });
    expect(models.map((m) => m.id)).toEqual([
      "deepseek-v4-pro-0813",
      "openai-gpt-6-luna",
    ]);
    expect(models[0]).toMatchObject({
      name: "DeepSeek V4 Pro · sem censura",
      efforts: [],
    });
    expect(models[1]).toMatchObject({
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      contextWindow: 1050000,
    });
    expect(() => parseVeniceTextModels({ data: [] })).toThrow(
      "modelos de texto",
    );
  });
  it("gera e edita imagens pela API da Venice, com o modelo de edição certo", async () => {
    const fake = await fakeVenice();
    const root = await temp();
    let safe: boolean | undefined;
    let key: string | undefined;
    const service = new ImageService(
      root,
      () => ({ veniceSafeMode: safe }) as Settings,
      () => undefined,
      () => {},
      () => undefined,
      (name) => (name === "VENICE_API_KEY" ? key : undefined),
    );
    // Without a key the models show, waiting for it.
    const listed = await service.models("venice");
    expect(listed.map((m) => [m.id, m.kind, m.available])).toEqual([
      ["qwen-image-2-1-turbo", "generate", false],
      ["lustify-v8", "generate", false],
      ["qwen-image-2-1-turbo-edit", "edit", false],
      ["firered-image-edit", "edit", false],
    ]);
    expect(listed[0].name).toBe("Qwen Image 2.1 Turbo · sem censura");
    await expect(
      service.generate("t", "Um farol", venice("qwen-image-2-1-turbo")),
    ).rejects.toThrow("VENICE_API_KEY");
    key = "venice-key";
    const made = await service.generate(
      "t",
      "Um farol",
      venice("qwen-image-2-1-turbo", { size: "1024x1536" }),
    );
    expect(made.model).toBe("qwen-image-2-1-turbo");
    expect(fake.state.calls.at(-1)).toEqual({
      path: "/api/v1/image/generate",
      body: {
        model: "qwen-image-2-1-turbo",
        prompt: "Um farol",
        safe_mode: true,
        aspect_ratio: "2:3",
        resolution: "1K",
        format: "png",
        return_binary: true,
        hide_watermark: true,
      },
    });
    // The prompt limit of the model is checked before paying for a call.
    await expect(
      service.generate("t", "x".repeat(101), venice("qwen-image-2-1-turbo")),
    ).rejects.toThrow("aceita até 100");
    // One image: /image/edit with the edit twin, without quality.
    safe = false;
    const ref = join(root, "ref.png");
    await writeFile(ref, png);
    const edited = await service.generate(
      "t",
      "Deixe azul",
      venice("qwen-image-2-1-turbo", { quality: "high" }),
      [ref],
    );
    expect(edited.model).toBe("qwen-image-2-1-turbo-edit");
    const single = fake.state.calls.at(-1)!;
    expect(single.path).toBe("/api/v1/image/edit");
    expect(single.body).toMatchObject({
      model: "qwen-image-2-1-turbo-edit",
      safe_mode: false,
      aspect_ratio: "auto",
      output_format: "png",
    });
    expect(single.body.image).toMatch(/^data:image\/png;base64,/);
    expect(single.body).not.toHaveProperty("quality");
    // Several: /image/multi-edit, within the model's limit.
    await service.generate(
      "t",
      "Junte as duas",
      venice("qwen-image-2-1-turbo-edit", { quality: "high" }),
      [ref, ref],
    );
    expect(fake.state.calls.at(-1)).toMatchObject({
      path: "/api/v1/image/multi-edit",
      body: { modelId: "qwen-image-2-1-turbo-edit", quality: "high" },
    });
    expect(fake.state.calls.at(-1)!.body.images).toHaveLength(2);
    await expect(
      service.generate("t", "Três", venice("qwen-image-2-1-turbo"), [
        ref,
        ref,
        ref,
      ]),
    ).rejects.toThrow("até 2 imagem");
    // A model without an edit twin edits with Venice's default one.
    const fallback = await service.generate(
      "t",
      "Edite",
      venice("lustify-v8"),
      [ref],
    );
    expect(fallback.model).toBe("firered-image-edit");
    // Blacked-out output and an empty balance become clear errors.
    fake.state.violation = true;
    await expect(
      service.generate("t", "Um farol", venice("lustify-v8")),
    ).rejects.toThrow("política de conteúdo");
    fake.state.violation = false;
    fake.state.broke = 1;
    await expect(
      service.generate("t", "Um farol", venice("lustify-v8")),
    ).rejects.toThrow("Saldo insuficiente");
    await expect(
      service.generate(
        "t",
        "Anime",
        venice("lustify-v8", { outputFormat: "gif" }),
      ),
    ).rejects.toThrow("GIF");
  });
  it("o agente Venice é o Codex CLI com a Venice como provedor", async () => {
    const fake = await fakeVenice();
    const root = await temp();
    const store = new Store(join(root, "data"));
    cleanups.push(() => store.close());
    const rt = new Runtime(
      store,
      () => {},
      () => undefined,
    );
    cleanups.push(() => rt.close());
    rt.secrets = new SecretVault(store, {
      encrypt: (value) => value,
      decrypt: (value) => value,
    });
    const installation = {
      agent: "venice" as const,
      path: process.execPath,
      command: process.execPath,
      args: [resolve("tests/fixtures/agent.mjs"), "codex"],
      version: "test",
    };
    rt.agents = [
      {
        id: "venice",
        name: "Venice · Codex CLI",
        auth: "unknown",
        models: [],
        installations: [installation],
        selected: installation,
      },
    ];
    // Without a key, it says where to put one.
    await rt.auth("venice");
    expect(rt.agents[0]).toMatchObject({
      auth: "error",
      catalogStatus: "error",
    });
    expect(rt.agents[0].catalogError).toContain("VENICE_API_KEY");
    rt.secrets.save({ name: "VENICE_API_KEY", value: "venice-key" });
    rt.agentKeyChanged("venice");
    await rt.auth("venice");
    expect(rt.agents[0]).toMatchObject({
      auth: "ready",
      catalogStatus: "ready",
    });
    expect(rt.agents[0].models.map((m) => m.id)).toEqual([
      "deepseek-v4-pro-0813",
      "openai-gpt-6-luna",
    ]);
    // The Codex CLI gets the provider and the key, never the key in its args.
    const args = apiAuthArgs({
      ...installation,
      env: rt.secrets.env("venice"),
    });
    expect(args.join(" ")).toContain('model_provider="codebit_venice"');
    expect(args.join(" ")).toContain(
      `model_providers.codebit_venice.base_url="${process.env.CODEBIT_VENICE_API}"`,
    );
    expect(args.join(" ")).not.toContain("venice-key");
    expect(secretBlockedFor("CODEX_API_KEY", "venice")).toBe(true);
    expect(secretBlockedFor("VENICE_API_KEY", "venice")).toBe(false);
    const task = await rt.createTask({ title: "Venice", agent: "venice" });
    await rt.send(task.id, "PROVIDER");
    const deadline = Date.now() + 10000;
    while (rt.task(task.id).status !== "idle" && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 20));
    const reply = JSON.parse(
      store.entries(task.id).find((e) => e.kind === "assistant")!.text,
    );
    expect(reply).toMatchObject({
      modelProvider: "codebit_venice",
      // No model chosen: Venice's pick for code, not OpenAI's default.
      model: "deepseek-v4-pro-0813",
      keyInEnv: true,
    });
    expect(reply.overrides).toContain(
      'model_providers.codebit_venice.wire_api="responses"',
    );
    expect(fake.state.calls).toEqual([]);
  });
});
