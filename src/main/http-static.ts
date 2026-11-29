import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

export const HTTP_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".webmanifest",
  ".svg",
  ".txt",
  ".md",
  ".gltf",
]);

const HASHED_ASSET_RE = /^\/assets\/.+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i;
const COMPRESS_MIN_BYTES = 1024;
const MAX_COMPRESSED_CACHE = 24;

const compressedCache = new Map<string, Buffer>();

export function isHashedAssetPath(pathname: string): boolean {
  return HASHED_ASSET_RE.test(pathname);
}

export function extractAuthToken(req: IncomingMessage, url: URL): string {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const query = url.searchParams.get("token");
  if (query) return query.trim();
  const cookie = req.headers.cookie || "";
  const match = /(?:^|;\s*)codebit_token=([^;]+)/.exec(cookie);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

export function parseJsonBody(raw: string): Record<string, any> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Corpo JSON inválido.");
    }
    return parsed as Record<string, any>;
  } catch {
    throw new Error("Corpo JSON inválido.");
  }
}

async function compressCached(
  key: string,
  raw: Buffer,
  encoding: "br" | "gzip",
): Promise<Buffer> {
  const hit = compressedCache.get(key);
  if (hit) {
    // Refresh LRU order.
    compressedCache.delete(key);
    compressedCache.set(key, hit);
    return hit;
  }
  const encoded =
    encoding === "br"
      ? await brotliAsync(raw, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
        })
      : await gzipAsync(raw, { level: 6 });
  if (compressedCache.size >= MAX_COMPRESSED_CACHE) {
    const oldest = compressedCache.keys().next().value;
    if (oldest) compressedCache.delete(oldest);
  }
  compressedCache.set(key, encoded);
  return encoded;
}

export async function serveStaticAsset(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  opts: { immutable?: boolean } = {},
) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const ext = extname(filePath).toLowerCase();
  const contentType = HTTP_MIME[ext] || "application/octet-stream";
  const etag = `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
  const cacheControl = opts.immutable
    ? "public, max-age=31536000, immutable"
    : "no-cache";

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cacheControl,
      Vary: "Accept-Encoding",
    });
    res.end();
    return;
  }

  const raw = await readFile(filePath);
  const accept = String(req.headers["accept-encoding"] ?? "").toLowerCase();
  let encoding: "br" | "gzip" | undefined;
  if (COMPRESSIBLE_EXTS.has(ext) && raw.length >= COMPRESS_MIN_BYTES) {
    if (/\bbr\b/.test(accept)) encoding = "br";
    else if (/\bgzip\b/.test(accept)) encoding = "gzip";
  }

  const body = encoding
    ? await compressCached(
        `${filePath}:${info.mtimeMs}:${info.size}:${encoding}`,
        raw,
        encoding,
      )
    : raw;

  const headers: Record<string, string | number> = {
    "Content-Type": contentType,
    "Content-Length": body.length,
    "Cache-Control": cacheControl,
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (encoding) headers["Content-Encoding"] = encoding;
  res.writeHead(200, headers);
  res.end(body);
}

export async function serveMediaWithRange(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  downloadName?: string,
) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const size = info.size;
  const ext = extname(filePath).toLowerCase();
  const contentType = HTTP_MIME[ext] || "application/octet-stream";
  const etag = `W/"${size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
  const cacheControl = "private, no-cache";
  const dispHeader: Record<string, string> = downloadName
    ? {
        "Content-Disposition": `attachment; filename="${downloadName.replace(/["\\\r\n]/g, "_")}"`,
      }
    : {};
  const range = req.headers.range;
  if (!range && !downloadName && req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cacheControl,
    });
    res.end();
    return;
  }
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start > end ||
      start >= size
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      "Content-Type": contentType,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Cache-Control": cacheControl,
      ETag: etag,
      ...dispHeader,
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": size,
    "Cache-Control": cacheControl,
    ETag: etag,
    ...dispHeader,
  });
  createReadStream(filePath).pipe(res);
}
