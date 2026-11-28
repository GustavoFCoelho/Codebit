import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import type { StudioPlatform } from "../shared/studio";

export interface YoutubeAccountSecret {
  platform: "youtube";
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUri?: string;
  channelId?: string;
}

export interface InstagramAccountSecret {
  platform: "instagram";
  accessToken: string;
  igUserId: string;
}

export interface TiktokAccountSecret {
  platform: "tiktok";
  accessToken?: string;
  refreshToken: string;
  clientKey?: string;
  clientSecret?: string;
}

export type StudioAccountSecret =
  | YoutubeAccountSecret
  | InstagramAccountSecret
  | TiktokAccountSecret;

export interface YoutubeUploadInput {
  secret: YoutubeAccountSecret;
  videoPath: string;
  thumbnailPath?: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  defaultLanguage: string;
  scheduledAt?: string;
  visibility?: "public" | "unlisted" | "private";
  containsSyntheticMedia?: boolean;
}

export interface YoutubeUploadResult {
  videoId: string;
  url: string;
  studioUrl: string;
  scheduledAt?: string;
  thumbnailUploaded: boolean;
}

export type FetchLike = typeof fetch;

export async function refreshYoutubeAccessToken(
  secret: YoutubeAccountSecret,
  fetchFn: FetchLike = fetch,
): Promise<{ accessToken: string; expiresIn: number }> {
  if (!secret.clientId || !secret.clientSecret || !secret.refreshToken) {
    throw new Error(
      "Credenciais OAuth do YouTube incompletas (clientId, clientSecret ou refreshToken ausente).",
    );
  }
  const tokenUri = secret.tokenUri || "https://oauth2.googleapis.com/token";
  const res = await fetchFn(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: secret.clientId,
      client_secret: secret.clientSecret,
      refresh_token: secret.refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    const code = String(data?.error || res.status);
    if (code === "invalid_grant") {
      throw Object.assign(
        new Error(
          "O login OAuth deste canal do YouTube venceu ou foi revogado. Reconecte a conta.",
        ),
        { tokenExpired: true },
      );
    }
    throw new Error(
      `Falha ao renovar token OAuth do YouTube (${code}): ${data?.error_description || "verifique o client OAuth."}`,
    );
  }
  return {
    accessToken: String(data.access_token),
    expiresIn: Number(data.expires_in) || 3600,
  };
}

function videoMime(filePath: string) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".webm") return "video/webm";
  if (ext === ".mov") return "video/quicktime";
  return "video/mp4";
}

function imageMime(filePath: string) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

export async function uploadYoutubeVideo(
  input: YoutubeUploadInput,
  fetchFn: FetchLike = fetch,
): Promise<YoutubeUploadResult> {
  const title = input.title.trim();
  if (!title) throw new Error("Informe o título do vídeo para enviar ao YouTube.");
  if (title.length > 100) {
    throw new Error("O título do YouTube deve ter no máximo 100 caracteres.");
  }
  const info = await stat(input.videoPath).catch(() => null);
  if (!info?.isFile() || info.size === 0) {
    throw new Error(`Arquivo de vídeo não encontrado: ${input.videoPath}`);
  }

  let publishAt: string | undefined;
  if (input.scheduledAt?.trim()) {
    const parsed = new Date(input.scheduledAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error("Data/hora de agendamento inválida.");
    }
    if (parsed.getTime() < Date.now() + 5 * 60_000) {
      throw new Error(
        "O horário agendado no YouTube precisa estar pelo menos 5 minutos no futuro.",
      );
    }
    publishAt = parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  const { accessToken } = await refreshYoutubeAccessToken(input.secret, fetchFn);
  const mime = videoMime(input.videoPath);

  const metadata = {
    snippet: {
      title,
      description: input.description || "",
      tags: input.tags.filter(Boolean),
      categoryId: input.categoryId || "24",
      defaultLanguage: input.defaultLanguage || "pt-BR",
    },
    status: {
      privacyStatus: publishAt ? "private" : input.visibility || "private",
      ...(publishAt ? { publishAt } : {}),
      selfDeclaredMadeForKids: false,
      ...(input.containsSyntheticMedia ? { containsSyntheticMedia: true } : {}),
    },
  };

  const initRes = await fetchFn(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(info.size),
        "X-Upload-Content-Type": mime,
      },
      body: JSON.stringify(metadata),
    },
  );
  if (!initRes.ok) {
    const errBody: any = await initRes.json().catch(() => ({}));
    const reason =
      errBody?.error?.errors?.[0]?.reason ||
      errBody?.error?.message ||
      `HTTP ${initRes.status}`;
    throw new Error(`YouTube recusou o início do upload: ${reason}`);
  }
  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) {
    throw new Error("YouTube não retornou URL de upload resumível.");
  }

  const bytes = await readFile(input.videoPath);
  const upRes = await fetchFn(uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": mime,
      "Content-Length": String(bytes.length),
    },
    body: new Uint8Array(bytes),
  });
  const uploaded: any = await upRes.json().catch(() => ({}));
  if (!upRes.ok || !uploaded?.id) {
    const reason =
      uploaded?.error?.message || `HTTP ${upRes.status} no envio do vídeo`;
    throw new Error(`Falha ao enviar vídeo ao YouTube: ${reason}`);
  }
  const videoId = String(uploaded.id);

  let thumbnailUploaded = false;
  if (input.thumbnailPath) {
    const thumbInfo = await stat(input.thumbnailPath).catch(() => null);
    if (thumbInfo?.isFile() && thumbInfo.size > 0 && thumbInfo.size <= 2 * 1024 * 1024) {
      const thumbBytes = await readFile(input.thumbnailPath);
      const tRes = await fetchFn(
        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": imageMime(input.thumbnailPath),
            "Content-Length": String(thumbBytes.length),
          },
          body: new Uint8Array(thumbBytes),
        },
      );
      thumbnailUploaded = tRes.ok;
    }
  }

  return {
    videoId,
    url: `https://youtu.be/${videoId}`,
    studioUrl: `https://studio.youtube.com/video/${videoId}/edit`,
    scheduledAt: publishAt,
    thumbnailUploaded,
  };
}

export interface QuadroConfigBundle {
  version: 1;
  exportedAt: string;
  channels: {
    id: string;
    name: string;
    handle?: string;
    language?: string;
    color?: string;
    rules?: string;
    scheduleHint?: string;
    accounts?: Partial<Record<StudioPlatform, string>>;
  }[];
  accounts: {
    id: string;
    platform: StudioPlatform;
    name: string;
    channelExternalId?: string;
    originName?: string;
    secret: StudioAccountSecret;
  }[];
}
