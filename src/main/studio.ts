import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import type { Store } from "./store";
import type { Runtime } from "./runtime";
import type { CryptoBox } from "./platform";
import { capture } from "./process";
import {
  refreshYoutubeAccessToken,
  uploadYoutubeVideo,
  type FetchLike,
  type QuadroConfigBundle,
  type StudioAccountSecret,
  type YoutubeUploadResult,
} from "./studio-publish";
import type { AgentId, AppEvent, Task } from "../shared/types";
import {
  initialStudioBible,
  STUDIO_FORMAT_LIST,
  STUDIO_FORMATS,
  type StudioAccount,
  type StudioCastItem,
  type StudioChannel,
  type StudioEpisode,
  type StudioEpisodeFile,
  type StudioEpisodeStatus,
  type StudioFormatId,
  type StudioPlatform,
  type StudioPublishMeta,
  type StudioRadarItem,
  type StudioSeries,
  type StudioState,
} from "../shared/studio";

const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);
const SCRIPT_EXTS = new Set([".md", ".json", ".txt", ".srt", ".vtt"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".flac"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
]);

function slugify(raw: string, fallback = "item") {
  const clean = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean || fallback;
}

function insideRoot(rootDir: string, targetPath: string): boolean {
  const rel = relative(resolve(rootDir), resolve(targetPath));
  return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
}

function fileKind(path: string): StudioEpisodeFile["kind"] {
  const ext = extname(path).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (SCRIPT_EXTS.has(ext)) return "script";
  if (AUDIO_EXTS.has(ext)) return "audio";
  return "other";
}

export type RadarSearchRunner = (
  query: string,
  maxResults: number,
) => Promise<
  {
    title: string;
    url: string;
    channelName?: string;
    durationSec?: number;
    views?: number;
    source: "youtube" | "twitch" | "manual";
  }[]
>;

async function defaultRadarSearch(
  query: string,
  maxResults: number,
): Promise<
  {
    title: string;
    url: string;
    channelName?: string;
    durationSec?: number;
    views?: number;
    source: "youtube" | "twitch" | "manual";
  }[]
> {
  const count = Math.max(1, Math.min(15, maxResults));
  const res = await capture(
    "yt-dlp",
    [
      "--flat-playlist",
      "--dump-json",
      "--no-warnings",
      `ytsearch${count}:${query}`,
    ],
    undefined,
    45_000,
  );
  if (res.code !== 0) {
    throw new Error(
      res.stderr.trim() ||
        "yt-dlp não retornou resultados. Verifique se yt-dlp está instalado no ambiente.",
    );
  }
  const items: {
    title: string;
    url: string;
    channelName?: string;
    durationSec?: number;
    views?: number;
    source: "youtube" | "twitch" | "manual";
  }[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      const id = obj.id || "";
      const url =
        obj.webpage_url ||
        obj.url ||
        (id ? `https://www.youtube.com/watch?v=${id}` : "");
      if (!url) continue;
      items.push({
        title: String(obj.title || url),
        url: /^https?:\/\//i.test(url)
          ? url
          : `https://www.youtube.com/watch?v=${url}`,
        channelName: obj.channel || obj.uploader || undefined,
        durationSec:
          typeof obj.duration === "number" ? Math.round(obj.duration) : undefined,
        views:
          typeof obj.view_count === "number" ? obj.view_count : undefined,
        source: "youtube",
      });
    } catch {
      /* Ignore malformed JSON line. */
    }
  }
  return items;
}

export class StudioService {
  readonly workspaceRoot: string;
  private radarSearch: RadarSearchRunner;
  private crypto?: CryptoBox;
  private fetchFn: FetchLike;

  constructor(
    private store: Store,
    private runtime: Runtime,
    private emit: (event: AppEvent) => void,
    options?: {
      workspaceRoot?: string;
      radarSearch?: RadarSearchRunner;
      crypto?: CryptoBox;
      fetchFn?: FetchLike;
    },
  ) {
    this.workspaceRoot = resolve(
      options?.workspaceRoot ||
        process.env.CODEBIT_STUDIO_DIR ||
        join(store.root, "studio"),
    );
    mkdirSync(this.workspaceRoot, { recursive: true });
    this.radarSearch = options?.radarSearch ?? defaultRadarSearch;
    this.crypto = options?.crypto;
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  private notify() {
    this.emit({ type: "studio-refresh" });
  }

  private requireCrypto(): CryptoBox {
    if (!this.crypto || !this.crypto.isAvailable()) {
      throw new Error(
        "Cofre criptográfico indisponível para armazenar credenciais das contas.",
      );
    }
    return this.crypto;
  }

  private readAccountSecret(accountId: string): StudioAccountSecret {
    const crypto = this.requireCrypto();
    let row: { id: string; data: string };
    try {
      row = this.store.get<{ id: string; data: string }>(
        "studio-account-secret",
        accountId,
      );
    } catch {
      throw new Error(
        "Credenciais da conta não encontradas. Reimporte a configuração do Quadro.",
      );
    }
    return JSON.parse(crypto.decrypt(row.data)) as StudioAccountSecret;
  }

  state(): StudioState {
    const channels = this.store
      .all<StudioChannel>("studio-channel")
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    const accounts = this.store
      .all<StudioAccount>("studio-account")
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    const series = this.store
      .all<StudioSeries>("studio-series")
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    const episodes = this.store
      .all<StudioEpisode>("studio-episode")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const radar = this.store
      .all<StudioRadarItem>("studio-radar")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      workspaceRoot: this.workspaceRoot,
      channels,
      accounts,
      series,
      episodes,
      radar,
      formats: STUDIO_FORMAT_LIST,
    };
  }

