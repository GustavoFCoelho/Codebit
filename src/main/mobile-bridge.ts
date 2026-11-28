import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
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
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import type { Store } from "./store";
import type { StudioService } from "./studio";
import { rpcMethods } from "./rpc";
import {
  appVersion,
  type AppEvent,
  type Artifact,
  type MobileBridgeInfo,
} from "../shared/types";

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
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

const MAX_BODY_BYTES = 35 * 1024 * 1024;
const DEFAULT_PORT = 4790;

interface StoredBridgeConfig {
  id: string;
  enabled: boolean;
  port: number;
}

function loadOrCreateToken(dataDir: string): string {
  const file = join(dataDir, "mobile-bridge.token");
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
  return "";
}

function isTailscaleIpv4(ip: string): boolean {
  const m = /^100\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 64 && second <= 127;
}

function isPrivateLanIpv4(ip: string): boolean {
  return (
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

export function detectLocalNetworkIps(): {
  tailscaleIp?: string;
  lanIp?: string;
} {
  const ifaces = networkInterfaces();
  let tailscaleIp: string | undefined;
  let lanIp: string | undefined;
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (!tailscaleIp && (isTailscaleIpv4(a.address) || /tailscale/i.test(name))) {
        tailscaleIp = a.address;
      } else if (!lanIp && isPrivateLanIpv4(a.address)) {
        lanIp = a.address;
      }
    }
  }
  return { tailscaleIp, lanIp };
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

async function serveStatic(res: ServerResponse, filePath: string) {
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

async function serveRange(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
) {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  const size = info.size;
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start < 0 || start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      "Content-Type": contentType,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Cache-Control": "no-store",
    });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": size,
    "Cache-Control": "no-store",
  });
  createReadStream(filePath).pipe(res);
}

export class MobileBridge {
  private server?: Server;
  private sseClients = new Set<ServerResponse>();
  private heartbeat?: ReturnType<typeof setInterval>;
  private token: string;
  private actualPort = DEFAULT_PORT;
  private lastError?: string;

  constructor(
    private deps: {
      dataDir: string;
      rendererDir: string;
      store: Store;
      studio?: StudioService;
      handleRpc: (method: string, args: any) => Promise<any>;
      mentionedImage: (
        taskId: string,
        raw: string,
        baseDir?: string,
      ) => Promise<string>;
      mediaAsset: (raw: string, baseDir?: string) => Promise<string>;
      host?: string;
    },
  ) {
    this.token = loadOrCreateToken(deps.dataDir);
  }

  private config(): StoredBridgeConfig {
    try {
      const saved = this.deps.store.get<StoredBridgeConfig>(
        "mobile-bridge",
        "main",
      );
      return {
        id: "main",
        enabled: !!saved.enabled,
        port:
          Number.isInteger(saved.port) && saved.port >= 1024 && saved.port <= 65535
            ? saved.port
            : DEFAULT_PORT,
      };
    } catch {
      return { id: "main", enabled: false, port: DEFAULT_PORT };
    }
  }

