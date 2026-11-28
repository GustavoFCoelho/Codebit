import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { Store } from "../main/store";
import { Runtime } from "../main/runtime";
import { ImageBridge } from "../main/bridge";
import { SecretVault } from "../main/secrets";
import { SocialService } from "../main/social";
import { DiscordService } from "../main/discord";
import { BrowserService } from "../main/browser";
import { StudioService } from "../main/studio";
import { findCloudflared, hostFiles } from "../main/tunnel";
import {
  createFileCrypto,
  headlessImagePreview,
  headlessPrepareInstagramImage,
} from "../main/platform";
import { createRpcHandler, rpcMethods } from "../main/rpc";
import { appVersion, type AppEvent, type Artifact } from "../shared/types";

export interface CodebitServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  token?: string;
  rendererDir?: string;
  imageMcpPath?: string;
  stopScript?: string;
  autoDetect?: boolean;
}

const MIME: Record<string, string> = {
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
};

const MAX_BODY_BYTES = 35 * 1024 * 1024;

function loadOrCreateToken(dataDir: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const file = join(dataDir, "server.token");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    if (saved.length >= 16) return saved;
  }
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(32).toString("hex");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* Windows ignores POSIX chmod modes. */
  }
  return token;
}

function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function extractToken(req: IncomingMessage, url: URL): string {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  const query = url.searchParams.get("token");
  if (query) return query.trim();
  const cookie = req.headers.cookie || "";
  const match = /(?:^|;\s*)codebit_token=([^;]+)/.exec(cookie);
  return match ? decodeURIComponent(match[1]) : "";
}

function setCors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("Corpo da requisição excede o limite permitido."));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function serveFile(res: ServerResponse, filePath: string) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const data = await readFile(filePath);
  const ext = extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
  });
  res.end(data);
}

async function serveMediaWithRange(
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
  const contentType = MIME[ext] || "application/octet-stream";
  const dispHeader: Record<string, string> = downloadName
    ? {
        "Content-Disposition": `attachment; filename="${downloadName.replace(/["\\\r\n]/g, "_")}"`,
      }
    : {};
  const range = req.headers.range;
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
      "Cache-Control": "no-store",
      ...dispHeader,
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": size,
    "Cache-Control": "no-store",
    ...dispHeader,
  });
  createReadStream(filePath).pipe(res);
}

