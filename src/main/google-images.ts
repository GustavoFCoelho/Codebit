import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { ImageModel, ImageOptions } from "../shared/types";

export const googleBase = () =>
  (
    process.env.CODEBIT_GOOGLE_API ||
    "https://generativelanguage.googleapis.com/v1beta"
  ).replace(/\/$/, "");

export const googleKeyName = "GEMINI_API_KEY";
export const googleKeyMissing =
  "Cadastre a chave da Gemini API (GEMINI_API_KEY) em Configurações → Imagens → Google ou em Configurações → Secrets.";

export interface GoogleImageCatalogItem {
  id: string;
  name: string;
  method: "generateContent" | "predict";
  kind?: "generate" | "edit";
  available: boolean;
  verified: boolean;
  reason?: string;
}

const curatedGoogleModels: Array<{
  id: string;
  name: string;
  method: "generateContent" | "predict";
}> = [
  {
    id: "gemini-3-pro-image-preview",
    name: "Gemini 3 Pro Image · Nano Banana Pro",
    method: "generateContent",
  },
  {
    id: "gemini-3.1-flash-image-preview",
    name: "Gemini 3.1 Flash Image · Nano Banana 2",
    method: "generateContent",
  },
  {
    id: "gemini-2.5-flash-image",
    name: "Gemini 2.5 Flash Image · Nano Banana",
    method: "generateContent",
  },
  {
    id: "imagen-4.0-generate-001",
    name: "Imagen 4",
    method: "predict",
  },
  {
    id: "imagen-4.0-ultra-generate-001",
    name: "Imagen 4 Ultra",
    method: "predict",
  },
  {
    id: "imagen-4.0-fast-generate-001",
    name: "Imagen 4 Fast",
    method: "predict",
  },
];