  emit(event: AppEvent) {
    if (!this.sseClients.size) return;
    const isFrame = event.type === "browser-frame";
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.sseClients) {
      if (isFrame && client.writableLength > 192 * 1024) continue;
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  info(): MobileBridgeInfo {
    const cfg = this.config();
    const { tailscaleIp, lanIp } = detectLocalNetworkIps();
    const running = !!this.server?.listening;
    const port = running ? this.actualPort : cfg.port;
    const urls: string[] = [];
    if (running) {
      if (tailscaleIp) urls.push(`http://${tailscaleIp}:${port}`);
      if (lanIp) urls.push(`http://${lanIp}:${port}`);
      if (!urls.length) urls.push(`http://127.0.0.1:${port}`);
    }
    return {
      enabled: cfg.enabled,
      running,
      port,
      token: running ? this.token : undefined,
      tailscaleIp,
      lanIp,
      urls,
      error: this.lastError,
    };
  }

  async restoreIfEnabled(): Promise<MobileBridgeInfo> {
    const cfg = this.config();
    if (cfg.enabled) {
      return this.start(cfg.port);
    }
    return this.info();
  }

  async toggle(enabled: boolean, port?: number): Promise<MobileBridgeInfo> {
    const cur = this.config();
    const targetPort =
      port !== undefined && Number.isInteger(port) && port >= 0 && port <= 65535
        ? port
        : cur.port;
    this.deps.store.put("mobile-bridge", {
      id: "main",
      enabled,
      port: targetPort || DEFAULT_PORT,
    });
    if (enabled) {
      if (this.server?.listening) await this.stop();
      return this.start(targetPort);
    }
    await this.stop();
    return this.info();
  }

  async start(port = this.config().port): Promise<MobileBridgeInfo> {
    if (this.server?.listening) return this.info();
    this.lastError = undefined;
    const rendererDir = resolve(this.deps.rendererDir);
    const server = createServer(async (req, res) => {
      const origin = req.headers.origin;
      res.setHeader("Access-Control-Allow-Origin", origin || "*");
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
      }

      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/health") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            ok: true,
            mode: "desktop-bridge",
            version: appVersion,
          }),
        );
        return;
      }

      const isProtected =
        url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/");
      if (isProtected) {
        const provided = extractToken(req, url);
        if (!provided || !safeEqual(provided, this.token)) {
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
        this.sseClients.add(res);
        req.on("close", () => this.sseClients.delete(res));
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
          const result = await this.deps.handleRpc(method, parsed.args ?? {});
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
          const artifact = this.deps.store.get<Artifact>("artifact", id);
          await serveStatic(res, artifact.path);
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
          const resolved = await this.deps.mentionedImage(
            taskId,
            url.searchParams.get("path") ?? "",
            url.searchParams.get("base") ?? undefined,
          );
          await serveStatic(res, resolved);
        } catch {
          res.writeHead(404).end();
        }
        return;
      }

      if (req.method === "GET" && url.pathname === "/media/asset") {
        try {
          const resolved = await this.deps.mediaAsset(
            url.searchParams.get("path") ?? "",
            url.searchParams.get("base") ?? undefined,
          );
          await serveRange(req, res, resolved);
        } catch {
          res.writeHead(404).end();
        }
        return;
      }

      if (
        req.method === "GET" &&
        this.deps.studio &&
        url.pathname.startsWith("/media/studio/")
      ) {
        try {
          const epId = decodeURIComponent(
            url.pathname.slice("/media/studio/".length),
          );
          const resolved = this.deps.studio.resolveMediaFile(
            epId,
            url.searchParams.get("file") ?? "",
          );
          await serveRange(req, res, resolved);
        } catch {
          res.writeHead(404).end();
        }
        return;
      }

      if (req.method === "GET" && existsSync(rendererDir)) {
        const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        const safe = resolve(rendererDir, normalize(rel));
        if (safe.startsWith(rendererDir) && existsSync(safe)) {
          await serveStatic(res, safe);
          return;
        }
        const index = join(rendererDir, "index.html");
        if (existsSync(index)) {
          await serveStatic(res, index);
          return;
        }
      }

      res.writeHead(404).end();
    });

    try {
      await new Promise<void>((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(port, this.deps.host ?? "0.0.0.0", () => resolveListen());
      });
    } catch (e) {
      this.lastError = (e as Error).message;
      return this.info();
    }

    const addr = server.address();
    this.actualPort = typeof addr === "object" && addr ? addr.port : port;
    this.server = server;
    this.heartbeat = setInterval(() => {
      for (const client of this.sseClients) {
        try {
          client.write(": ping\n\n");
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 20_000);
    this.heartbeat.unref();
    return this.info();
  }

  async stop(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    for (const c of this.sseClients) {
      try {
        c.end();
      } catch {
        /* Ignore. */
      }
    }
    this.sseClients.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
}