export async function startCodebitServer(options: CodebitServerOptions = {}) {
  const startedAt = Date.now();
  const host = options.host ?? process.env.CODEBIT_SERVER_HOST ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.CODEBIT_SERVER_PORT || 4789);
  const dataDir = resolve(
    options.dataDir ??
      process.env.CODEBIT_DATA_DIR ??
      join(homedir(), ".codebit-server"),
  );
  mkdirSync(dataDir, { recursive: true });
  const token = loadOrCreateToken(
    dataDir,
    options.token ?? process.env.CODEBIT_SERVER_TOKEN,
  );
  const rendererDir = options.rendererDir
    ? resolve(options.rendererDir)
    : resolve(__dirname, "../renderer");
  const imageMcpPath =
    options.imageMcpPath ?? resolve(__dirname, "../main/image-mcp.cjs");
  const stopScript = options.stopScript ?? process.env.CODEBIT_STOP_SCRIPT;

  const crypto = createFileCrypto(join(dataDir, "master.key"));
  const store = new Store(dataDir);
  // Ensure settings/main record exists so headless bootstrap hooks (e.g. register-mcp.mjs) work on first boot.
  try {
    store.get("settings", "main");
  } catch {
    store.saveSettings(store.settings());
  }
  const sseClients = new Set<ServerResponse>();

  const emit = (event: AppEvent) => {
    const isFrame = event.type === "browser-frame";
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      if (isFrame && client.writableLength > 192 * 1024) {
        // Drop intermediate browser video frames when the remote link has queued bytes,
        // preventing multi-second lag and keeping control events instantaneous.
        continue;
      }
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const openaiKey = () => {
    const encrypted = store.secret("openai-image");
    if (encrypted) {
      try {
        return crypto.decrypt(encrypted);
      } catch {
        return undefined;
      }
    }
    return (
      runtime.secrets?.value("OPENAI_API_KEY") || process.env.OPENAI_API_KEY
    );
  };

  const runtime = new Runtime(store, emit, openaiKey);
  const bridge = new ImageBridge(runtime, process.execPath, imageMcpPath);
  await bridge.start();
  runtime.bridgeConfig = (id, kind, env) => bridge.config(id, kind, env);
  runtime.revokeBridge = (id) => bridge.revoke(id);
  runtime.imagePreview = headlessImagePreview;
  runtime.secrets = new SecretVault(store, crypto);

  const social = new SocialService({
    store,
    encrypt: crypto.encrypt,
    decrypt: crypto.decrypt,
    prepareImage: headlessPrepareInstagramImage,
    host: async (paths) => {
      if (process.env.CODEBIT_SOCIAL_HOST === "local")
        return hostFiles(paths, undefined);
      const cloudflared = await findCloudflared();
      if (!cloudflared)
        throw new Error(
          "Instale o cloudflared na VM para publicar no Instagram.",
        );
      return hostFiles(paths, cloudflared.path);
    },
    patreon: {
      status: async () => ({ loggedIn: false }),
      login: async () => {
        throw new Error(
          "Login do Patreon requer a janela gráfica do Codebit Desktop.",
        );
      },
      logout: async () => {},
      publish: async () => {
        throw new Error(
          "Publicação no Patreon requer a janela gráfica do Codebit Desktop.",
        );
      },
    },
  });
  runtime.social = social;

  const discord = new DiscordService({
    store,
    encrypt: crypto.encrypt,
    decrypt: crypto.decrypt,
  });
  runtime.discord = discord;

  const browser = new BrowserService({
    dataDir,
    mode: "remote",
    emit,
  });
  runtime.browser = browser;
  const studio = new StudioService(store, runtime, emit, { crypto });

  const rpc = createRpcHandler({
    mode: "headless",
    startedAt,
    store,
    runtime,
    social,
    discord,
    browser,
    studio,
    crypto,
    emit,
    stopRemote:
      stopScript && existsSync(stopScript)
        ? async () => {
            const child = spawn("bash", [stopScript], {
              detached: true,
              stdio: "ignore",
            });
            child.unref();
            return {
              stopping: true,
              message:
                "Backup para o Google Drive e encerramento da VM iniciados.",
            };
          }
        : undefined,
  });

  const heartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(": ping\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, 20_000);
  heartbeat.unref();

  const server = createServer(async (req, res) => {
    setCors(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({ ok: true, mode: "headless", version: appVersion }),
      );
      return;
    }

    const isProtected =
      url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/");
    if (isProtected) {
      const provided = extractToken(req, url);
      if (!provided || !safeEqual(provided, token)) {
        res.writeHead(401, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(
          JSON.stringify({ ok: false, error: "Token de acesso inválido." }),
        );
        return;
      }
    }

    if (req.method === "GET" && url.pathname === "/api/events") {
      req.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/call") {
      req.socket?.setNoDelay?.(true);
      try {
        const raw = await readBody(req);
        const parsed = raw ? JSON.parse(raw) : {};
        const method = typeof parsed.method === "string" ? parsed.method : "";
        if (!rpcMethods.has(method)) {
          res.writeHead(403, {
            "Content-Type": "application/json; charset=utf-8",
          });
          res.end(
            JSON.stringify({ ok: false, error: "Operação não permitida." }),
          );
          return;
        }
        const result = await rpc.handle(method, parsed.args ?? {});
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (e) {
        res.writeHead(400, {
          "Content-Type": "application/json; charset=utf-8",
        });
        res.end(
          JSON.stringify({
            ok: false,
            error: (e as Error).message || "Erro na chamada RPC.",
          }),
        );
      }
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/media/artifact/")) {
      try {
        const id = decodeURIComponent(
          url.pathname.slice("/media/artifact/".length),
        );
        const artifact = store.get<Artifact>("artifact", id);
        await serveFile(res, artifact.path);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/media/file/")) {
      try {
        const taskId = decodeURIComponent(
          url.pathname.slice("/media/file/".length),
        );
        const resolved = await rpc.mentionedImage(
          taskId,
          url.searchParams.get("path") ?? "",
          url.searchParams.get("base") ?? undefined,
        );
        await serveFile(res, resolved);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/media/asset") {
      try {
        const resolved = await rpc.mediaAsset(
          url.searchParams.get("path") ?? "",
          url.searchParams.get("base") ?? undefined,
        );
        const dl =
          url.searchParams.get("download") === "1"
            ? resolved.split(/[\\/]/).pop() || "download"
            : undefined;
        await serveMediaWithRange(req, res, resolved, dl);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/media/studio/")) {
      try {
        const episodeId = decodeURIComponent(
          url.pathname.slice("/media/studio/".length),
        );
        const resolved = studio.resolveMediaFile(
          episodeId,
          url.searchParams.get("file") ?? "",
        );
        await serveMediaWithRange(req, res, resolved);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/media/studio-series/")) {
      try {
        const seriesId = decodeURIComponent(
          url.pathname.slice("/media/studio-series/".length),
        );
        const resolved = studio.resolveSeriesMediaFile(
          seriesId,
          url.searchParams.get("file") ?? "",
        );
        await serveMediaWithRange(req, res, resolved);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }

    // Serve static web UI (for desktop browser / mobile access over Tailscale).
    if (req.method === "GET" && existsSync(rendererDir)) {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const safe = resolve(rendererDir, normalize(rel));
      if (safe.startsWith(rendererDir) && existsSync(safe)) {
        await serveFile(res, safe);
        return;
      }
      const index = join(rendererDir, "index.html");
      if (existsSync(index)) {
        await serveFile(res, index);
        return;
      }
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;

  if (options.autoDetect !== false) {
    void runtime.detect().catch((e) => {
      console.error("[codebit-server] Falha na descoberta de CLIs:", e.message);
    });
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const c of sseClients) c.end();
    sseClients.clear();
    rpc.closeTerminals();
    await browser.stop();
    runtime.close();
    bridge.close();
    store.close();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  };

  return {
    server,
    store,
    runtime,
    bridge,
    browser,
    studio,
    rpc,
    host,
    port: actualPort,
    token,
    dataDir,
    url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`,
    close,
  };
}

// Direct CLI entrypoint (`node dist/server/index.cjs`).
const isMain =
  typeof require !== "undefined" &&
  typeof module !== "undefined" &&
  require.main === module;

if (isMain) {
  void startCodebitServer()
    .then((srv) => {
      console.log(
        `[codebit-server] Codebit v${appVersion} headless ativo em http://${srv.host}:${srv.port}`,
      );
      console.log(`[codebit-server] Dados: ${srv.dataDir}`);
      console.log(
        `[codebit-server] Token salvo em: ${join(srv.dataDir, "server.token")}`,
      );
      const shutdown = () => {
        console.log("[codebit-server] Encerrando...");
        void srv.close().finally(() => process.exit(0));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("[codebit-server] Falha ao iniciar:", err);
      process.exit(1);
    });
}