function sanitizeDetail(text: string) {
  return text
    .replace(/\bAIza[^\s"'&,;<>]+/g, "[segredo omitido]")
    .replace(/\b(?:Bearer\s+|sk-)[^\s"'<>]+/gi, "[segredo omitido]")
    .slice(0, 300);
}

async function googleError(response: Response) {
  const body: any = await response.json().catch(() => ({}));
  const detail = sanitizeDetail(
    String(
      (typeof body?.error === "string" ? body.error : body?.error?.message) ||
        body?.message ||
        "",
    ),
  );
  switch (response.status) {
    case 400:
      if (/api[_ ]?key/i.test(detail))
        return "A Gemini API recusou a chave (400). Confira GEMINI_API_KEY.";
      return `Google recusou o pedido (400)${detail ? `: ${detail}` : "."}`;
    case 401:
    case 403:
      return `A Gemini API recusou o acesso (${response.status})${detail ? `: ${detail}` : ". Confira GEMINI_API_KEY e o faturamento do projeto no Google AI Studio."}`;
    case 429:
      return `Limite de requisições ou cota da Gemini API atingido (429)${detail ? `: ${detail}` : ". Tente novamente em instantes."}`;
    case 503:
      return "O modelo de imagem do Google está sobrecarregado agora (503). Tente novamente ou escolha outro modelo.";
  }
  return `Google: ${detail || `HTTP ${response.status}`}`;
}

export async function googleFetch(
  path: string,
  options: {
    key: string;
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    timeout?: number;
  },
) {
  const timeout = AbortSignal.timeout(options.timeout ?? 30_000);
  // Never pass the API key in query parameters; always send x-goog-api-key.
  const response = await fetch(googleBase() + path, {
    method: options.method ?? "GET",
    headers: {
      "x-goog-api-key": options.key.trim(),
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "error",
    signal: options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout,
  }).catch((e) => {
    if (options.signal?.aborted) throw e;
    throw new Error(
      "Não foi possível falar com a Gemini API do Google. Verifique a conexão.",
    );
  });
  if (!response.ok) throw new Error(await googleError(response));
  return response;
}

export async function googleImageModels(
  key?: string,
  signal?: AbortSignal,
): Promise<ImageModel[]> {
  if (!key?.trim()) {
    return curatedGoogleModels.map((m) => ({
      id: m.id,
      name: m.name,
      provider: "google" as const,
      available: false,
      reason: googleKeyMissing,
    }));
  }
  const body: any = await (
    await googleFetch("/models?pageSize=100", { key, signal })
  ).json();
  const rawModels: any[] = Array.isArray(body?.models) ? body.models : [];
  const remote = new Map<
    string,
    { displayName?: string; methods: string[] }
  >();
  for (const item of rawModels) {
    if (typeof item?.name !== "string") continue;
    const id = item.name.replace(/^models\//, "");
    const methods = Array.isArray(item.supportedGenerationMethods)
      ? item.supportedGenerationMethods.filter(
          (x: unknown): x is string => typeof x === "string",
        )
      : [];
    remote.set(id, {
      displayName:
        typeof item.displayName === "string" ? item.displayName : undefined,
      methods,
    });
  }

  const seen = new Set<string>();
  const dynamicFirst: ImageModel[] = [];

  // Any new Gemini Image or Imagen models discovered from /models beyond the curated list:
  for (const [id, info] of remote.entries()) {
    if (curatedGoogleModels.some((c) => c.id === id)) continue;
    const isGeminiImage =
      info.methods.includes("generateContent") && /image/i.test(id);
    const isImagen =
      info.methods.includes("predict") && /^imagen-/i.test(id);
    if (!isGeminiImage && !isImagen) continue;
    seen.add(id);
    dynamicFirst.push({
      id,
      name: info.displayName ? `${info.displayName} · ${id}` : id,
      provider: "google",
      available: true,
      verified: true,
    });
  }

  const curatedList: ImageModel[] = curatedGoogleModels.map((m) => {
    seen.add(m.id);
    const found = remote.get(m.id);
    const supported =
      !!found &&
      (found.methods.includes(m.method) || found.methods.length === 0);
    return {
      id: m.id,
      name: m.name,
      provider: "google",
      available: supported,
      verified: supported,
      reason: supported
        ? m.method === "generateContent"
          ? "Geração e edição com múltiplas referências via Gemini API."
          : "Geração texto para imagem via Gemini API."
        : "Modelo não listado para esta chave da Gemini API.",
    };
  });

  // Put available models first so the user sees working models at the top.
  return [...dynamicFirst, ...curatedList].sort(
    (a, b) => Number(b.available) - Number(a.available),
  );
}

const ratioValue = (value: string) => {
  const [w, h] = value.split(":").map(Number);
  return w / h;
};

function nearestAspect(list: string[], size: string) {
  const [w, h] = size.split("x").map(Number);
  const wanted = Math.log((w || 1) / (h || 1));
  return list.reduce((best, a) =>
    Math.abs(Math.log(ratioValue(a)) - wanted) <
    Math.abs(Math.log(ratioValue(best)) - wanted)
      ? a
      : best,
  );
}

export function googleAspectRatio(
  size: ImageOptions["size"],
  method: "generateContent" | "predict",
): string | undefined {
  if (!size || size === "auto") return undefined;
  const supported =
    method === "predict"
      ? ["1:1", "3:4", "4:3", "9:16", "16:9"]
      : ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9", "21:9"];
  return nearestAspect(supported, size);
}

export function googleImageSize(
  modelId: string,
  options: Pick<ImageOptions, "quality" | "size">,
): string | undefined {
  // Gemini 3+ image models support imageSize ("1K", "2K", "4K"); Gemini 2.5 does not.
  if (!/^gemini-(?:[3-9]|\d{2})/i.test(modelId)) return undefined;
  if (options.quality === "low") return "1K";
  if (options.quality === "medium") return "2K";
  if (options.quality === "high") return "4K";
  if (options.size === "2048x1152") return "2K";
  return undefined;
}

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function ensurePngBuffer(bytes: Buffer): Promise<Buffer> {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(pngMagic)) return bytes;
  // Gemini 3 Pro Image may return JPEG/WebP bytes; convert to PNG in Electron.
  const electron: any = await import("electron").catch(() => undefined);
  if (electron?.nativeImage?.createFromBuffer) {
    const img = electron.nativeImage.createFromBuffer(bytes);
    if (!img.isEmpty()) return img.toPNG();
  }
  return bytes;
}

function mimeForPath(filePath: string) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

export async function googleGenerateImage(
  key: string | undefined,
  prompt: string,
  options: ImageOptions,
  inputPaths: string[],
  signal: AbortSignal,
): Promise<{ bytes: Buffer; revisedPrompt?: string; model: string }> {
  if (!key?.trim()) throw new Error(googleKeyMissing);
  if (options.background === "transparent")
    throw new Error(
      "Os modelos Google geram PNG opaco; para fundo transparente nativo, use OpenAI ou Codex.",
    );

  const modelId = options.model.replace(/^models\//, "");
  const isImagen = /^imagen-/i.test(modelId);

  if (isImagen) {
    if (inputPaths.length > 0)
      throw new Error(
        "Os modelos Imagen geram imagens novas a partir de texto; para editar ou usar imagens de referência, selecione um modelo Gemini Image.",
      );
    const aspectRatio = googleAspectRatio(options.size, "predict");
    const response = await googleFetch(
      `/models/${encodeURIComponent(modelId)}:predict`,
      {
        key,
        method: "POST",
        body: {
          instances: [{ prompt }],
          parameters: {
            sampleCount: 1,
            ...(aspectRatio ? { aspectRatio } : {}),
            outputOptions: { mimeType: "image/png" },
          },
        },
        signal,
        timeout: 300_000,
      },
    );
    const data: any = await response.json();
    const prediction = data?.predictions?.[0];
    const b64 = prediction?.bytesBase64Encoded;
    if (typeof b64 !== "string" || !b64) {
      const filtered = prediction?.raiFilteredReason;
      if (typeof filtered === "string" && filtered)
        throw new Error(
          `O Google bloqueou a imagem pela política de segurança: ${sanitizeDetail(filtered)}`,
        );
      throw new Error("O Google não retornou uma imagem.");
    }
    return {
      bytes: await ensurePngBuffer(Buffer.from(b64, "base64")),
      revisedPrompt: undefined,
      model: modelId,
    };
  }

  const references = await Promise.all(
    inputPaths.map(async (p) => ({
      inlineData: {
        mimeType: mimeForPath(p),
        data: (await readFile(p)).toString("base64"),
      },
    })),
  );
  const aspectRatio = googleAspectRatio(options.size, "generateContent");
  const imageSize = googleImageSize(modelId, options);
  const imageConfig: Record<string, string> = {
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(imageSize ? { imageSize } : {}),
  };

  const response = await googleFetch(
    `/models/${encodeURIComponent(modelId)}:generateContent`,
    {
      key,
      method: "POST",
      body: {
        contents: [
          {
            parts: [...references, { text: prompt }],
          },
        ],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
        },
      },
      signal,
      timeout: 300_000,
    },
  );

  const data: any = await response.json();
  const candidate = data?.candidates?.[0];
  const parts: any[] = Array.isArray(candidate?.content?.parts)
    ? candidate.content.parts
    : [];
  const imagePart = parts.find(
    (p) =>
      typeof p?.inlineData?.data === "string" ||
      typeof p?.inline_data?.data === "string",
  );
  const b64: string | undefined =
    imagePart?.inlineData?.data ?? imagePart?.inline_data?.data;
  if (!b64) {
    const block =
      data?.promptFeedback?.blockReason ||
      (candidate?.finishReason && candidate.finishReason !== "STOP"
        ? candidate.finishReason
        : undefined);
    if (block)
      throw new Error(
        `O Google bloqueou a geração pela política de segurança (${sanitizeDetail(String(block))}). Ajuste o prompt.`,
      );
    const textReply = parts
      .map((p) => (typeof p?.text === "string" ? p.text.trim() : ""))
      .filter(Boolean)
      .join(" ");
    throw new Error(
      textReply
        ? `O Google respondeu apenas com texto, sem imagem: ${sanitizeDetail(textReply)}`
        : "O Google não retornou uma imagem.",
    );
  }
  return {
    bytes: await ensurePngBuffer(Buffer.from(b64, "base64")),
    revisedPrompt: undefined,
    model: modelId,
  };
}
