import type { ImageOptions, Model } from "../shared/types";
// The Venice API: images for ImageService and text models for the Venice
// agent, which runs on the Codex CLI through Venice's Responses API.
// Tests point it to a fake server.
export const veniceBase = () =>
  process.env.CODEBIT_VENICE_API || "https://api.venice.ai/api/v1";
export const veniceKeyName = "VENICE_API_KEY";
export const veniceKeyMissing =
  "Cadastre a chave da Venice (VENICE_API_KEY) em Configurações → Agentes → Venice ou em Configurações → Secrets.";
// A model of the catalog, as Venice describes it.
export interface VeniceModel {
  id: string;
  type: string;
  model_spec: {
    name?: string;
    description?: string;
    offline?: boolean;
    uncensored?: boolean;
    traits?: string[];
    availableContextTokens?: number;
    capabilities?: Record<string, any>;
    constraints?: {
      aspectRatios?: string[];
      resolutions?: string[];
      defaultResolution?: string;
      qualities?: string[];
      widthHeightDivisor?: number;
      promptCharacterLimit?: number;
      supportsTransparentBackground?: boolean;
      maxInputImages?: number;
      combineImages?: boolean;
    };
  };
}
// Only Codebit's own messages: an API error body is never repeated whole,
// since a proxy may echo request headers in it.
async function veniceError(response: Response) {
  const body: any = await response.json().catch(() => ({}));
  const detail = String(
    (typeof body.error === "string" ? body.error : body.error?.message) ||
      body.message ||
      "",
  ).slice(0, 300);
  switch (response.status) {
    case 401:
      return "A Venice recusou a chave (401). Confira VENICE_API_KEY; alguns modelos exigem o plano Pro.";
    case 402:
      return "Saldo insuficiente na Venice (402). Adicione créditos na sua conta da Venice.";
    case 422:
      return `A Venice recusou o pedido pela política de conteúdo${detail ? `: ${detail}` : ""}.${
        typeof body.suggested_prompt === "string"
          ? ` Sugestão de prompt: ${body.suggested_prompt.slice(0, 500)}`
          : ""
      }`;
    case 429:
      return "Limite de requisições da Venice atingido (429). Tente de novo em instantes.";
    case 503:
      return "O modelo da Venice está sem capacidade agora (503). Tente de novo ou escolha outro modelo.";
  }
  return `Venice: ${detail || `HTTP ${response.status}`}${
    body.details ? ` · ${JSON.stringify(body.details).slice(0, 300)}` : ""
  }`;
}
export async function veniceFetch(
  path: string,
  options: {
    key?: string;
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    timeout?: number;
  } = {},
) {
  const timeout = AbortSignal.timeout(options.timeout ?? 30_000);
  const response = await fetch(veniceBase() + path, {
    method: options.method ?? "GET",
    headers: {
      ...(options.key ? { Authorization: `Bearer ${options.key}` } : {}),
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
      "Não foi possível falar com a API da Venice. Verifique a conexão.",
    );
  });
  if (!response.ok) throw new Error(await veniceError(response));
  return response;
}
// Image models (generation and editing). Listing needs no key.
export async function veniceImageCatalog(key?: string, signal?: AbortSignal) {
  const lists = await Promise.all(
    ["image", "inpaint"].map(async (type) => {
      const body: any = await (
        await veniceFetch(`/models?type=${type}`, { key, signal })
      ).json();
      return Array.isArray(body?.data) ? body.data : [];
    }),
  );
  return lists
    .flat()
    .filter(
      (m: any): m is VeniceModel =>
        typeof m?.id === "string" && !!m.model_spec && !m.model_spec.offline,
    );
}
// The edit model for a selected one: itself, its "-edit" twin, or the one
// Venice uses by default.
export function veniceEditModel(models: VeniceModel[], selected: string) {
  const edits = models.filter((m) => m.type === "inpaint");
  return (
    edits.find((m) => m.id === selected) ??
    edits.find((m) => m.id === `${selected}-edit`) ??
    edits.find((m) => m.id === "firered-image-edit") ??
    edits[0]
  );
}
export function veniceGenerateModel(models: VeniceModel[], selected: string) {
  const generators = models.filter((m) => m.type === "image");
  const model =
    generators.find((m) => m.id === selected) ??
    generators.find((m) => `${m.id}-edit` === selected);
  if (!model)
    throw new Error(
      `O modelo ${selected || "selecionado"} da Venice só edita imagens ou não está mais disponível. Escolha um modelo de geração da Venice.`,
    );
  return model;
}
const ratio = (value: string) => {
  const [w, h] = value.split(":").map(Number);
  return w / h;
};
// The model's aspect ratio closest to the requested size.
function nearestAspect(list: string[], size: string) {
  const [w, h] = size === "auto" ? [1, 1] : size.split("x").map(Number);
  const wanted = Math.log((w || 1) / (h || 1));
  return list
    .filter((a) => a !== "auto")
    .reduce((best, a) =>
      Math.abs(Math.log(ratio(a)) - wanted) <
      Math.abs(Math.log(ratio(best)) - wanted)
        ? a
        : best,
    );
}
// 1K up to 1536 px on the long side, 2K up to 3072, 4K beyond; the closest
// tier the model offers.
function tier(list: string[], size: string) {
  const long =
    size === "auto" ? 1024 : Math.max(...size.split("x").map(Number));
  const order = ["1K", "2K", "4K"];
  const wanted = order.indexOf(
    long <= 1536 ? "1K" : long <= 3072 ? "2K" : "4K",
  );
  return [...list].sort(
    (a, b) =>
      Math.abs(order.indexOf(a) - wanted) - Math.abs(order.indexOf(b) - wanted),
  )[0];
}
// Size, quality and background as the model accepts them. Pixel models go
// up to 1280 px on a side, in multiples of their divisor.
export function veniceImageFields(
  model: VeniceModel,
  options: ImageOptions,
  edit: boolean,
) {
  const c = model.model_spec.constraints ?? {};
  const fields: Record<string, unknown> = {};
  if (c.aspectRatios?.length)
    // An edit keeps the proportions of the image it gets, when it can.
    fields.aspect_ratio =
      edit && c.aspectRatios.includes("auto")
        ? "auto"
        : nearestAspect(c.aspectRatios, options.size);
  else if (!edit) {
    const [w, h] =
      options.size === "auto"
        ? [1024, 1024]
        : options.size.split("x").map(Number);
    const scale = Math.min(1, 1280 / Math.max(w, h));
    const step = c.widthHeightDivisor || 8;
    fields.width = Math.max(step, Math.floor((w * scale) / step) * step);
    fields.height = Math.max(step, Math.floor((h * scale) / step) * step);
  }
  if (c.resolutions?.length)
    fields.resolution = tier(c.resolutions, options.size);
  if (c.qualities?.includes(options.quality)) fields.quality = options.quality;
  if (options.background === "transparent") {
    if (!c.supportsTransparentBackground)
      throw new Error(
        `O modelo ${model.model_spec.name ?? model.id} da Venice não faz fundo transparente.`,
      );
    fields.transparent_background = true;
  }
  return fields;
}
// Text models an agent can work with: tools are a must, and end-to-end
// encrypted models refuse the Responses API. Venice's pick for code first.
export function parseVeniceTextModels(body: any): Model[] {
  if (!Array.isArray(body?.data))
    throw new Error("A Venice retornou um catálogo inválido.");
  const rank = (m: VeniceModel) => {
    const traits = m.model_spec.traits ?? [];
    return traits.includes("default_code")
      ? 0
      : traits.includes("function_calling_default")
        ? 1
        : 2;
  };
  const models = (body.data as VeniceModel[])
    .filter(
      (m) =>
        typeof m?.id === "string" &&
        m.model_spec?.capabilities?.supportsFunctionCalling &&
        !m.model_spec.capabilities.supportsE2EE &&
        !m.id.startsWith("e2ee-") &&
        !m.model_spec.offline,
    )
    .sort((a, b) => rank(a) - rank(b))
    .map((m) => {
      const effort = !!m.model_spec.capabilities?.supportsReasoningEffort;
      return {
        id: m.id,
        name:
          (m.model_spec.name || m.id) +
          (m.model_spec.uncensored ? " · sem censura" : ""),
        verified: true,
        efforts: effort ? ["low", "medium", "high"] : [],
        defaultEffort: effort ? "medium" : undefined,
        contextWindow:
          Number(m.model_spec.availableContextTokens) > 0
            ? Number(m.model_spec.availableContextTokens)
            : undefined,
        description: m.model_spec.description,
      };
    });
  if (!models.length)
    throw new Error("A Venice não retornou modelos de texto com ferramentas.");
  return models;
}
export async function veniceTextModels(key?: string, signal?: AbortSignal) {
  if (!key?.trim()) throw new Error(veniceKeyMissing);
  // Validates the key first: the catalog itself is public.
  await veniceAccount(key, signal);
  const body = await (
    await veniceFetch("/models?type=text", { key, signal })
  ).json();
  return parseVeniceTextModels(body);
}
// The key's balance; a refused key fails here.
export async function veniceAccount(key: string, signal?: AbortSignal) {
  const body: any = await (
    await veniceFetch("/api_keys/rate_limits", { key: key.trim(), signal })
  ).json();
  const balances = body?.data?.balances ?? {};
  return {
    usd: Number.isFinite(balances.USD) ? Number(balances.USD) : undefined,
    diem: Number.isFinite(balances.DIEM) ? Number(balances.DIEM) : undefined,
  };
}
