import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, normalize, resolve } from "node:path";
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
  extractAuthToken,
  isHashedAssetPath,
  parseJsonBody,
  serveMediaWithRange,
  serveStaticAsset,
} from "../main/http-static";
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
      const provided = extractAuthToken(req, url);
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

    if (req.method === "GET" && url.pathname === "/api/ping") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({ ok: true, mode: "headless", version: appVersion }),
      );
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/events") {
      req.socket?.setNoDelay?.(true);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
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
        const parsed = parseJsonBody(raw);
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
        const dl =
          url.searchParams.get("download") === "1"
            ? artifact.path.split(/[\\/]/).pop() || "artifact"
            : undefined;
        await serveMediaWithRange(req, res, artifact.path, dl);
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

    if (req.method === "GET" && url.pathname.startsWith("/media/studio-series/")) {
      try {
        const seriesId = decodeURIComponent(
          url.pathname.slice("/media/studio-series/".length),
        );
        const resolved = studio.resolveSeriesMediaFile(
          seriesId,
          url.searchParams.get("file") ?? "",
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

    // Never fall through to SPA index.html for unmatched API or media routes.
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, error: "Endpoint não encontrado." }));
      return;
    }
    if (url.pathname.startsWith("/media/")) {
      res.writeHead(404).end();
      return;
    }

    // Serve static web UI (for desktop browser / mobile access over Tailscale).
    if (req.method === "GET" && existsSync(rendererDir)) {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const safe = resolve(rendererDir, normalize(rel));
      if (safe.startsWith(rendererDir) && existsSync(safe)) {
        await serveStaticAsset(req, res, safe, {
          immutable: isHashedAssetPath(url.pathname),
        });
        return;
      }
      const index = join(rendererDir, "index.html");
      if (existsSync(index)) {
        await serveStaticAsset(req, res, index);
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
