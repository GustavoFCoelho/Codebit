import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Channel } from "./agents/protocol";
import { CodexImageReply, imageDiagnosticText } from "./codex-image-reply";
import type {
  Artifact,
  ImageModel,
  ImageOptions,
  ImageProviderId,
  Installation,
  Settings,
  Workflow,
} from "../shared/types";
import { appVersion } from "../shared/types";
import { imageInfo } from "./image-info";
import {
  veniceEditModel,
  veniceFetch,
  veniceGenerateModel,
  veniceImageCatalog,
  veniceImageFields,
  veniceKeyMissing,
  veniceKeyName,
  type VeniceModel,
} from "./venice";
import {
  googleGenerateImage,
  googleImageModels,
  googleKeyName,
} from "./google-images";
// The Codex App Server picks the image model; clients cannot select it.
export const codexImageModel = "gpt-image";
export function validateImageOutput(options: ImageOptions) {
  if (options.outputFormat && !["png", "gif"].includes(options.outputFormat))
    throw new Error("Formato de saída inválido.");
  if (options.outputFormat !== "gif") {
    if (
      options.frameCount !== undefined ||
      options.frameDurationMs !== undefined
    )
      throw new Error("Quadros e duração só podem ser usados com GIF.");
    return;
  }
  if (options.provider === "comfyui")
    throw new Error("GIF não é suportado pelos workflows ComfyUI do Codebit.");
  if (options.provider === "venice")
    throw new Error("A Venice não gera GIF; use PNG.");
  if (options.provider === "google")
    throw new Error("O Google não gera GIF; use PNG.");
  if (
    options.provider === "openai" &&
    !/^gpt-image-2\.6-(flare|sunburst)$/.test(options.model)
  )
    throw new Error(
      "Selecione GPT Image 2.6 Flare ou Sunburst para gerar GIF.",
    );
  if (options.background === "transparent")
    throw new Error("Para fundo transparente, selecione PNG.");
  const count = options.frameCount ?? 9,
    duration = options.frameDurationMs ?? 200;
  if (!Number.isInteger(count) || count < 2 || count > 16)
    throw new Error("GIF aceita de 2 a 16 quadros.");
  if (
    !Number.isInteger(duration) ||
    duration < 20 ||
    duration > 2000 ||
    duration % 10
  )
    throw new Error("Use de 20 a 2000 ms por quadro, em múltiplos de 10.");
}
// The Codex model writes the prompt of its image tool, and left alone it
// rewrites and expands the request. The prompt goes between markers so it can
// be passed on as written; format and background go after it.
const codexImageInstructions = [
  "Você é o gerador de imagens do Codebit. Chame a ferramenta nativa de geração de imagens exatamente uma vez.",
  "O prompt da ferramenta é o texto entre as linhas <<<PROMPT e PROMPT>>>, copiado na íntegra: não resuma, não traduza, não reescreva, não corrija e não acrescente detalhes, mesmo que pareça incompleto ou ambíguo.",
  "Formato, fundo e animação, quando informados depois do prompt: aplique pelos parâmetros da ferramenta; se ela não tiver esses parâmetros, acrescente ao fim do prompt apenas uma frase curta com eles. Para saída GIF, peça a animação completa no formato GIF, com a contagem e duração dos quadros informadas.",
  "Imagens anexadas são as referências do prompt, na ordem em que foram anexadas: edite-as ou use-as como o prompt pedir.",
  "Não execute comandos, não leia arquivos e não faça perguntas.",
].join(" ");
const shapes: Record<string, string> = {
  "1024x1024": "quadrado",
  "1536x1024": "paisagem",
  "1024x1536": "retrato",
  "2048x1152": "paisagem",
};
// The message for the Codex image turn: the prompt, then what goes with it.
export function codexImageText(
  prompt: string,
  options: Pick<
    ImageOptions,
    "size" | "background" | "outputFormat" | "frameCount" | "frameDurationMs"
  >,
  references: number,
) {
  return [
    "<<<PROMPT",
    prompt.trim(),
    "PROMPT>>>",
    "",
    options.size !== "auto" &&
      `Formato: ${shapes[options.size] ?? "personalizado"}, ${options.size} px.`,
    options.background === "transparent" &&
      "Fundo: transparente (PNG com canal alfa).",
    options.background === "opaque" && "Fundo: opaco.",
    options.outputFormat === "gif" &&
      `Saída: GIF animado, ${options.frameCount ?? 9} quadros, ${options.frameDurationMs ?? 200} ms por quadro. Retorne o arquivo GIF completo, não uma imagem estática nem uma spritesheet.`,
    references === 1 && "1 imagem anexada.",
    references > 1 && `${references} imagens anexadas.`,
  ]
    .filter((line) => line !== false)
    .join("\n")
    .trim();
}
export { pngInfo } from "./image-info";
async function initCodex(channel: Channel) {
  await channel.request("initialize", {
    clientInfo: { name: "codebit", title: "Codebit", version: appVersion },
    capabilities: { experimentalApi: true },
  });
  channel.send({ method: "initialized" });
}
export const imageCatalog = [
  ["gpt-image-2.6-flare", "GPT Image 2.6 · Flare"],
  ["gpt-image-2.6-sunburst", "GPT Image 2.6 · Sunburst"],
  ["gpt-image-2.5-flare", "GPT Image 2.5 · Flare"],
  ["gpt-image-2.5-sunburst", "GPT Image 2.5 · Sunburst"],
  ["gpt-image-2", "GPT Image 2"],
  ["gpt-image-1.5", "GPT Image 1.5"],
  ["gpt-image-1-mini", "GPT Image 1 Mini"],
];
export function sdxlPreset(edit = false): Workflow {
  return {
    id: edit ? "sdxl-edit" : "sdxl-text",
    name: edit ? "SDXL · Imagem para imagem" : "SDXL · Texto para imagem",
    kind: edit ? "edit" : "generate",
    builtin: true,
    bindings: {
      prompt: "6.inputs.text",
      model: "4.inputs.ckpt_name",
      seed: "3.inputs.seed",
      width: edit ? "12.inputs.width" : "5.inputs.width",
      height: edit ? "12.inputs.height" : "5.inputs.height",
      ...(edit ? { image: "10.inputs.image" } : {}),
    },
    graph: {
      "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "" } },
      "5": {
        class_type: "EmptyLatentImage",
        inputs: { width: 1024, height: 1024, batch_size: 1 },
      },
      "6": {
        class_type: "CLIPTextEncode",
        inputs: { text: "", clip: ["4", 1] },
      },
      "7": {
        class_type: "CLIPTextEncode",
        inputs: { text: "", clip: ["4", 1] },
      },
      "3": {
        class_type: "KSampler",
        inputs: {
          seed: 0,
          steps: 25,
          cfg: 7,
          sampler_name: "euler",
          scheduler: "normal",
          denoise: edit ? 0.65 : 1,
          model: ["4", 0],
          positive: ["6", 0],
          negative: ["7", 0],
          latent_image: edit ? ["11", 0] : ["5", 0],
        },
      },
      "8": {
        class_type: "VAEDecode",
        inputs: { samples: ["3", 0], vae: ["4", 2] },
      },
      "9": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "Codebit", images: ["8", 0] },
      },
      ...(edit
        ? {
            "10": { class_type: "LoadImage", inputs: { image: "" } },
            "11": {
              class_type: "VAEEncode",
              inputs: { pixels: ["12", 0], vae: ["4", 2] },
            },
            "12": {
              class_type: "ImageScale",
              inputs: {
                image: ["10", 0],
                upscale_method: "lanczos",
                width: 1024,
                height: 1024,
                crop: "center",
              },
            },
          }
        : {}),
    },
  };
}
// FLUX.1 GGUF: the diffusion model is any .gguf in models/unet or
// models/diffusion_models (needs ComfyUI-GGUF); the encoders and VAE are the
// standard FLUX files clip_l, t5xxl and ae.
export function fluxGgufPreset(): Workflow {
  return {
    id: "flux-guf",
    name: "FLUX.1 · GGUF",
    kind: "generate",
    builtin: true,
    bindings: {
      prompt: "4.inputs.text",
      model: "1.inputs.unet_name",
      seed: "7.inputs.seed",
      width: "6.inputs.width",
      height: "6.inputs.height",
    },
    graph: {
      "1": { class_type: "UnetLoaderGGUF", inputs: { unet_name: "" } },
      "2": {
        class_type: "DualCLIPLoader",
        inputs: {
          clip_name1: "clip_l.safetensors",
          clip_name2: "t5xxl_fp8_e4m3fn_scaled.safetensors",
          type: "flux",
        },
      },
      "3": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
      "4": {
        class_type: "CLIPTextEncode",
        inputs: { text: "", clip: ["2", 0] },
      },
      "5": {
        class_type: "ConditioningZeroOut",
        inputs: { conditioning: ["4", 0] },
      },
      "6": {
        class_type: "EmptySD3LatentImage",
        inputs: { width: 1024, height: 1024, batch_size: 1 },
      },
      "7": {
        class_type: "KSampler",
        inputs: {
          seed: 0,
          steps: 20,
          cfg: 1,
          sampler_name: "euler",
          scheduler: "simple",
          denoise: 1,
          model: ["1", 0],
          positive: ["4", 0],
          negative: ["5", 0],
          latent_image: ["6", 0],
        },
      },
      "8": {
        class_type: "VAEDecode",
        inputs: { samples: ["7", 0], vae: ["3", 0] },
      },
      "9": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "Codebit", images: ["8", 0] },
      },
    },
  };
}
export function bindWorkflow(
  workflow: Workflow,
  values: Record<string, unknown>,
): Record<string, any> {
  const graph = structuredClone(workflow.graph);
  for (const [name, path] of Object.entries(workflow.bindings)) {
    if (!(name in values)) continue;
    const parts = path.split(".");
    if (
      parts.length !== 3 ||
      parts[1] !== "inputs" ||
      parts.some((p) =>
        ["__proto__", "constructor", "prototype"].includes(p),
      ) ||
      !graph[parts[0]]?.inputs ||
      !(parts[2] in graph[parts[0]].inputs)
    )
      throw new Error(
        `Mapeamento inválido: ${name}. Use nó.inputs.campo existente.`,
      );
    graph[parts[0]].inputs[parts[2]] = values[name];
  }
  return graph;
}
export function validateWorkflow(w: Workflow) {
  if (
    typeof w.id !== "string" ||
    !w.id ||
    !["generate", "edit"].includes(w.kind) ||
    !w.name ||
    !w.graph ||
    !Object.keys(w.graph).length ||
    !w.bindings?.prompt
  )
    throw new Error("Informe nome, grafo API e mapeamento do prompt.");
  if (w.kind === "edit" && !w.bindings.image)
    throw new Error("Mapeie a imagem de entrada no workflow de edição.");
  for (const node of Object.values(w.graph))
    if (!node.class_type || !node.inputs)
      throw new Error(
        "Importe o workflow no formato API (nós com class_type e inputs).",
      );
  bindWorkflow(
    w,
    Object.fromEntries(Object.keys(w.bindings).map((k) => [k, "test"])),
  );
}
export async function jsonRequest(
  url: string,
  init: RequestInit = {},
): Promise<any> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal || AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      data.error?.message ||
        data.error ||
        `O serviço respondeu HTTP ${response.status}.`,
    );
  return data;
}
export class ImageService {
  private jobs = new Map<string, AbortController>();
  constructor(
    private root: string,
    private settings: () => Settings,
    private key: () => string | undefined,
    private progress: (taskId: string, message: string) => void,
    private codexInstallation: () => Installation | undefined = () => undefined,
    // The user's secrets by name, such as VENICE_API_KEY.
    private secret: (name: string) => string | undefined = () => undefined,
  ) {}
  workflows() {
    return [
      sdxlPreset(),
      sdxlPreset(true),
      fluxGgufPreset(),
      ...this.settings().workflows,
    ];
  }
  // fresh: read ComfyUI itself, starting it if needed, instead of the list
  // saved from its last answer (Settings → Imagens → check).
  async models(
    provider: ImageProviderId,
    { fresh = false } = {},
  ): Promise<ImageModel[]> {
    if (provider === "codex") {
      const model = {
        id: codexImageModel,
        name: "GPT Image · via Codex",
        provider,
      };
      const installation = this.codexInstallation();
      if (!installation)
        return [
          {
            ...model,
            available: false,
            reason:
              "Codex CLI não encontrado. Selecione o executável em Configurações → Agentes.",
          },
        ];
      const channel = new Channel(
        installation,
        ["app-server", "--listen", "stdio://"],
        this.root,
        "codex",
        () => {},
        () => {},
      );
      try {
        await initCodex(channel);
        const caps = await channel.request(
          "modelProvider/capabilities/read",
          {},
        );
        return [
          {
            ...model,
            available: !!caps.imageGeneration,
            verified: !!caps.imageGeneration,
            reason: caps.imageGeneration
              ? "Usa o login do Codex CLI. O modelo de imagem é definido pelo Codex."
              : "O provedor configurado no Codex não oferece geração de imagens.",
          },
        ];
      } catch (e) {
        return [
          {
            ...model,
            available: false,
            reason: `Não foi possível consultar o Codex: ${(e as Error).message}`,
          },
        ];
      } finally {
        channel.close();
      }
    }
    if (provider === "venice") {
      const key = this.secret(veniceKeyName);
      return (await this.veniceCatalog(key, fresh)).map((m) => ({
        id: m.id,
        name:
          (m.model_spec.name || m.id) +
          (m.type === "inpaint" ? " · edição" : "") +
          (m.model_spec.uncensored ? " · sem censura" : ""),
        provider,
        available: !!key,
        verified: !!key,
        kind: m.type === "inpaint" ? ("edit" as const) : ("generate" as const),
        reason: key ? undefined : veniceKeyMissing,
      }));
    }
    if (provider === "google") {
      const key = this.secret(googleKeyName);
      if (!key) return googleImageModels(undefined);
      if (
        !fresh &&
        this.googleSaved &&
        this.googleSaved.key === key &&
        Date.now() - this.googleSaved.at < 10 * 60_000
      )
        return this.googleSaved.models;
      const models = await googleImageModels(key);
      this.googleSaved = { key, at: Date.now(), models };
      return models;
    }
    if (provider === "openai") {
      const key = this.key();
      if (!key)
        return imageCatalog.map(([id, name]) => ({
          id,
          name,
          provider,
          available: false,
          reason: "Configure sua chave da API OpenAI.",
        }));
      const data = await jsonRequest("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      });
      const ids = new Set(data.data.map((m: any) => m.id));
      return imageCatalog.map(([id, name]) => ({
        id,
        name,
        provider,
        available: ids.has(id),
        verified: ids.has(id),
        reason: ids.has(id) ? undefined : "Modelo não listado para esta conta.",
      }));
    }
    const info = await this.comfyInfo(fresh);
    const result: ImageModel[] = [];
    for (const w of this.workflows()) {
      const missing = [
        ...new Set(Object.values(w.graph).map((n) => n.class_type)),
      ].filter((n) => !info[n]);
      const modelBinding = w.bindings.model?.split(".");
      const choices = modelBinding
        ? info[w.graph[modelBinding[0]]?.class_type]?.input?.required?.[
            modelBinding[2]
          ]?.[0]
        : undefined;
      // SDXL presets are advertised only for explicitly named SDXL
      // checkpoints; other loaders already list just what they can load.
      const sdxlOnly =
        w.builtin &&
        w.graph[modelBinding?.[0] ?? ""]?.class_type ===
          "CheckpointLoaderSimple";
      const models: string[] = Array.isArray(choices)
        ? choices.filter(
            (m: any) =>
              typeof m === "string" &&
              (!sdxlOnly ||
                /sdxl|xl[_\-. ]|[_\-. ]xl|juggernautxl|realvisxl/i.test(m)),
          )
        : ["workflow"];
      if (!models.length || missing.length)
        result.push({
          id: w.id,
          name: w.name,
          provider,
          available: false,
          workflow: w.id,
          kind: w.kind,
          reason: missing.length
            ? `Nós ausentes: ${missing.join(", ")}`
            : "Nenhum checkpoint SDXL identificado. Importe um workflow com seu modelo.",
        });
      else
        for (const model of models)
          result.push({
            id: model,
            name: `${w.name} · ${model === "workflow" ? "modelo do workflow" : model}`,
            provider,
            available: true,
            verified: true,
            workflow: w.id,
            kind: w.kind,
          });
    }
    return result;
  }
  // inputPaths: images to edit or use as references, in order.
  async generate(
    taskId: string,
    prompt: string,
    options: ImageOptions,
    inputPaths: string[] = [],
  ): Promise<Artifact> {
    if (this.jobs.has(taskId))
      throw new Error("A tarefa já tem uma geração em andamento.");
    if (!prompt.trim()) throw new Error("Descreva a imagem que deseja criar.");
    if (!options.model) throw new Error("Selecione um modelo de imagem.");
    validateImageOutput(options);
    const abort = new AbortController();
    this.jobs.set(taskId, abort);
    const id = randomUUID();
    this.progress(taskId, "Preparando geração…");
    try {
      // model: the one the provider actually used, when it picks another
      // (a Venice edit model for a generation one).
      const { bytes, revisedPrompt, model } =
        options.provider === "codex"
          ? {
              ...(await this.codex(
                taskId,
                prompt,
                options,
                inputPaths,
                abort.signal,
              )),
              model: undefined,
            }
          : options.provider === "venice"
            ? await this.venice(prompt, options, inputPaths, abort.signal)
            : options.provider === "google"
              ? await this.google(
                  taskId,
                  prompt,
                  options,
                  inputPaths,
                  abort.signal,
                )
              : {
              bytes:
                options.provider === "openai"
                  ? await this.openai(prompt, options, inputPaths, abort.signal)
                  : await this.comfy(
                      taskId,
                      prompt,
                      options,
                      inputPaths,
                      abort.signal,
                    ),
              revisedPrompt: undefined,
              model: undefined,
            };
      if (abort.signal.aborted)
        throw new Error(
          "Geração cancelada localmente. O provedor pode concluir a solicitação já enviada.",
        );
      const info = imageInfo(bytes);
      if (info.format !== (options.outputFormat ?? "png"))
        throw new Error(
          "O provedor não retornou o formato solicitado. Para GIF, use GPT Image 2.6 com acesso habilitado; pelo Codex, o suporte depende do CLI e da conta.",
        );
      if (info.format === "gif" && info.frames < 2)
        throw new Error("O provedor retornou um GIF estático, sem animação.");
      return {
        ...(await this.save(
          taskId,
          prompt,
          model ? { ...options, model } : options,
          bytes,
          id,
        )),
        ...(revisedPrompt ? { revisedPrompt } : {}),
        ...(inputPaths.length ? { references: inputPaths } : {}),
      };
    } finally {
      this.jobs.delete(taskId);
      this.progress(taskId, "");
    }
  }
  // Also used for images an agent generates with its own tools.
  async save(
    taskId: string,
    prompt: string,
    options: ImageOptions,
    bytes: Buffer,
    id: string = randomUUID(),
  ): Promise<Artifact> {
    const folder = join(this.root, "artifacts", taskId);
    await mkdir(folder, { recursive: true });
    const format = imageInfo(bytes).format;
    const path = join(folder, id + "." + format);
    await writeFile(path, bytes);
    return {
      id,
      taskId,
      path,
      prompt,
      provider: options.provider,
      model: options.model,
      options: { ...options, outputFormat: format },
      createdAt: new Date().toISOString(),
    };
  }
  cancel(taskId: string) {
    this.jobs.get(taskId)?.abort();
  }
  busy() {
    return this.jobs.size > 0;
  }
  close() {
    for (const job of this.jobs.values()) job.abort();
    this.stopComfy();
  }
  private comfyChild?: ChildProcess;
  private comfyStarting?: Promise<void>;
  private comfyOwners = new Set<string>();
  private comfyStop?: ReturnType<typeof setTimeout>;
  private comfyIdle?: ReturnType<typeof setTimeout>;
  private comfyBase() {
    return this.settings().comfyUrl.replace(/\/$/, "");
  }
  // ComfyUI's last /object_info (nodes and model files), also kept on disk.
  // Codebit turns ComfyUI off after each generation, and starting it takes
  // from seconds to minutes: with the server off, the model list comes from
  // here instead of starting it just to list.
  private comfyInfoSaved?: { base: string; info: any };
  private async comfyInfo(fresh: boolean) {
    const base = this.comfyBase();
    if (this.comfyInfoSaved?.base !== base) {
      const disk = await readFile(
        join(this.root, "comfyui-object-info.json"),
        "utf8",
      )
        .then((text) => JSON.parse(text))
        .catch(() => undefined);
      // A fresher answer may have arrived while the file was read.
      if (this.comfyInfoSaved?.base !== base)
        this.comfyInfoSaved = disk?.base === base ? disk : undefined;
    }
    const saved = this.comfyInfoSaved?.info;
    if (saved && !fresh && !(await this.comfyReachable())) return saved;
    try {
      await this.ensureComfy();
      return await this.readComfyInfo(base);
    } catch (e) {
      if (saved && !fresh) return saved;
      throw e;
    }
  }
  // Reads and saves /object_info from a server already up; it never starts
  // ComfyUI.
  private async readComfyInfo(base: string) {
    // The answer is large (megabytes with many nodes) and slow right after
    // the server starts.
    const info = await jsonRequest(base + "/object_info", {
      signal: AbortSignal.timeout(60_000),
    });
    this.comfyInfoSaved = { base, info };
    await writeFile(
      join(this.root, "comfyui-object-info.json"),
      JSON.stringify({ base, info }),
    ).catch(() => {});
    return info;
  }
  // The folder Codebit can start ComfyUI from: the configured one, an env
  // override or the usual install spots.
  private comfyDir(): string | undefined {
    const candidates = [
      this.settings().comfyPath,
      process.env.CODEBIT_COMFYUI_DIR,
      "D:\\AI\\ComfyUI",
      join(homedir(), "ComfyUI"),
      join(homedir(), "Documents", "ComfyUI"),
    ];
    return candidates.find(
      (d): d is string => !!d && existsSync(join(d, "main.py")),
    );
  }
  private async comfyReachable() {
    try {
      await jsonRequest(this.comfyBase() + "/system_stats", {
        signal: AbortSignal.timeout(4000),
      });
      return true;
    } catch {
      return false;
    }
  }
  private armComfyIdle() {
    clearTimeout(this.comfyIdle);
    this.comfyIdle = setTimeout(() => {
      if (!this.comfyOwners.size && !this.jobs.size) this.stopComfy();
    }, 20 * 60_000);
  }
  private armComfyStop() {
    clearTimeout(this.comfyStop);
    this.comfyStop = setTimeout(() => {
      if (!this.comfyOwners.size && !this.comfyStarting && !this.jobs.size)
        this.stopComfy();
    }, 10_000);
  }
  // Brings the ComfyUI server up when it is not answering, spawning it from
  // the configured folder on local addresses. owner ties the server to a
  // task: releaseComfy(taskId) turns it off when the task ends.
  private async ensureComfy(owner?: string) {
    if (owner) this.comfyOwners.add(owner);
    this.armComfyIdle();
    if (await this.comfyReachable()) return;
    this.comfyStarting ??= this.startComfy(owner).finally(() => {
      this.comfyStarting = undefined;
    });
    await this.comfyStarting;
  }
  releaseComfy(owner: string) {
    if (!this.comfyOwners.delete(owner) || this.comfyOwners.size) return;
    this.armComfyStop();
  }
  private async startComfy(owner?: string) {
    const base = this.comfyBase();
    let url: URL;
    try {
      url = new URL(base);
    } catch {
      throw new Error("Endereço do ComfyUI inválido.");
    }
    if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname))
      throw new Error(
        "O ComfyUI não respondeu e a inicialização automática só vale para servidor local. Inicie-o manualmente ou ajuste o endereço em Configurações → Imagens.",
      );
    // The tests set it: they must never start the ComfyUI installed on the
    // computer that runs them.
    if (process.env.CODEBIT_COMFYUI_AUTOSTART === "0")
      throw new Error(
        "O ComfyUI não respondeu e a inicialização automática está desligada (CODEBIT_COMFYUI_AUTOSTART=0).",
      );
    const dir = this.comfyDir();
    if (!dir)
      throw new Error(
        "ComfyUI não está em execução e a pasta de instalação não foi encontrada. Configure-a em Configurações → Imagens ou inicie o servidor manualmente.",
      );
    const port = url.port || "8188";
    const listen = url.hostname === "localhost" ? "127.0.0.1" : url.hostname;
    const python =
      [
        join(dir, "venv", "Scripts", "python.exe"),
        join(dir, "venv", "bin", "python"),
        join(dir, "venv", "bin", "python3"),
      ].find((p) => existsSync(p)) ??
      (process.platform === "win32" ? "python" : "python3");
    const logFile = join(this.root, "logs", "comfyui-server.log");
    await mkdir(join(this.root, "logs"), { recursive: true });
    this.progress(owner ?? "", "Iniciando o servidor ComfyUI…");
    const child = spawn(
      python,
      [
        "main.py",
        "--listen",
        listen,
        "--port",
        port,
        "--disable-auto-launch",
      ],
      { cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    this.comfyChild = child;
    const log = (chunk: Buffer) =>
      void appendFile(logFile, chunk).catch(() => {});
    child.stdout?.on("data", log);
    child.stderr?.on("data", log);
    const deadline = Date.now() + 180_000;
    try {
      while (Date.now() < deadline) {
        if (child.exitCode !== null)
          throw new Error(
            `O ComfyUI encerrou durante a inicialização (código ${child.exitCode}). Detalhes em ${logFile}.`,
          );
        if (await this.comfyReachable()) {
          this.progress(owner ?? "", "");
          return;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(
        `O ComfyUI não respondeu em 3 minutos. Detalhes em ${logFile}.`,
      );
    } catch (e) {
      if (this.comfyChild === child) {
        this.comfyChild = undefined;
        child.kill();
      }
      this.progress(owner ?? "", "");
      throw e;
    }
  }
  private stopComfy() {
    clearTimeout(this.comfyStop);
    this.comfyStop = undefined;
    clearTimeout(this.comfyIdle);
    this.comfyIdle = undefined;
    const child = this.comfyChild;
    this.comfyChild = undefined;
    if (child && child.exitCode === null && !child.killed) child.kill();
  }
  private codex(
    taskId: string,
    prompt: string,
    options: ImageOptions,
    inputPaths: string[],
    signal: AbortSignal,
  ) {
    const installation = this.codexInstallation();
    if (!installation)
      throw new Error(
        "Codex CLI não encontrado. Selecione o executável em Configurações → Agentes.",
      );
    return new Promise<{ bytes: Buffer; revisedPrompt?: string }>(
      (resolve, reject) => {
        let settled = false;
        const done = (
          error?: Error,
          bytes?: Buffer,
          revisedPrompt?: string,
        ) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reply.close();
          signal.removeEventListener("abort", cancel);
          channel.close();
          if (!error) return resolve({ bytes: bytes!, revisedPrompt });
          const detail = imageDiagnosticText(error.message);
          const folder = join(this.root, "logs", "image-generations");
          const path = join(folder, randomUUID() + ".json");
          void mkdir(folder, { recursive: true })
            .then(() =>
              writeFile(
                path,
                JSON.stringify(reply.diagnostic(detail), null, 2),
              ),
            )
            .then(
              () => reject(new Error(`${detail}\nDiagnóstico: ${path}`)),
              () =>
                reject(
                  new Error(
                    `${detail}\nNão foi possível salvar o diagnóstico local.`,
                  ),
                ),
            );
        };
        const cancel = () =>
          done(
            new Error(
              "Geração cancelada localmente. O Codex pode concluir a solicitação já enviada.",
            ),
          );
        const timer = setTimeout(
          () =>
            done(
              new Error(
                reply.failureMessage(
                  "Tempo esgotado aguardando a imagem do Codex.",
                ),
              ),
            ),
          600000,
        );
        const reply = new CodexImageReply({
          success: (bytes, meta) => done(undefined, bytes, meta.revisedPrompt),
          failure: (error) => done(error),
          progress: (text) => this.progress(taskId, text),
        });
        const channel = new Channel(
          installation,
          ["app-server", "--listen", "stdio://"],
          this.root,
          "codex",
          (msg) => {
            const p = msg.params || {};
            if (msg.id != null && msg.method) {
              channel.send({
                id: msg.id,
                error: {
                  code: -32601,
                  message: "Solicitação não suportada na geração de imagens.",
                },
              });
              return;
            }
            reply.receive(msg);
          },
          (e) => done(new Error(reply.failureMessage(e.message))),
        );
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) return cancel();
        void (async () => {
          await initCodex(channel);
          const { thread } = await channel.request("thread/start", {
            cwd: this.root,
            ephemeral: true,
            approvalPolicy: "never",
            sandbox: "read-only",
            developerInstructions: codexImageInstructions,
          });
          reply.setThread(thread.id);
          const input: any[] = [
            {
              type: "text",
              text: codexImageText(prompt, options, inputPaths.length),
              text_elements: [],
            },
            ...inputPaths.map((path) => ({ type: "localImage", path })),
          ];
          // The turn only calls the image tool: low effort spends less of the
          // plan than the default from config.toml (often xhigh).
          await channel.request("turn/start", {
            threadId: thread.id,
            input,
            effort: "low",
          });
        })().catch((e) => done(e));
      },
    );
  }
  private async openai(
    prompt: string,
    options: ImageOptions,
    inputPaths: string[],
    signal: AbortSignal,
  ) {
    const key = this.key();
    if (!key)
      throw new Error(
        "Configure sua chave da API OpenAI em Configurações → Imagens ou selecione o provedor Codex.",
      );
    if (!imageCatalog.some(([id]) => id === options.model))
      throw new Error("Modelo de imagem não suportado.");
    const endpoint =
      "https://api.openai.com/v1/images/" +
      (inputPaths.length ? "edits" : "generations");
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    const fields: Record<string, string | number> = {
      model: options.model,
      prompt,
      size: options.size,
      quality: options.quality,
      output_format: options.outputFormat ?? "png",
      ...(options.outputFormat === "gif"
        ? {
            frame_count: options.frameCount ?? 9,
            frame_duration_ms: options.frameDurationMs ?? 200,
          }
        : {}),
      ...(options.background && options.background !== "auto"
        ? { background: options.background }
        : {}),
    };
    let body: any;
    if (inputPaths.length) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.append(k, String(v));
      for (const path of inputPaths)
        form.append(
          "image[]",
          new Blob([await readFile(path)], {
            type:
              extname(path).toLowerCase() === ".png"
                ? "image/png"
                : extname(path).toLowerCase() === ".webp"
                  ? "image/webp"
                  : "image/jpeg",
          }),
          basename(path),
        );
      body = form;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ ...fields, n: 1 });
    }
    const data = await jsonRequest(endpoint, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(600000)]),
    });
    if (!data.data?.[0]?.b64_json)
      throw new Error("O provedor não retornou uma imagem.");
    return Buffer.from(data.data[0].b64_json, "base64");
  }
  private googleSaved?: { key: string; at: number; models: ImageModel[] };
  private async google(
    taskId: string,
    prompt: string,
    options: ImageOptions,
    inputPaths: string[],
    signal: AbortSignal,
  ) {
    this.progress(
      taskId,
      inputPaths.length
        ? "Google · editando imagem com Gemini…"
        : "Google · gerando imagem…",
    );
    return googleGenerateImage(
      this.secret(googleKeyName),
      prompt,
      options,
      inputPaths,
      signal,
    );
  }
  // The Venice catalog for a while: the model list and each generation
  // read the constraints of the models from it.
  private veniceSaved?: { at: number; models: VeniceModel[] };
  private async veniceCatalog(key?: string, fresh = false) {
    if (
      !fresh &&
      this.veniceSaved &&
      Date.now() - this.veniceSaved.at < 10 * 60_000
    )
      return this.veniceSaved.models;
    const models = await veniceImageCatalog(key);
    this.veniceSaved = { at: Date.now(), models };
    return models;
  }
  // A generation from the prompt, or an edit of one image (/image/edit) or
  // of several (/image/multi-edit). Venice returns the image itself.
  private async venice(
    prompt: string,
    options: ImageOptions,
    inputPaths: string[],
    signal: AbortSignal,
  ) {
    const key = this.secret(veniceKeyName);
    if (!key) throw new Error(veniceKeyMissing);
    const models = await this.veniceCatalog(key);
    const edit = inputPaths.length > 0;
    const model = edit
      ? veniceEditModel(models, options.model)
      : veniceGenerateModel(models, options.model);
    if (!model) throw new Error("A Venice não ofereceu nenhum modelo de edição.");
    const name = model.model_spec.name ?? model.id;
    const c = model.model_spec.constraints ?? {};
    if (c.promptCharacterLimit && prompt.length > c.promptCharacterLimit)
      throw new Error(
        `O prompt tem ${prompt.length} caracteres; o modelo ${name} da Venice aceita até ${c.promptCharacterLimit}.`,
      );
    const fields = {
      prompt,
      // Venice blurs adult images unless the user turned this off.
      safe_mode: this.settings().veniceSafeMode !== false,
      ...veniceImageFields(model, options, edit),
    };
    let path: string, body: Record<string, unknown>;
    if (!edit) {
      path = "/image/generate";
      body = {
        model: model.id,
        ...fields,
        format: "png",
        return_binary: true,
        hide_watermark: true,
        ...(options.seed ? { seed: options.seed } : {}),
      };
    } else {
      const max = c.maxInputImages ?? (c.combineImages === false ? 1 : 3);
      if (inputPaths.length > Math.max(1, max))
        throw new Error(
          `O modelo ${name} da Venice edita até ${max} imagem(ns) por vez.`,
        );
      const images = await Promise.all(
        inputPaths.map(async (p) => {
          const ext = extname(p).toLowerCase();
          const type =
            ext === ".png"
              ? "image/png"
              : ext === ".webp"
                ? "image/webp"
                : "image/jpeg";
          return `data:${type};base64,${(await readFile(p)).toString("base64")}`;
        }),
      );
      if (images.length > 1) {
        path = "/image/multi-edit";
        body = { modelId: model.id, images, ...fields, output_format: "png" };
      } else {
        // A single edit refuses quality.
        const { quality: _, ...single } = fields as Record<string, unknown>;
        path = "/image/edit";
        body = {
          model: model.id,
          image: images[0],
          ...single,
          output_format: "png",
        };
      }
    }
    const response = await veniceFetch(path, {
      key,
      method: "POST",
      body,
      signal,
      timeout: 600_000,
    });
    if (response.headers.get("x-venice-is-content-violation") === "true")
      throw new Error(
        "A Venice bloqueou a imagem pela política de conteúdo e devolveu a saída apagada. Ajuste o prompt ou escolha outro modelo.",
      );
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      revisedPrompt: undefined,
      model: model.id,
    };
  }
  private async comfy(
    taskId: string,
    prompt: string,
    options: ImageOptions,
    inputPaths: string[],
    signal: AbortSignal,
  ) {
    if (inputPaths.length > 1)
      throw new Error("O ComfyUI usa uma imagem de entrada por vez.");
    const inputPath = inputPaths[0];
    const workflow = this.workflows().find((w) => w.id === options.workflow);
    if (!workflow) throw new Error("Selecione um workflow.");
    if (workflow.kind === "edit" && !inputPath)
      throw new Error("Este workflow precisa de uma imagem de entrada.");
    if (inputPath && workflow.kind !== "edit")
      throw new Error(
        "Selecione um workflow de edição para usar uma imagem de entrada.",
      );
    await this.ensureComfy(taskId);
    const base = this.comfyBase();
    // While it is up, the saved model list catches up with new files.
    void this.readComfyInfo(base).catch(() => {});
    const [width, height] =
      options.size === "auto"
        ? [1024, 1024]
        : options.size.split("x").map(Number);
    const values: Record<string, unknown> = {
      prompt,
      model: options.model,
      seed: options.seed || Math.floor(Math.random() * 2 ** 32),
      width,
      height,
    };
    if (inputPath) {
      const form = new FormData();
      form.append(
        "image",
        new Blob([await readFile(inputPath)]),
        randomUUID() + extname(inputPath),
      );
      const uploaded = await jsonRequest(base + "/upload/image", {
        method: "POST",
        body: form,
        signal,
      });
      values.image = uploaded.subfolder
        ? uploaded.subfolder + "/" + uploaded.name
        : uploaded.name;
    }
    const graph = bindWorkflow(workflow, values);
    const submitted = await jsonRequest(base + "/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: graph, client_id: randomUUID() }),
      signal,
    });
    if (!submitted.prompt_id || submitted.error)
      throw new Error(
        "Workflow recusado: " +
          JSON.stringify(submitted.error || submitted.node_errors),
      );
    const promptId = submitted.prompt_id;
    const deadline = Date.now() + 15 * 60_000;
    const cancelQueued = () => {
      void fetch(base + "/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delete: [promptId] }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    };
    signal.addEventListener("abort", cancelQueued, { once: true });
    try {
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        const history = await jsonRequest(
          base + "/history/" + encodeURIComponent(promptId),
          { signal },
        );
        const item = history[promptId];
        if (item?.status?.status_str === "error")
          throw new Error(
            "ComfyUI falhou: " +
              JSON.stringify(item.status.messages).slice(0, 1200),
          );
        const images = Object.values(item?.outputs || {}).flatMap(
          (v: any) => v.images || [],
        );
        if (images.length) {
          const image: any = images[0];
          const query = new URLSearchParams({
            filename: image.filename,
            subfolder: image.subfolder || "",
            type: image.type || "output",
          });
          const response = await fetch(base + "/view?" + query, { signal });
          if (!response.ok)
            throw new Error("Não foi possível obter o resultado do ComfyUI.");
          return Buffer.from(await response.arrayBuffer());
        }
        this.progress(taskId, "ComfyUI · aguardando resultado na fila local…");
        await new Promise<void>((resolve, reject) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            resolve();
          };
          const cancel = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            reject(new Error("Geração cancelada localmente."));
          };
          const timer = setTimeout(done, 1000);
          signal.addEventListener("abort", cancel, { once: true });
        });
      }
      throw new Error(
        "Tempo de espera excedido. Consulte a fila do ComfyUI antes de tentar novamente.",
      );
    } finally {
      signal.removeEventListener("abort", cancelQueued);
    }
  }
}
