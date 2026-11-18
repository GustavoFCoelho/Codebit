import { animatedGif } from "./fixtures/animated-gif";
import { imageInfo } from "../src/main/image-info";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { codexImageText, ImageService, pngInfo } from "../src/main/images";
import {
  defaultImages,
  type ImageOptions,
  type Installation,
  type Settings,
} from "../src/shared/types";
const roots: string[] = [];
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8uoAAAAASUVORK5CYII=",
  "base64",
);
const openaiImages: ImageOptions = {
  ...defaultImages,
  provider: "openai",
  model: "gpt-image-2.5-flare",
};
const codex: Installation = {
  agent: "codex",
  command: process.execPath,
  path: process.execPath,
  args: [resolve("tests/fixtures/agent.mjs"), "codex"],
  version: "test",
};
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) {
    if (
      !resolve(root).startsWith(join(resolve(tmpdir()), "codebit-image-test-"))
    )
      throw new Error("Diretório inválido");
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
});
async function setup(
  key?: string,
  installation?: Installation,
  secrets: Record<string, string> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "codebit-image-test-"));
  roots.push(root);
  const settings: Settings = {
    cliPaths: {},
    comfyUrl: "http://127.0.0.1:8188",
    defaultModels: {
      codex: "",
      claude: "",
      devin: "",
      antigravity: "",
      deepseek: "",
      venice: "",
      local: "",
    },
    mcp: [],
    workflows: [],
  };
  return new ImageService(
    root,
    () => settings,
    () => key,
    () => {},
    () => installation,
    (name) => secrets[name],
  );
}
describe("provedores de imagem", () => {
  it("não anuncia modelos como disponíveis sem credencial", async () => {
    const service = await setup();
    expect((await service.models("openai")).every((m) => !m.available)).toBe(
      true,
    );
    await expect(service.generate("t", "Teste", openaiImages)).rejects.toThrow(
      "Configure",
    );
  });
  it("intersecta catálogo com a conta e mantém o modelo solicitado na geração", async () => {
    const calls: any[] = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      calls.push({ url, ...init });
      return new Response(
        JSON.stringify(
          String(url).endsWith("/models")
            ? {
                data: [
                  { id: "gpt-image-2.5-flare" },
                  { id: "text-only-model" },
                ],
              }
            : { data: [{ b64_json: png.toString("base64") }] },
        ),
        { status: 200 },
      );
    });
    const service = await setup("test-key");
    const models = await service.models("openai");
    expect(models.filter((m) => m.available).map((m) => m.id)).toEqual([
      "gpt-image-2.5-flare",
    ]);
    const artifact = await service.generate(
      "task",
      "Uma luminária",
      openaiImages,
    );
    expect(JSON.parse(calls[1].body).model).toBe("gpt-image-2.5-flare");
    expect(await readFile(artifact.path)).toEqual(png);
    // Background goes as a parameter; several references, as image[].
    await service.generate("task", "Um ícone", {
      ...openaiImages,
      background: "transparent",
    });
    expect(JSON.parse(calls[2].body).background).toBe("transparent");
    const a = join(roots[0], "a.png");
    const b = join(roots[0], "b.webp");
    await writeFile(a, png);
    await writeFile(b, png);
    await service.generate("task", "Combine", openaiImages, [a, b]);
    const form = calls[3].body as FormData;
    expect(String(calls[3].url)).toMatch(/edits$/);
    expect(form.getAll("image[]").map((f: any) => f.type)).toEqual([
      "image/png",
      "image/webp",
    ]);
    expect(form.get("background")).toBeNull();
  });
  it("não repete geração após falha de cota", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Quota excedida" } }), {
          status: 429,
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const service = await setup("test-key");
    await expect(
      service.generate("task", "Teste", openaiImages),
    ).rejects.toThrow("Quota");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("identifica dependências ausentes no ComfyUI", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({})));
    const service = await setup();
    const models = await service.models("comfyui");
    expect(models).toHaveLength(3);
    expect(
      models.every((m) => !m.available && m.reason?.includes("Nós ausentes")),
    ).toBe(true);
  });
  it("com o ComfyUI desligado, lista os modelos da última consulta sem iniciá-lo", async () => {
    // What the FLUX GGUF preset needs, with the model files of the moment.
    const node = (required: Record<string, unknown> = {}) => ({
      input: { required },
    });
    const info = (unets: string[]) => ({
      UnetLoaderGGUF: node({ unet_name: [unets] }),
      ...Object.fromEntries(
        [
          "DualCLIPLoader",
          "VAELoader",
          "CLIPTextEncode",
          "ConditioningZeroOut",
          "EmptySD3LatentImage",
          "KSampler",
          "VAEDecode",
          "SaveImage",
        ].map((n) => [n, node()]),
      ),
    });
    const comfy = { up: true, broken: false, info: info(["qwen.gguf"]) };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: any) => {
      calls.push(String(url));
      if (!comfy.up) throw new TypeError("fetch failed");
      if (String(url).endsWith("/system_stats"))
        return new Response(JSON.stringify({ system: {} }));
      if (String(url).endsWith("/object_info"))
        return comfy.broken
          ? new Response("{}", { status: 500 })
          : new Response(JSON.stringify(comfy.info));
      throw new Error("Requisição inesperada");
    });
    const root = await mkdtemp(join(tmpdir(), "codebit-image-test-"));
    roots.push(root);
    // A remote address: if the code tried to start ComfyUI, it would fail
    // instead of spawning the one installed on this computer.
    const settings = {
      comfyUrl: "http://comfy.test:8188",
      workflows: [],
    } as unknown as Settings;
    const service = () =>
      new ImageService(
        root,
        () => settings,
        () => undefined,
        () => {},
      );
    const listed = async (s: ImageService) =>
      (await s.models("comfyui")).filter((m) => m.available).map((m) => m.id);
    const first = service();
    expect(await listed(first)).toEqual(["qwen.gguf"]);
    // Off: the saved answer, from memory and, in a new start, from disk.
    comfy.up = false;
    calls.length = 0;
    expect(await listed(first)).toEqual(["qwen.gguf"]);
    expect(await listed(service())).toEqual(["qwen.gguf"]);
    expect(calls.every((u) => u.endsWith("/system_stats"))).toBe(true);
    // An explicit check does not settle for the saved list.
    await expect(first.models("comfyui", { fresh: true })).rejects.toThrow(
      "servidor local",
    );
    // Up but failing to answer, the saved list still serves.
    comfy.up = true;
    comfy.broken = true;
    expect(await listed(first)).toEqual(["qwen.gguf"]);
    // Up again, new model files show up.
    comfy.broken = false;
    comfy.info = info(["qwen.gguf", "flux-dev.gguf"]);
    expect(await listed(first)).toEqual(["qwen.gguf", "flux-dev.gguf"]);
  });
  it("submete um workflow ComfyUI e recupera apenas seu resultado", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      urls.push(String(url));
      if (String(url).endsWith("/system_stats"))
        return new Response(JSON.stringify({ system: {}, devices: [] }));
      if (String(url).endsWith("/prompt"))
        return new Response(JSON.stringify({ prompt_id: "my-job" }));
      if (String(url).includes("/history/"))
        return new Response(
          JSON.stringify({
            "my-job": {
              outputs: {
                "9": {
                  images: [
                    { filename: "result.png", subfolder: "", type: "output" },
                  ],
                },
              },
            },
          }),
        );
      if (String(url).includes("/view?")) return new Response(png);
      throw new Error("Requisição inesperada");
    });
    const service = await setup();
    const a = await service.generate("t", "Teste", {
      ...defaultImages,
      provider: "comfyui",
      model: "sdxl.safetensors",
    });
    expect(a.provider).toBe("comfyui");
    expect(urls).toContain("http://127.0.0.1:8188/history/my-job");
    // The saved model list is refreshed from the server already up, during
    // the generation; nothing is left to start ComfyUI afterwards.
    expect(urls).toContain("http://127.0.0.1:8188/object_info");
    expect(urls.filter((u) => u.endsWith("/system_stats")).length).toBe(1);
    expect(await readFile(a.path)).toEqual(png);
  });
  it("cancelar interrompe o cliente sem repetir a solicitação OpenAI", async () => {
    const fetch = vi.fn(
      (url: any, init: any) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(new Error("Cancelado")),
            { once: true },
          );
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const service = await setup("test-key");
    const promise = service.generate("t", "Teste", openaiImages);
    service.cancel("t");
    await expect(promise).rejects.toThrow("Cancelado");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
describe("imagens pelo Codex CLI", () => {
  it("usa o provedor Codex por padrão, sem chave da API", async () => {
    expect(defaultImages.provider).toBe("codex");
    const service = await setup(undefined, codex);
    const [model] = await service.models("codex");
    expect(model).toMatchObject({ id: "gpt-image", available: true });
    const artifact = await service.generate("t", "Um farol", defaultImages);
    expect(artifact.provider).toBe("codex");
    expect(await readFile(artifact.path)).toEqual(png);
  });
  it("envia a imagem de referência ao editar", async () => {
    const service = await setup(undefined, codex);
    const reference = join(roots[0], "reference.png");
    const edited = Buffer.concat([png, Buffer.from("referencia")]);
    await writeFile(reference, edited);
    const artifact = await service.generate("t", "Deixe azul", defaultImages, [
      reference,
    ]);
    expect(await readFile(artifact.path)).toEqual(edited);
    expect(artifact.references).toEqual([reference]);
  });
  it("pede o prompt literal e devolve o que o gerador usou", async () => {
    const service = await setup(undefined, codex);
    const text = codexImageText(
      'Um elmo com "CODEBIT" gravado',
      { size: "1536x1024", background: "transparent" },
      2,
    );
    expect(text).toBe(
      [
        "<<<PROMPT",
        'Um elmo com "CODEBIT" gravado',
        "PROMPT>>>",
        "",
        "Formato: paisagem, 1536x1024 px.",
        "Fundo: transparente (PNG com canal alfa).",
        "2 imagens anexadas.",
      ].join("\n"),
    );
    // A model that follows the instructions keeps the prompt.
    const kept = await service.generate("t", "Um farol azul", {
      ...defaultImages,
      size: "1024x1536",
    });
    expect(kept.revisedPrompt).toBe(
      "Um farol azul\nFormato: retrato, 1024x1536 px.",
    );
    // One that rewrites it is reported as it is.
    const rewritten = await service.generate("t", "REWRITE", defaultImages);
    expect(rewritten.revisedPrompt).toBe("versão reescrita pelo modelo");
  });
  it("envia várias referências em ordem", async () => {
    const service = await setup(undefined, codex);
    const a = join(roots[0], "personagem.png");
    const b = join(roots[0], "armadura.png");
    await writeFile(a, Buffer.concat([png, Buffer.from("A")]));
    await writeFile(b, Buffer.from("B"));
    const artifact = await service.generate(
      "t",
      "Vista a armadura no personagem",
      defaultImages,
      [a, b],
    );
    expect(await readFile(artifact.path)).toEqual(
      Buffer.concat([png, Buffer.from("A"), Buffer.from("B")]),
    );
    expect(artifact.revisedPrompt).toContain("2 imagens anexadas.");
  });
  it("lê dimensões e transparência do PNG", () => {
    // The test image is grayscale with alpha (color type 4).
    expect(pngInfo(png)).toEqual({ width: 1, height: 1, alpha: true });
    const gray = Buffer.from(png);
    gray[25] = 0;
    expect(pngInfo(gray).alpha).toBe(false);
  });
  it("informa quando o CLI não está instalado", async () => {
    const service = await setup();
    const [model] = await service.models("codex");
    expect(model.available).toBe(false);
    await expect(service.generate("t", "Teste", defaultImages)).rejects.toThrow(
      "Codex CLI não encontrado",
    );
  });
  it("relata limite de uso e turnos sem imagem", async () => {
    const service = await setup(undefined, codex);
    await expect(service.generate("t", "LIMIT", defaultImages)).rejects.toThrow(
      "Limite de geração de imagens do Codex",
    );
    await expect(
      service.generate("t", "NOIMAGE", defaultImages),
    ).rejects.toThrow("sem gerar uma imagem");
  });
  it("gera com esforço baixo, sem herdar o padrão do config.toml", async () => {
    const service = await setup(undefined, codex);
    const artifact = await service.generate("t", "EFFORT", defaultImages);
    expect(artifact.provider).toBe("codex");
  });
  it("aguarda o motivo após imagem vazia e salva diagnóstico filtrado", async () => {
    const service = await setup(undefined, codex);
    const error = await service
      .generate("t", "EMPTY_DETAIL", defaultImages)
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "Serviço temporariamente indisponível",
    );
    expect((error as Error).message).toContain("Diagnóstico:");
    expect((error as Error).message).not.toContain("sk-test-private-token");
    const folder = join(roots[0], "logs", "image-generations");
    const files = await readdir(folder);
    expect(files).toHaveLength(1);
    const raw = await readFile(join(folder, files[0]), "utf8");
    const diagnostic = JSON.parse(raw);
    expect(diagnostic.emptyImage).toBe(true);
    expect(
      diagnostic.events.some((e: any) => e.method === "turn/completed"),
    ).toBe(true);
    expect(raw).not.toContain("PRIVATE_PROMPT_NOT_FOR_LOGS");
    expect(raw).not.toContain("sk-test-private-token");
    expect(raw).not.toContain(png.toString("base64"));
    // The completed failure must release the per-task generation lock.
    expect(
      (await service.generate("t", "Um farol", defaultImages)).provider,
    ).toBe("codex");
  });
  it("cancelar encerra a espera pelo Codex", async () => {
    const service = await setup(undefined, codex);
    const promise = service.generate("t", "HOLD", defaultImages);
    await new Promise((r) => setTimeout(r, 300));
    service.cancel("t");
    await expect(promise).rejects.toThrow("cancelada");
  });
});

describe("GIF animado", () => {
  const options: ImageOptions = {
    ...openaiImages,
    model: "gpt-image-2.6-flare",
    outputFormat: "gif",
    size: "auto",
    frameCount: 2,
    frameDurationMs: 100,
  };
  it("preserva bytes, extensão e parâmetros em geração e edição", async () => {
    const calls: any[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push({ url, ...init });
      return new Response(
        JSON.stringify({
          data: [{ b64_json: animatedGif.toString("base64") }],
        }),
      );
    });
    const service = await setup("test-key");
    const result = await service.generate(
      "gif",
      "Luz piscando em loop",
      options,
    );
    expect(result.path).toMatch(/\.gif$/);
    expect(await readFile(result.path)).toEqual(animatedGif);
    expect(imageInfo(animatedGif)).toMatchObject({
      format: "gif",
      width: 1,
      height: 1,
      frames: 2,
      durationMs: 200,
    });
    expect(JSON.parse(calls[0].body)).toMatchObject({
      output_format: "gif",
      frame_count: 2,
      frame_duration_ms: 100,
      size: "auto",
      n: 1,
    });
    const ref = join(roots.at(-1)!, "ref.png");
    await writeFile(ref, png);
    await service.generate("gif", "Anime a luz", options, [ref]);
    expect(calls[1].url).toMatch(/edits$/);
    expect(calls[1].body.get("output_format")).toBe("gif");
    expect(calls[1].body.get("frame_count")).toBe("2");
    expect(calls[1].body.get("frame_duration_ms")).toBe("100");
    expect(calls[1].body.getAll("image[]")).toHaveLength(1);
  });
  it("rejeita opções incompatíveis antes de chamar a API", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const service = await setup("test-key");
    for (const patch of [
      { model: "gpt-image-2.5-flare" },
      { provider: "comfyui" },
      { background: "transparent" },
      { frameCount: 17 },
      { frameDurationMs: 25 },
      { outputFormat: "png" },
    ])
      await expect(
        service.generate("gif", "Teste", {
          ...options,
          ...patch,
        } as ImageOptions),
      ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(() => imageInfo(animatedGif.subarray(0, -2))).toThrow();
  });
  it("não apresenta PNG como GIF e informa o pedido ao Codex", async () => {
    const service = await setup("test-key", codex);
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
        ),
    );
    await expect(service.generate("gif", "Teste", options)).rejects.toThrow(
      "formato solicitado",
    );
    expect(codexImageText("Luz em loop", options, 0)).toContain(
      "GIF animado, 2 quadros, 100 ms",
    );
    await expect(
      service.generate("gif", "Teste", {
        ...options,
        provider: "codex",
        model: "gpt-image",
      }),
    ).rejects.toThrow("formato solicitado");
  });
});