  saveChannel(input: {
    id?: string;
    name: string;
    handle?: string;
    language?: string;
    color?: string;
    rules?: string;
    scheduleHint?: string;
    accounts?: Partial<Record<StudioPlatform, string>>;
  }): StudioChannel {
    const now = new Date().toISOString();
    const existing = input.id
      ? this.store.all<StudioChannel>("studio-channel").find((c) => c.id === input.id)
      : undefined;
    const channel: StudioChannel = {
      id: existing?.id ?? randomUUID(),
      name: input.name.trim(),
      handle: input.handle?.trim() || undefined,
      language: input.language?.trim() || existing?.language || "pt-BR",
      color: input.color?.trim() || existing?.color || "#64ce8e",
      rules: input.rules?.trim() || undefined,
      scheduleHint: input.scheduleHint?.trim() || undefined,
      accounts: input.accounts ?? existing?.accounts,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.put("studio-channel", channel);
    this.notify();
    return channel;
  }

  importQuadroConfig(bundle: QuadroConfigBundle): {
    channelsImported: number;
    accountsImported: number;
    linkedChannels: number;
  } {
    if (!bundle || bundle.version !== 1) {
      throw new Error(
        "Arquivo de configuração do Quadro inválido (versão não suportada).",
      );
    }
    if (!Array.isArray(bundle.channels) || !Array.isArray(bundle.accounts)) {
      throw new Error("Arquivo de configuração do Quadro incompleto.");
    }
    const crypto = this.requireCrypto();
    const now = new Date().toISOString();

    let accountsImported = 0;
    for (const acc of bundle.accounts) {
      if (!acc?.id || !acc?.platform || !acc?.name || !acc?.secret) continue;
      const existing = this.store
        .all<StudioAccount>("studio-account")
        .find((a) => a.id === acc.id);
      const record: StudioAccount = {
        id: acc.id,
        platform: acc.platform,
        name: acc.name.trim(),
        channelExternalId: acc.channelExternalId?.trim() || undefined,
        originName: acc.originName?.trim() || undefined,
        tokenExpired: false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      this.store.put("studio-account", record);
      this.store.put("studio-account-secret", {
        id: acc.id,
        data: crypto.encrypt(JSON.stringify(acc.secret)),
      });
      accountsImported++;
    }

    let channelsImported = 0;
    let linkedChannels = 0;
    const allAccounts = this.store.all<StudioAccount>("studio-account");
    for (const ch of bundle.channels) {
      if (!ch?.name?.trim()) continue;
      const existing = this.store
        .all<StudioChannel>("studio-channel")
        .find(
          (c) =>
            (ch.id && c.id === ch.id) ||
            c.name.toLowerCase() === ch.name.trim().toLowerCase(),
        );
      const accounts: Partial<Record<StudioPlatform, string>> = {
        ...(existing?.accounts ?? {}),
      };
      if (ch.accounts) {
        for (const plat of ["youtube", "instagram", "tiktok"] as const) {
          const aid = ch.accounts[plat];
          if (aid && allAccounts.some((a) => a.id === aid)) {
            accounts[plat] = aid;
          }
        }
      }
      if (!accounts.youtube) {
        const match = allAccounts.find(
          (a) =>
            a.platform === "youtube" &&
            a.name.toLowerCase() === ch.name.trim().toLowerCase(),
        );
        if (match) accounts.youtube = match.id;
      }
      const hasLinks = Object.keys(accounts).length > 0;
      if (hasLinks) linkedChannels++;

      const record: StudioChannel = {
        id: existing?.id ?? (ch.id?.trim() || randomUUID()),
        name: ch.name.trim(),
        handle: ch.handle?.trim() || existing?.handle || undefined,
        language: ch.language?.trim() || existing?.language || "pt-BR",
        color: ch.color?.trim() || existing?.color || "#64ce8e",
        rules: ch.rules?.trim() || existing?.rules || undefined,
        scheduleHint:
          ch.scheduleHint?.trim() || existing?.scheduleHint || undefined,
        accounts: hasLinks ? accounts : undefined,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      this.store.put("studio-channel", record);
      channelsImported++;
    }

    this.notify();
    return { channelsImported, accountsImported, linkedChannels };
  }

  removeAccount(accountId: string) {
    this.store.delete("studio-account", accountId);
    this.store.delete("studio-account-secret", accountId);
    const now = new Date().toISOString();
    for (const ch of this.store.all<StudioChannel>("studio-channel")) {
      if (!ch.accounts) continue;
      let changed = false;
      const nextAccounts: Partial<Record<StudioPlatform, string>> = {
        ...ch.accounts,
      };
      for (const plat of ["youtube", "instagram", "tiktok"] as const) {
        if (nextAccounts[plat] === accountId) {
          delete nextAccounts[plat];
          changed = true;
        }
      }
      if (changed) {
        this.store.put("studio-channel", {
          ...ch,
          accounts: Object.keys(nextAccounts).length ? nextAccounts : undefined,
          updatedAt: now,
        });
      }
    }
    this.notify();
  }

  async testAccount(
    accountId: string,
  ): Promise<{ ok: true; account: StudioAccount }> {
    const account = this.store.get<StudioAccount>("studio-account", accountId);
    const secret = this.readAccountSecret(accountId);
    const now = new Date().toISOString();
    if (secret.platform === "youtube") {
      try {
        await refreshYoutubeAccessToken(secret, this.fetchFn);
      } catch (err: any) {
        if (err?.tokenExpired) {
          this.store.put("studio-account", {
            ...account,
            tokenExpired: true,
            lastCheckedAt: now,
            updatedAt: now,
          });
          this.notify();
        }
        throw err;
      }
    } else if (secret.platform === "instagram") {
      if (!secret.accessToken || !secret.igUserId) {
        throw new Error("Credenciais do Instagram incompletas.");
      }
    } else if (secret.platform === "tiktok") {
      if (!secret.refreshToken && !secret.accessToken) {
        throw new Error("Credenciais do TikTok incompletas.");
      }
    }
    const updated: StudioAccount = {
      ...account,
      tokenExpired: false,
      lastCheckedAt: now,
      updatedAt: now,
    };
    this.store.put("studio-account", updated);
    this.notify();
    return { ok: true, account: updated };
  }

  async publishEpisode(
    episodeId: string,
    opts?: {
      accountId?: string;
      scheduledAt?: string;
      visibility?: "public" | "unlisted" | "private";
      containsSyntheticMedia?: boolean;
    },
  ): Promise<{ result: YoutubeUploadResult; episode: StudioEpisode }> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    const series = this.store.get<StudioSeries>("studio-series", ep.seriesId);
    const channel = this.store.get<StudioChannel>("studio-channel", ep.channelId);

    const accountId = opts?.accountId || channel.accounts?.youtube;
    if (!accountId) {
      throw new Error(
        "Nenhuma conta do YouTube vinculada a este canal. Importe a configuração do Quadro ou selecione uma conta.",
      );
    }
    const account = this.store.get<StudioAccount>("studio-account", accountId);
    const secret = this.readAccountSecret(accountId);
    if (secret.platform !== "youtube") {
      throw new Error(
        "O envio automático direto suporta contas do YouTube. Selecione uma conta do YouTube.",
      );
    }

    const videoRel = ep.publish?.videoFile || ep.videoFile;
    if (!videoRel) {
      throw new Error(
        "Nenhum arquivo de vídeo selecionado para este episódio.",
      );
    }
    const videoPath = this.resolveMediaFile(ep.id, videoRel);
    const thumbRel = ep.publish?.thumbnailFile || ep.coverFile;
    let thumbnailPath: string | undefined;
    if (thumbRel) {
      try {
        thumbnailPath = this.resolveMediaFile(ep.id, thumbRel);
      } catch {
        thumbnailPath = undefined;
      }
    }

    const format = STUDIO_FORMATS[series.format] ?? STUDIO_FORMATS.pixel;
    const scheduledAt =
      opts?.scheduledAt !== undefined ? opts.scheduledAt : ep.publish?.scheduledAt;
    const visibility = opts?.visibility || ep.publish?.visibility || "private";

    let result: YoutubeUploadResult;
    try {
      result = await uploadYoutubeVideo(
        {
          secret,
          videoPath,
          thumbnailPath,
          title: ep.publish?.title || ep.title,
          description: ep.publish?.description || "",
          tags: ep.publish?.tags || [],
          categoryId: format.category,
          defaultLanguage: channel.language || "pt-BR",
          scheduledAt: scheduledAt?.trim() || undefined,
          visibility,
          containsSyntheticMedia: opts?.containsSyntheticMedia,
        },
        this.fetchFn,
      );
    } catch (err: any) {
      if (err?.tokenExpired) {
        const now = new Date().toISOString();
        this.store.put("studio-account", {
          ...account,
          tokenExpired: true,
          lastCheckedAt: now,
          updatedAt: now,
        });
        this.notify();
      }
      throw err;
    }

    const now = new Date().toISOString();
    this.store.put("studio-account", {
      ...account,
      tokenExpired: false,
      lastCheckedAt: now,
      updatedAt: now,
    });

    const nextStatus: StudioEpisodeStatus = result.scheduledAt
      ? "agendado"
      : "publicado";
    const updatedEp = await this.updateEpisode(ep.id, {
      status: nextStatus,
      publish: {
        title: ep.publish?.title || ep.title,
        description: ep.publish?.description || "",
        tags: ep.publish?.tags || [],
        platforms: ep.publish?.platforms?.length
          ? ep.publish.platforms
          : ["youtube"],
        visibility,
        videoFile: videoRel,
        thumbnailFile: thumbRel,
        scheduledAt: result.scheduledAt || ep.publish?.scheduledAt,
        status: nextStatus,
        publishedUrl: result.url,
      },
    });
    return { result, episode: updatedEp };
  }

  private async deleteLinkedTasks(match: (t: Task) => boolean) {
    const targets = this.store.all<Task>("task").filter(match);
    for (const t of targets) {
      try {
        await this.runtime.interrupt(t.id).catch(() => {});
        await this.runtime.deleteTask(t.id, false);
      } catch {
        // Task may already be gone.
      }
    }
  }

  async deleteChannel(channelId: string) {
    const series = this.store
      .all<StudioSeries>("studio-series")
      .filter((s) => s.channelId === channelId);
    for (const s of series) await this.deleteSeries(s.id);
    for (const r of this.store
      .all<StudioRadarItem>("studio-radar")
      .filter((r) => r.channelId === channelId)) {
      this.store.delete("studio-radar", r.id);
    }
    await this.deleteLinkedTasks((t) => t.studio?.channelId === channelId);
    this.store.delete("studio-channel", channelId);
    this.notify();
  }

  async saveSeries(input: {
    id?: string;
    channelId: string;
    name: string;
    description?: string;
    format: StudioFormatId;
    continuity?: "avulso" | "continuo";
    folder?: string;
    bible?: string;
    defaultEdicaoAgent?: AgentId;
    defaultAssetsAgent?: AgentId;
  }): Promise<StudioSeries> {
    const channel = this.store.get<StudioChannel>("studio-channel", input.channelId);
    const now = new Date().toISOString();
    const existing = input.id
      ? this.store.all<StudioSeries>("studio-series").find((s) => s.id === input.id)
      : undefined;
    const folder = resolve(
      input.folder?.trim() ||
        existing?.folder ||
        join(this.workspaceRoot, slugify(channel.name, "canal"), slugify(input.name, "serie")),
    );
    await mkdir(join(folder, "episodios"), { recursive: true });
    await mkdir(join(folder, "elenco"), { recursive: true });
    await mkdir(join(folder, "estilo"), { recursive: true });

    const bible =
      input.bible !== undefined
        ? input.bible
        : existing?.bible ||
          initialStudioBible(input.name.trim(), input.format, channel.language);

    const series: StudioSeries = {
      id: existing?.id ?? randomUUID(),
      channelId: channel.id,
      name: input.name.trim(),
      description: input.description?.trim() || undefined,
      format: STUDIO_FORMATS[input.format] ? input.format : "pixel",
      continuity: input.continuity ?? existing?.continuity ?? "avulso",
      folder,
      bible,
      cast: existing?.cast ?? [],
      defaultEdicaoAgent: input.defaultEdicaoAgent ?? existing?.defaultEdicaoAgent,
      defaultAssetsAgent: input.defaultAssetsAgent ?? existing?.defaultAssetsAgent,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await writeFile(join(folder, "BIBLIA.md"), series.bible, "utf8");
    this.store.put("studio-series", series);
    this.notify();
    return series;
  }

  async deleteSeries(seriesId: string) {
    const eps = this.store
      .all<StudioEpisode>("studio-episode")
      .filter((e) => e.seriesId === seriesId);
    for (const ep of eps) await this.deleteEpisode(ep.id);
    for (const r of this.store
      .all<StudioRadarItem>("studio-radar")
      .filter((r) => r.seriesId === seriesId)) {
      this.store.delete("studio-radar", r.id);
    }
    await this.deleteLinkedTasks((t) => t.studio?.seriesId === seriesId);
    this.store.delete("studio-series", seriesId);
    this.notify();
  }

  async saveBible(seriesId: string, bible: string): Promise<StudioSeries> {
    const series = this.store.get<StudioSeries>("studio-series", seriesId);
    const updated: StudioSeries = {
      ...series,
      bible,
      updatedAt: new Date().toISOString(),
    };
    await mkdir(series.folder, { recursive: true });
    await writeFile(join(series.folder, "BIBLIA.md"), bible, "utf8");
    this.store.put("studio-series", updated);
    this.notify();
    return updated;
  }

  async approveCast(input: {
    seriesId: string;
    name: string;
    kind: "character" | "style";
    sourcePath: string;
    episodeId?: string;
    note?: string;
  }): Promise<StudioSeries> {
    const series = this.store.get<StudioSeries>("studio-series", input.seriesId);
    let src = input.sourcePath.trim();
    if (!isAbsolute(src) && input.episodeId) {
      const ep = this.store.get<StudioEpisode>("studio-episode", input.episodeId);
      src = resolve(ep.folder, src);
    } else {
      src = resolve(src);
    }
    const info = await stat(src).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Arquivo de imagem não encontrado: ${input.sourcePath}`);
    }
    const ext = extname(src).toLowerCase() || ".png";
    if (!IMAGE_EXTS.has(ext)) {
      throw new Error("Apenas imagens (PNG, JPG, WebP, GIF) podem ser aprovadas para o Elenco/Estilo.");
    }
    const subDir =
      input.kind === "style"
        ? join(series.folder, "estilo")
        : join(series.folder, "elenco", slugify(input.name, "personagem"));
    await mkdir(subDir, { recursive: true });
    const fileName = `${slugify(input.name, "ref")}-${Date.now().toString(36)}${ext}`;
    const dest = join(subDir, fileName);
    await copyFile(src, dest);

    const item: StudioCastItem = {
      id: randomUUID(),
      name: input.name.trim(),
      kind: input.kind,
      file: relative(series.folder, dest).replace(/\\/g, "/"),
      note: input.note?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    const updated: StudioSeries = {
      ...series,
      cast: [...series.cast, item],
      updatedAt: new Date().toISOString(),
    };
    this.store.put("studio-series", updated);
    this.notify();
    return updated;
  }

  removeCast(seriesId: string, castId: string): StudioSeries {
    const series = this.store.get<StudioSeries>("studio-series", seriesId);
    const updated: StudioSeries = {
      ...series,
      cast: series.cast.filter((c) => c.id !== castId),
      updatedAt: new Date().toISOString(),
    };
    this.store.put("studio-series", updated);
    this.notify();
    return updated;
  }

  async createEpisode(input: {
    seriesId: string;
    title: string;
    number?: number;
    liveUrl?: string;
    notes?: string;
    status?: StudioEpisodeStatus;
  }): Promise<StudioEpisode> {
    const series = this.store.get<StudioSeries>("studio-series", input.seriesId);
    const existing = this.store
      .all<StudioEpisode>("studio-episode")
      .filter((e) => e.seriesId === series.id);
    const nextNumber =
      input.number ??
      existing.reduce((max, e) => Math.max(max, e.number), 0) + 1;
    const title = input.title.trim() || `Episódio #${nextNumber}`;
    const numPad = String(nextNumber).padStart(2, "0");
    const folder = resolve(
      join(series.folder, "episodios", `ep${numPad}-${slugify(title, "ep")}`),
    );
    await mkdir(folder, { recursive: true });
    const now = new Date().toISOString();
    const episode: StudioEpisode = {
      id: randomUUID(),
      channelId: series.channelId,
      seriesId: series.id,
      number: nextNumber,
      title,
      folder,
      status: input.status ?? "roteiro",
      stage: 0,
      activeRole: "edicao",
      liveUrl: input.liveUrl?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      publish: {
        title,
        description: "",
        tags: [],
        platforms: ["youtube"],
        visibility: "public",
        status: "rascunho",
      },
      createdAt: now,
      updatedAt: now,
    };
    this.store.put("studio-episode", episode);
    this.notify();
    return episode;
  }

  async updateEpisode(
    episodeId: string,
    patch: Partial<{
      title: string;
      status: StudioEpisodeStatus;
      stage: number;
      activeRole: "edicao" | "assets";
      videoFile: string;
      coverFile: string;
      liveUrl: string;
      notes: string;
      publish: StudioPublishMeta;
    }>,
  ): Promise<StudioEpisode> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    if (patch.stage !== undefined) {
      const series = this.store.get<StudioSeries>("studio-series", ep.seriesId);
      const format = STUDIO_FORMATS[series.format] ?? STUDIO_FORMATS.pixel;
      const maxStage = Math.max(0, format.stages.length - 1);
      if (
        !Number.isInteger(patch.stage) ||
        patch.stage < 0 ||
        patch.stage > maxStage
      ) {
        throw new Error(
          `Etapa inválida para o formato ${format.name} (permitido: 0 a ${maxStage}).`,
        );
      }
    }
    const updated: StudioEpisode = {
      ...ep,
      ...patch,
      publish: patch.publish
        ? { ...ep.publish, ...patch.publish }
        : ep.publish,
      updatedAt: new Date().toISOString(),
    };
    if (patch.publish && existsSync(ep.folder)) {
      const series = this.store.get<StudioSeries>("studio-series", ep.seriesId);
      const format = STUDIO_FORMATS[series.format] ?? STUDIO_FORMATS.pixel;
      const channel = this.store.get<StudioChannel>("studio-channel", ep.channelId);
      await writeFile(
        join(ep.folder, "publicacao.json"),
        JSON.stringify(
          {
            title: updated.publish?.title || updated.title,
            description: updated.publish?.description || "",
            tags: updated.publish?.tags || [],
            platforms: updated.publish?.platforms || ["youtube"],
            scheduledAt: updated.publish?.scheduledAt || null,
            visibility: updated.publish?.visibility || "public",
            status: updated.publish?.status || "rascunho",
            categoryId: format.category,
            defaultLanguage: channel.language,
            video: updated.publish?.videoFile || updated.videoFile || "",
            thumbnail: updated.publish?.thumbnailFile || updated.coverFile || "",
          },
          null,
          2,
        ),
        "utf8",
      ).catch(() => {});
    }
    this.store.put("studio-episode", updated);
    this.notify();
    return updated;
  }

  async deleteEpisode(episodeId: string) {
    const ep = this.store
      .all<StudioEpisode>("studio-episode")
      .find((e) => e.id === episodeId);
    const linkedIds = new Set(
      [ep?.edicaoTaskId, ep?.assetsTaskId].filter(
        (v): v is string => typeof v === "string" && !!v,
      ),
    );
    await this.deleteLinkedTasks(
      (t) => linkedIds.has(t.id) || t.studio?.episodeId === episodeId,
    );
    for (const r of this.store
      .all<StudioRadarItem>("studio-radar")
      .filter((r) => r.episodeId === episodeId)) {
      const next: StudioRadarItem = { ...r };
      delete next.episodeId;
      this.store.put("studio-radar", next);
    }
    this.store.delete("studio-episode", episodeId);
    this.notify();
  }

  async episodeFiles(episodeId: string): Promise<StudioEpisodeFile[]> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    const out: StudioEpisodeFile[] = [];
    async function walk(dir: string, depth: number) {
      if (depth > 3 || out.length >= 250) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (out.length >= 250) break;
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
            await walk(join(dir, entry.name), depth + 1);
          }
          continue;
        }
        const full = join(dir, entry.name);
        const info = await stat(full).catch(() => null);
        if (!info?.isFile()) continue;
        out.push({
          name: entry.name,
          relPath: relative(ep.folder, full).replace(/\\/g, "/"),
          kind: fileKind(full),
          size: info.size,
          mtimeMs: info.mtimeMs,
        });
      }
    }
    await walk(ep.folder, 0);
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);

    // Auto-populate detected final video & cover if not manually pinned yet.
    const firstVideo = out.find((f) => f.kind === "video")?.relPath;
    const firstCover = out.find(
      (f) => f.kind === "image" && /capa|thumb|cover/i.test(f.name),
    )?.relPath ?? out.find((f) => f.kind === "image")?.relPath;

    let changed = false;
    const next = { ...ep };
    if (!next.videoFile && firstVideo) {
      next.videoFile = firstVideo;
      changed = true;
    }
    if (!next.coverFile && firstCover) {
      next.coverFile = firstCover;
      changed = true;
    }
    if (changed) {
      this.store.put("studio-episode", next);
      this.notify();
    }
    return out;
  }

  resolveMediaFile(episodeId: string, relPath: string): string {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    const clean = relPath.trim();
    if (!clean) throw new Error("Arquivo não informado.");
    const full = resolve(ep.folder, clean);
    if (!insideRoot(ep.folder, full)) {
      throw new Error("Acesso negado fora da pasta do episódio.");
    }
    if (!existsSync(full)) {
      throw new Error("Arquivo de mídia não encontrado.");
    }
    return full;
  }

  resolveSeriesMediaFile(seriesId: string, relPath: string): string {
    const series = this.store.get<StudioSeries>("studio-series", seriesId);
    const clean = relPath.trim();
    if (!clean) throw new Error("Arquivo não informado.");
    const full = resolve(series.folder, clean);
    if (!insideRoot(series.folder, full)) {
      throw new Error("Acesso negado fora da pasta da série.");
    }
    if (!existsSync(full)) {
      throw new Error("Arquivo da série não encontrado.");
    }
    return full;
  }

  private pickAgent(preferred?: AgentId, fallbackOrder: AgentId[] = ["claude", "codex", "antigravity"]): AgentId {
    if (preferred && this.runtime.agents.some((a) => a.id === preferred && a.selected)) {
      return preferred;
    }
    for (const id of fallbackOrder) {
      if (this.runtime.agents.some((a) => a.id === id && a.selected)) {
        return id;
      }
    }
    return preferred ?? fallbackOrder[0];
  }

  buildEpisodeContext(
    episode: StudioEpisode,
    role: "edicao" | "assets",
  ): string {
    const series = this.store.get<StudioSeries>("studio-series", episode.seriesId);
    const channel = this.store.get<StudioChannel>("studio-channel", episode.channelId);
    const format = STUDIO_FORMATS[series.format] ?? STUDIO_FORMATS.pixel;
    const castLines = series.cast.map(
      (c) =>
        `- [${c.kind === "style" ? "Estilo" : "Elenco"}] ${c.name}: ${join(series.folder, c.file)}${c.note ? ` (${c.note})` : ""}`,
    );

    const roleGuide =
      role === "assets"
        ? [
            "Seu papel nesta conversa é **🎨 Assets**.",
            "- Gere e refine artes, sprites, personagens, fundos, keyframes e capas usando o MCP `codebit_images` (respeitando o modelo configurado na tarefa, normalmente GPT Image).",
            "- Salve os arquivos finais diretamente na pasta do episódio (`" + episode.folder + "`) com nomes claros para que o agente de Edição e o usuário possam aprovar para o Elenco/Estilo.",
          ]
        : [
            "Seu papel nesta conversa é **🎬 Edição**.",
            "- Conduza roteiro, direção, áudio/TTS, montagem FFmpeg/Python, render final e `publicacao.json` na pasta do episódio (`" + episode.folder + "`).",
            "- Quando precisar de artes ou sprites, gere com `codebit_images` ou peça ao usuário / sub-sessão de Assets; use `codebit_browser` se precisar pesquisar referências ou abrir YouTube Studio / Higgsfield.",
          ];

    return [
      "<contexto-da-serie>",
      `Canal: ${channel.name}${channel.handle ? ` (${channel.handle})` : ""} · Idioma: ${channel.language}`,
      channel.rules ? `Regras do canal:\n${channel.rules}` : "",
      `Série: ${series.name} · Formato: ${format.icon} ${format.name} (${format.aspect})`,
      `Continuidade: ${series.continuity === "continuo" ? "Contínua" : "Episódios avulsos fechados"}`,
      `Etapas do formato: ${format.stages.join(" → ")}`,
      format.guidelines.length
        ? `Diretrizes do formato:\n${format.guidelines.map((g) => `- ${g}`).join("\n")}`
        : "",
      `Episódio: #${episode.number} — ${episode.title}`,
      `Pasta da série: ${series.folder}`,
      `Pasta do episódio: ${episode.folder}`,
      episode.liveUrl ? `Fonte / Live: ${episode.liveUrl}` : "",
      episode.notes ? `Notas do episódio: ${episode.notes}` : "",
      castLines.length ? `Elenco e Estilo aprovados:\n${castLines.join("\n")}` : "",
      series.bible.trim() ? `Bíblia da série:\n${series.bible.trim()}` : "",
      "",
      ...roleGuide,
      "</contexto-da-serie>",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  async openEpisodeChat(
    episodeId: string,
    role: "edicao" | "assets",
    opts?: { agent?: AgentId; prompt?: string; sendNow?: boolean; orchestrator?: boolean },
  ): Promise<{ task: Task; episode: StudioEpisode; created: boolean }> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    const series = this.store.get<StudioSeries>("studio-series", ep.seriesId);
    await mkdir(ep.folder, { recursive: true });

    const existingTaskId = role === "edicao" ? ep.edicaoTaskId : ep.assetsTaskId;
    let task: Task | undefined;
    if (existingTaskId) {
      try {
        task = this.runtime.task(existingTaskId);
      } catch {
        task = undefined;
      }
    }

    let created = false;
    if (!task) {
      const chosenAgent = this.pickAgent(
        opts?.agent ??
          (role === "edicao" ? series.defaultEdicaoAgent : series.defaultAssetsAgent),
        role === "edicao"
          ? ["claude", "codex", "antigravity"]
          : ["codex", "claude", "antigravity"],
      );
      const roleTag = role === "edicao" ? "Edição" : "Assets";
      task = await this.runtime.createTask({
        title: `#${String(ep.number).padStart(2, "0")} ${ep.title} · ${roleTag}`,
        agent: chosenAgent,
        cwd: ep.folder,
        mode: "bypass",
        orchestrator: opts?.orchestrator,
        studio: {
          channelId: ep.channelId,
          seriesId: ep.seriesId,
          episodeId: ep.id,
          role,
        },
      });
      created = true;
    }

    const updatedEp: StudioEpisode = {
      ...ep,
      activeRole: role,
      ...(role === "edicao" ? { edicaoTaskId: task.id } : { assetsTaskId: task.id }),
      updatedAt: new Date().toISOString(),
    };
    this.store.put("studio-episode", updatedEp);
    this.notify();

    if (opts?.sendNow && opts.prompt?.trim()) {
      const prefix = created ? `${this.buildEpisodeContext(updatedEp, role)}\n\n` : "";
      await this.runtime.send(task.id, `${prefix}${opts.prompt.trim()}`);
    } else if (created && opts?.prompt?.trim()) {
      this.runtime.entry(
        task.id,
        "activity",
        `Estúdio de Vídeo · contexto carregado para ${series.name} #${ep.number} (${role === "edicao" ? "Edição" : "Assets"})`,
      );
    }

    return { task: this.runtime.task(task.id), episode: updatedEp, created };
  }

  buildPilotMission(episode: StudioEpisode, orientation?: string): string {
    const series = this.store.get<StudioSeries>("studio-series", episode.seriesId);
    const channel = this.store.get<StudioChannel>("studio-channel", episode.channelId);
    const format = STUDIO_FORMATS[series.format] ?? STUDIO_FORMATS.pixel;
    const previous = this.store
      .all<StudioEpisode>("studio-episode")
      .filter((e) => e.seriesId === series.id && e.id !== episode.id)
      .sort((a, b) => a.number - b.number)
      .map((e) => `- #${e.number} ${e.title} [${e.status}]${e.videoFile ? ` (${e.videoFile})` : ""}`);

    const context = this.buildEpisodeContext(episode, "edicao");
    if (format.id === "cortes") {
      return [
        context,
        "",
        `[PILOTO AUTOMÁTICO · CORTES DE LIVE]`,
        `Processe a live **#${episode.number} — ${episode.title}** do começo ao fim, sem pausar para perguntas.`,
        episode.liveUrl ? `URL da live: ${episode.liveUrl}` : "",
        orientation?.trim() ? `Orientação extra: ${orientation.trim()}` : "",
        "",
        "## Passo a passo",
        "1. Baixe a live com `yt-dlp` (use `$CODEBIT_SCRATCH` para brutos pesados quando em VM efêmera) e gere transcrição com Whisper.",
        "2. Garimpe os melhores momentos e documente em `momentos.md`, conferindo quadros antes de redigir os ganchos.",
        "3. Renderize os Shorts verticais 1080×1920 em `out/` e escreva `out/shorts.json` e `publicacao.json` com títulos limpos, descrições com crédito do streamer e tags.",
        "4. Não publique automaticamente — o usuário revisa e agenda no Estúdio de Vídeo.",
      ]
        .filter(Boolean)
        .join("\n");
    }

    return [
      context,
      "",
      `[PILOTO AUTOMÁTICO · ESTÚDIO DE VÍDEO]`,
      `Produza o episódio **#${episode.number} — ${episode.title}** da série **${series.name}** (canal ${channel.name}) do início até o vídeo final e a capa, de forma autônoma.`,
      orientation?.trim()
        ? `Orientação do usuário: ${orientation.trim()}`
        : format.noOrientationHint ||
          "Sem orientação extra: siga a Bíblia da série e entregue um episódio completo e fechado.",
      "",
      "## Episódios anteriores da série",
      previous.length ? previous.join("\n") : "(nenhum episódio anterior registrado)",
      "",
      "## Fluxo de execução",
      `1. **Roteiro:** escreva \`roteiro.md\` na pasta do episódio (\`${episode.folder}\`) definindo gancho inicial, ritmo, cenas e mapa de trilha.`,
      "2. **Assets / Elenco:** gere as artes necessárias via `codebit_images` (reaproveitando os masters aprovados listados no contexto quando aplicável).",
      "3. **Áudio, Render e Capa:** monte áudio/trilha, renderize o vídeo final no formato da série (`" + format.aspect + "`) e gere a capa.",
      "4. **Auditoria visual e técnica:** confira frames do vídeo final, duração, ausência de tela preta inicial e áudio cheio nos primeiros 3 segundos.",
      `5. **Pacote de publicação:** grave \`publicacao.json\` na pasta do episódio com title, description, tags, categoryId "${format.category}", defaultLanguage "${channel.language}", video e thumbnail. Não publique automaticamente.`,
    ].join("\n");
  }

  async startPilot(
    episodeId: string,
    opts?: { orientation?: string; agent?: AgentId },
  ): Promise<{ task: Task; episode: StudioEpisode }> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    const mission = this.buildPilotMission(ep, opts?.orientation);
    const { task, episode } = await this.openEpisodeChat(episodeId, "edicao", {
      agent: opts?.agent,
      orchestrator: true,
    });
    const now = new Date().toISOString();
    const updated: StudioEpisode = {
      ...episode,
      status: "producao",
      pilot: {
        active: true,
        startedAt: now,
        lastUpdatedAt: now,
        orientation: opts?.orientation?.trim() || undefined,
      },
      updatedAt: now,
    };
    this.store.put("studio-episode", updated);
    this.notify();
    await this.runtime.send(task.id, mission);
    return { task: this.runtime.task(task.id), episode: updated };
  }

  async stopPilot(episodeId: string): Promise<StudioEpisode> {
    const ep = this.store.get<StudioEpisode>("studio-episode", episodeId);
    if (ep.edicaoTaskId) {
      await this.runtime.interrupt(ep.edicaoTaskId).catch(() => {});
    }
    const updated: StudioEpisode = {
      ...ep,
      pilot: {
        ...ep.pilot,
        active: false,
        lastUpdatedAt: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    };
    this.store.put("studio-episode", updated);
    this.notify();
    return updated;
  }

  addRadar(input: {
    channelId?: string;
    seriesId?: string;
    title: string;
    url: string;
    source?: "youtube" | "twitch" | "manual";
    channelName?: string;
    durationSec?: number;
    views?: number;
    score?: number;
    notes?: string;
  }): StudioRadarItem {
    const item: StudioRadarItem = {
      id: randomUUID(),
      channelId: input.channelId || undefined,
      seriesId: input.seriesId || undefined,
      title: input.title.trim(),
      url: input.url.trim(),
      source: input.source ?? "youtube",
      channelName: input.channelName?.trim() || undefined,
      durationSec: input.durationSec,
      views: input.views,
      score: input.score,
      status: "novo",
      notes: input.notes?.trim() || undefined,
      createdAt: new Date().toISOString(),
    };
    this.store.put("studio-radar", item);
    this.notify();
    return item;
  }

  updateRadar(
    radarId: string,
    patch: Partial<{
      status: StudioRadarItem["status"];
      score: number;
      notes: string;
      seriesId: string;
      channelId: string;
    }>,
  ): StudioRadarItem {
    const cur = this.store.get<StudioRadarItem>("studio-radar", radarId);
    const updated: StudioRadarItem = { ...cur, ...patch };
    this.store.put("studio-radar", updated);
    this.notify();
    return updated;
  }

  removeRadar(radarId: string) {
    this.store.delete("studio-radar", radarId);
    this.notify();
  }

  async searchAndSaveRadar(input: {
    query: string;
    maxResults?: number;
    channelId?: string;
    seriesId?: string;
  }): Promise<StudioRadarItem[]> {
    const found = await this.radarSearch(input.query, input.maxResults ?? 6);
    const existingUrls = new Set(
      this.store.all<StudioRadarItem>("studio-radar").map((r) => r.url),
    );
    const created: StudioRadarItem[] = [];
    for (const row of found) {
      if (existingUrls.has(row.url)) continue;
      existingUrls.add(row.url);
      created.push(
        this.addRadar({
          ...row,
          channelId: input.channelId,
          seriesId: input.seriesId,
        }),
      );
    }
    return created;
  }

  async convertRadarToEpisode(
    radarId: string,
    seriesId: string,
  ): Promise<{ episode: StudioEpisode; radar: StudioRadarItem }> {
    const item = this.store.get<StudioRadarItem>("studio-radar", radarId);
    const episode = await this.createEpisode({
      seriesId,
      title: item.title,
      liveUrl: item.url,
      notes: item.notes,
    });
    const radar = this.updateRadar(radarId, {
      status: "adaptado",
      seriesId,
      channelId: episode.channelId,
    });
    const linkedRadar: StudioRadarItem = { ...radar, episodeId: episode.id };
    this.store.put("studio-radar", linkedRadar);
    this.notify();
    return { episode, radar: linkedRadar };
  }

  async importWorkspace(rootPath: string): Promise<{
    channelsImported: number;
    seriesImported: number;
    episodesImported: number;
  }> {
    const root = resolve(rootPath);
    const info = await stat(root).catch(() => null);
    if (!info?.isDirectory()) {
      throw new Error(`Pasta de workspace não encontrada: ${root}`);
    }
    let channelsImported = 0;
    let seriesImported = 0;
    let episodesImported = 0;

    // Ensure at least one default channel exists for imported series without explicit channel metadata.
    const findOrCreateChannel = (name: string, language = "pt-BR", color = "#64ce8e") => {
      const needle = name.trim().toLowerCase();
      const existing = this.store
        .all<StudioChannel>("studio-channel")
        .find(
          (c) =>
            c.name.toLowerCase() === needle ||
            c.id.toLowerCase() === needle ||
            c.handle?.replace(/^@/, "").toLowerCase() === needle,
        );
      if (existing) return existing;
      channelsImported++;
      return this.saveChannel({ name, language, color });
    };

    const resolveImportedEpisodeFolder = (
      seriesDir: string,
      entryName: string,
      rawPasta: unknown,
      fallbackNum: number,
    ): string => {
      if (typeof rawPasta === "string" && rawPasta.trim()) {
        const posix = rawPasta.trim().replace(/\\/g, "/");
        // Remap Windows absolute Quadro paths (e.g. "D:/Video Works/<series>/ep001") onto the current root.
        const winMatch = new RegExp(
          `^[A-Za-z]:/(?:[^/]+/)*${entryName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(.+)$`,
          "i",
        ).exec(posix);
        if (winMatch) {
          return resolve(seriesDir, winMatch[1]);
        }
        if (/^[A-Za-z]:\//.test(posix)) {
          return resolve(seriesDir, posix.split("/").pop() || `ep${String(fallbackNum).padStart(2, "0")}`);
        }
        return resolve(seriesDir, posix);
      }
      return join(seriesDir, "episodios", `ep${String(fallbackNum).padStart(2, "0")}`);
    };

    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "app-estudio") {
        continue;
      }
      const dir = join(root, entry.name);
      const quadroMetaPath = join(dir, ".quadro", "serie.json");
      const quadroBiblePath = join(dir, ".quadro", "BIBLIA.md");
      const rootBiblePath = join(dir, "BIBLIA.md");
      const biblePath = existsSync(quadroBiblePath)
        ? quadroBiblePath
        : rootBiblePath;
      if (!existsSync(quadroMetaPath) && !existsSync(biblePath)) continue;

      let meta: any = {};
      if (existsSync(quadroMetaPath)) {
        try {
          meta = JSON.parse(await readFile(quadroMetaPath, "utf8"));
        } catch {
          meta = {};
        }
      }
      const epDirs = Array.isArray(meta.episodios) ? meta.episodios : [];
      const inferredCanal = epDirs
        .map((e: any) => (typeof e?.publicacao?.canal === "string" ? e.publicacao.canal.trim() : ""))
        .find(Boolean);
      const channelName = String(
        meta.canalNome || meta.canal || inferredCanal || entry.name,
      );
      const channel = findOrCreateChannel(channelName, meta.idioma || "pt-BR");
      const existingSeries = this.store
        .all<StudioSeries>("studio-series")
        .find((s) => resolve(s.folder).toLowerCase() === resolve(dir).toLowerCase());
      const bible = existsSync(biblePath)
        ? await readFile(biblePath, "utf8").catch(() => "")
        : "";
      const formatId = (
        STUDIO_FORMATS[meta.formato as StudioFormatId]
          ? meta.formato
          : meta.tipo === "cortes"
            ? "cortes"
            : "pixel"
      ) as StudioFormatId;

      const series =
        existingSeries ??
        (seriesImported++,
        await this.saveSeries({
          channelId: channel.id,
          name: String(meta.nome || entry.name),
          description: meta.descricao ? String(meta.descricao) : undefined,
          format: formatId,
          continuity: meta.continuidade === "continuo" ? "continuo" : "avulso",
          folder: dir,
          bible: bible || undefined,
        }));

      for (const epMeta of epDirs) {
        const epNum = Number(epMeta.numero) || episodesImported + 1;
        const epFolder = resolveImportedEpisodeFolder(
          dir,
          entry.name,
          epMeta.pasta,
          epNum,
        );
        const dup = this.store
          .all<StudioEpisode>("studio-episode")
          .find((e) => resolve(e.folder).toLowerCase() === resolve(epFolder).toLowerCase());
        if (dup) continue;
        const now = new Date().toISOString();
        const pubState = epMeta.publicacao?.status || epMeta.publicacao?.estado;
        const status: StudioEpisodeStatus =
          epMeta.status === "publicado" || pubState === "publicado"
            ? "publicado"
            : epMeta.publicacao?.agendadoPara || pubState === "agendado"
              ? "agendado"
              : epMeta.videoFinal || epMeta.piloto?.video
                ? "revisao"
                : "roteiro";
        const episode: StudioEpisode = {
          id: randomUUID(),
          channelId: series.channelId,
          seriesId: series.id,
          number: epNum,
          title: String(epMeta.titulo || basename(epFolder)),
          folder: epFolder,
          status,
          stage: Number(epMeta.etapa) || 0,
          activeRole: "edicao",
          liveUrl: epMeta.live?.url || epMeta.publicacao?.url || undefined,
          publish: {
            title: String(epMeta.publicacao?.title || epMeta.titulo || basename(epFolder)),
            description: String(epMeta.publicacao?.description || ""),
            tags: Array.isArray(epMeta.publicacao?.tags) ? epMeta.publicacao.tags : [],
            platforms: ["youtube"] as StudioPlatform[],
            scheduledAt:
              epMeta.publicacao?.agendadoPara ||
              (pubState === "agendado" ? epMeta.publicacao?.quando : undefined) ||
              undefined,
            status: status === "publicado" ? "publicado" : status === "agendado" ? "agendado" : "rascunho",
          },
          createdAt: now,
          updatedAt: now,
        };
        this.store.put("studio-episode", episode);
        episodesImported++;
      }
    }

    this.notify();
    return { channelsImported, seriesImported, episodesImported };
  }
}