describe("imagens pelo Google (Gemini Image e Imagen 4)", () => {
  const googleOptions: ImageOptions = {
    ...defaultImages,
    provider: "google",
    model: "gemini-3-pro-image-preview",
  };

  it("exige GEMINI_API_KEY antes de habilitar modelos ou gerar", async () => {
    const service = await setup();
    const models = await service.models("google");
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => !m.available)).toBe(true);
    expect(models[0].reason).toContain("GEMINI_API_KEY");
    await expect(
      service.generate("t", "Farol em aquarela", googleOptions),
    ).rejects.toThrow("GEMINI_API_KEY");
  });

  it("lista modelos via x-goog-api-key e gera com Gemini Image e Imagen 4", async () => {
    const calls: Array<{ url: string; headers: any; body?: any }> = [];
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      calls.push({
        url: String(url),
        headers: init?.headers,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const u = String(url);
      if (u.includes("/models?pageSize=100")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-3-pro-image-preview",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/imagen-4.0-generate-001",
                supportedGenerationMethods: ["predict"],
              },
              {
                name: "models/gemini-4.0-ultra-image-preview",
                displayName: "Gemini 4 Ultra Image",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-2.5-pro",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith(":generateContent")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "Imagem gerada" },
                    {
                      inlineData: {
                        mimeType: "image/png",
                        data: png.toString("base64"),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          predictions: [{ bytesBase64Encoded: png.toString("base64") }],
        }),
        { status: 200 },
      );
    });

    const service = await setup(undefined, undefined, {
      GEMINI_API_KEY: "AIzaSyTestGoogleImageKey",
    });
    const models = await service.models("google", { fresh: true });
    expect(calls[0].url).toMatch(/\/models\?pageSize=100$/);
    expect(calls[0].url).not.toContain("AIza");
    expect(calls[0].headers["x-goog-api-key"]).toBe("AIzaSyTestGoogleImageKey");
    expect(
      models.filter((m) => m.available).map((m) => m.id),
    ).toEqual([
      "gemini-4.0-ultra-image-preview",
      "gemini-3-pro-image-preview",
      "imagen-4.0-generate-001",
    ]);

    const refA = join(roots.at(-1)!, "ref-a.png");
    const refB = join(roots.at(-1)!, "ref-b.webp");
    await writeFile(refA, png);
    await writeFile(refB, png);

    const geminiOut = await service.generate(
      "t",
      "Combine os dois ícones em estilo isométrico",
      {
        ...googleOptions,
        size: "1536x1024",
        quality: "high",
      },
      [refA, refB],
    );
    expect(geminiOut.provider).toBe("google");
    expect(geminiOut.model).toBe("gemini-3-pro-image-preview");
    expect(geminiOut.references).toEqual([refA, refB]);
    expect(await readFile(geminiOut.path)).toEqual(png);
    expect(calls[1].url).toContain(
      "/models/gemini-3-pro-image-preview:generateContent",
    );
    expect(calls[1].body).toMatchObject({
      contents: [
        {
          parts: [
            { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
            { inlineData: { mimeType: "image/webp", data: png.toString("base64") } },
            { text: "Combine os dois ícones em estilo isométrico" },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio: "3:2", imageSize: "4K" },
      },
    });

    const imagenOut = await service.generate(
      "t",
      "Pôster minimalista de montanha",
      {
        ...googleOptions,
        model: "imagen-4.0-generate-001",
        size: "1024x1536",
      },
    );
    expect(imagenOut.model).toBe("imagen-4.0-generate-001");
    expect(calls[2].url).toContain("/models/imagen-4.0-generate-001:predict");
    expect(calls[2].body).toEqual({
      instances: [{ prompt: "Pôster minimalista de montanha" }],
      parameters: {
        sampleCount: 1,
        aspectRatio: "3:4",
        outputOptions: { mimeType: "image/png" },
      },
    });

    await expect(
      service.generate(
        "t",
        "Editar com Imagen",
        { ...googleOptions, model: "imagen-4.0-generate-001" },
        [refA],
      ),
    ).rejects.toThrow("Gemini Image");
  });

  it("rejeita fundo transparente e GIF no provedor Google antes de chamar a rede", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const service = await setup(undefined, undefined, {
      GEMINI_API_KEY: "AIzaSyTestGoogleImageKey",
    });
    await expect(
      service.generate("t", "Ícone", {
        ...googleOptions,
        background: "transparent",
      }),
    ).rejects.toThrow("transparente");
    await expect(
      service.generate("t", "Animação", {
        ...googleOptions,
        outputFormat: "gif",
        frameCount: 4,
        frameDurationMs: 120,
      }),
    ).rejects.toThrow("Google não gera GIF");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
