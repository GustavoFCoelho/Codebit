import type { AppEvent, DesktopAPI, RemoteServerInfo } from "../shared/types";

declare global {
  interface Window {
    codebit: DesktopAPI;
  }
}

export interface RemoteConfig {
  url: string;
  token: string;
  label?: string;
  active: boolean;
}

const STORAGE_KEY = "codebit.remote.v1";

// Window chrome, OS-external links, local Colab CLI control and local Mobile Bridge
// remain handled by the local Electron host even when the workspace is connected
// to a remote Cloud VM.
const LOCAL_ONLY_METHODS = new Set([
  "window.minimize",
  "window.maximize",
  "window.close",
  "external.open",
  "colab.state",
  "colab.refresh",
  "colab.config.save",
  "colab.auth.start",
  "colab.auth.complete",
  "colab.auth.cancel",
  "colab.startVm",
  "colab.restartService",
  "colab.attachVm",
  "colab.stopVm",
  "colab.exportMobileBundle",
  "colab.rclone.test",
  "colab.rclone.authorize",
  "colab.rclone.cancel",
  "colab.assets.paths",
  "colab.assets.push",
  "colab.assets.pull",
  "colab.assets.cancel",
  "mobile.info",
  "mobile.toggle",
]);

export function hasDesktopShell(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { codebit?: DesktopAPI }).codebit?.call ===
      "function"
  );
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function bootstrapWebTokenFromUrl(): string {
  if (typeof window === "undefined" || hasDesktopShell()) return "";
  try {
    const url = new URL(window.location.href);
    const param = url.searchParams.get("token")?.trim() || "";
    if (!param) return "";
    url.searchParams.delete("token");
    const clean =
      url.pathname +
      (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") +
      url.hash;
    window.history.replaceState({}, "", clean);
    const cfg: RemoteConfig = {
      url: normalizeUrl(window.location.origin),
      token: param,
      label: "Nuvem",
      active: true,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    return param;
  } catch {
    return "";
  }
}

export function getRemoteConfig(): RemoteConfig {
  const fromUrl = bootstrapWebTokenFromUrl();
  if (fromUrl && typeof window !== "undefined" && !hasDesktopShell()) {
    return {
      url: normalizeUrl(window.location.origin),
      token: fromUrl,
      label: "Nuvem",
      active: true,
    };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const savedUrl =
        typeof parsed.url === "string" ? normalizeUrl(parsed.url) : "";
      const savedToken =
        typeof parsed.token === "string" ? parsed.token.trim() : "";
      if (!hasDesktopShell() && typeof window !== "undefined") {
        // In web/PWA mode, always target the current origin unless user explicitly saved same origin.
        return {
          url: normalizeUrl(window.location.origin),
          token: savedToken,
          label: typeof parsed.label === "string" ? parsed.label.trim() : "Nuvem",
          active: true,
        };
      }
      return {
        url: savedUrl,
        token: savedToken,
        label: typeof parsed.label === "string" ? parsed.label.trim() : "",
        active: Boolean(parsed.active),
      };
    }
  } catch {
    /* localStorage unavailable in restricted contexts. */
  }
  if (!hasDesktopShell() && typeof window !== "undefined") {
    return {
      url: normalizeUrl(window.location.origin),
      token: "",
      label: "Nuvem",
      active: true,
    };
  }
  return { url: "", token: "", label: "", active: false };
}

export function needsWebToken(): boolean {
  if (typeof window === "undefined" || hasDesktopShell()) return false;
  return !currentRemote.token;
}

export function saveWebToken(token: string) {
  if (typeof window === "undefined") return;
  persistRemote({
    url: normalizeUrl(window.location.origin),
    token: token.trim(),
    label: currentRemote.label || "Nuvem",
    active: true,
  });
}

export function clearWebToken() {
  if (typeof window === "undefined") return;
  persistRemote({
    url: normalizeUrl(window.location.origin),
    token: "",
    label: currentRemote.label || "Nuvem",
    active: true,
  });
}

let currentRemote: RemoteConfig = getRemoteConfig();
const connectionListeners = new Set<() => void>();
const eventHandlers = new Set<(event: AppEvent) => void>();
let activeStreamCleanup: (() => void) | undefined;

export function isRemoteConnected(): boolean {
  if (typeof window === "undefined") return false;
  if (!hasDesktopShell()) return true;
  return !!(currentRemote.active && currentRemote.url && currentRemote.token);
}

export function activeRemoteBase(): { url: string; token: string } | null {
  if (!isRemoteConnected()) return null;
  return {
    url: currentRemote.url || normalizeUrl(window.location.origin),
    token: currentRemote.token,
  };
}

function dispatchEvent(event: AppEvent) {
  for (const h of eventHandlers) {
    try {
      h(event);
    } catch {
      /* Isolate subscriber failures. */
    }
  }
}

function bindEventSource() {
  activeStreamCleanup?.();
  activeStreamCleanup = undefined;

  const cleanups: (() => void)[] = [];
  const remote = activeRemoteBase();
  if (remote) {
    if (remote.token && typeof EventSource !== "undefined") {
      const url = `${remote.url}/api/events?token=${encodeURIComponent(remote.token)}`;
      const es = new EventSource(url);
      // The browser reconnects the stream by itself after a network drop, but
      // whatever was sent meanwhile never arrives: have the screens reload.
      let opened = false;
      es.onopen = () => {
        if (opened) dispatchEvent({ type: "refresh" });
        opened = true;
      };
      es.onmessage = (msg) => {
        try {
          dispatchEvent(JSON.parse(msg.data) as AppEvent);
        } catch {
          /* Ignore malformed event frame. */
        }
      };
      let hiddenAt = 0;
      const onVisibility = () => {
        if (document.visibilityState === "hidden") {
          hiddenAt = Date.now();
          return;
        }
        // After sleeping on mobile/Android Doze, rebind SSE so live updates resume
        // immediately, and reload what changed while the screen was locked.
        if (hiddenAt > 0 && Date.now() - hiddenAt >= 10_000 && eventHandlers.size > 0) {
          hiddenAt = 0;
          bindEventSource();
          dispatchEvent({ type: "refresh" });
        }
      };
      const onOnline = () => {
        if (eventHandlers.size > 0) {
          bindEventSource();
          dispatchEvent({ type: "refresh" });
        }
      };
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibility);
        cleanups.push(() =>
          document.removeEventListener("visibilitychange", onVisibility),
        );
      }
      if (typeof window !== "undefined") {
        window.addEventListener("online", onOnline);
        cleanups.push(() => window.removeEventListener("online", onOnline));
      }
      cleanups.push(() => es.close());
    }
    // Keep listening to local Desktop-only Colab controller events even while
    // the workspace itself is connected to a remote Cloud VM.
    if (hasDesktopShell()) {
      cleanups.push(
        window.codebit!.onEvent((ev) => {
          if (ev.type === "colab") dispatchEvent(ev);
        }),
      );
    }
    activeStreamCleanup = () => {
      for (const fn of cleanups) fn();
    };
    return;
  }

  if (hasDesktopShell()) {
    activeStreamCleanup = window.codebit!.onEvent(dispatchEvent);
  }
}

export function onAppEvent(handler: (event: AppEvent) => void): () => void {
  const first = eventHandlers.size === 0;
  eventHandlers.add(handler);
  if (first) bindEventSource();
  return () => {
    eventHandlers.delete(handler);
    if (eventHandlers.size === 0) {
      activeStreamCleanup?.();
      activeStreamCleanup = undefined;
    }
  };
}

export function onConnectionChange(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

function persistRemote(next: RemoteConfig) {
  currentRemote = {
    url: normalizeUrl(next.url),
    token: next.token.trim(),
    label: next.label?.trim() || "",
    active: next.active,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(currentRemote));
  } catch {
    /* Ignore storage quota errors. */
  }
  if (eventHandlers.size > 0) bindEventSource();
  for (const l of connectionListeners) l();
}

export function saveRemoteConfig(next: Partial<RemoteConfig>) {
  persistRemote({ ...currentRemote, ...next });
}

export function connectRemote(url: string, token: string, label?: string) {
  persistRemote({
    url: normalizeUrl(url),
    token: token.trim(),
    label: label?.trim() || currentRemote.label,
    active: true,
  });
}

export function disconnectRemote() {
  persistRemote({ ...currentRemote, active: false });
}

async function remoteCall<T>(
  baseUrl: string,
  token: string,
  method: string,
  args?: any,
): Promise<T> {
  const res = await fetch(`${normalizeUrl(baseUrl)}/api/call`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token.trim()}`,
    },
    body: JSON.stringify({ method, args: args ?? {} }),
  });
  let payload: any;
  try {
    payload = await res.json();
  } catch {
    throw new Error(
      `Servidor remoto respondeu HTTP ${res.status} (verifique a URL Tailscale e se o codebit-server está rodando).`,
    );
  }
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Erro HTTP ${res.status} no servidor remoto.`);
  }
  return payload.result as T;
}

export async function probeRemoteHealth(
  url: string,
  timeoutMs = 2500,
): Promise<boolean> {
  const cleanUrl = normalizeUrl(url);
  if (!/^https?:\/\//i.test(cleanUrl)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return !!data?.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function testRemoteConnection(
  url: string,
  token: string,
): Promise<RemoteServerInfo> {
  const cleanUrl = normalizeUrl(url);
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error("Informe uma URL começando com http:// ou https:// (ex.: http://codebit-colab:4789).");
  }
  if (!token.trim()) {
    throw new Error("Informe o token de acesso exibido pelo codebit-server.");
  }
  return remoteCall<RemoteServerInfo>(cleanUrl, token, "server.info", {});
}

export const api = <T = any>(method: string, args?: any): Promise<T> => {
  if (LOCAL_ONLY_METHODS.has(method) && hasDesktopShell()) {
    return window.codebit!.call<T>(method, args);
  }
  const remote = activeRemoteBase();
  if (remote) {
    if (method === "external.open" && typeof args?.url === "string") {
      window.open(args.url, "_blank", "noopener,noreferrer");
      return Promise.resolve(undefined as T);
    }
    return remoteCall<T>(remote.url, remote.token, method, args);
  }
  if (!hasDesktopShell()) {
    return Promise.reject(new Error("Conecte-se a um servidor Codebit remoto."));
  }
  return window.codebit!.call<T>(method, args);
};

export const artifactUrl = (id: string) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/artifact/${encodeURIComponent(id)}?token=${encodeURIComponent(remote.token)}`;
  return `codebit://artifact/${encodeURIComponent(id)}`;
};

// An image mentioned in a task's chat; relative paths use the task folder.
export const fileUrl = (taskId: string, path: string) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/file/${encodeURIComponent(taskId)}?path=${encodeURIComponent(path)}&token=${encodeURIComponent(remote.token)}`;
  return `codebit://file/${encodeURIComponent(taskId)}?path=${encodeURIComponent(path)}`;
};

// An image referenced from a Markdown file outside (or inside) a task folder.
export const fileDirUrl = (dir: string, path: string) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/file/_dir?base=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}&token=${encodeURIComponent(remote.token)}`;
  return `codebit://file/_dir?base=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`;
};

// Any local image opened in Codebit's built-in image viewer.
export const fileAbsUrl = (path: string, version?: number) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/file/_abs?path=${encodeURIComponent(path)}${version !== undefined ? `&v=${encodeURIComponent(String(version))}` : ""}&token=${encodeURIComponent(remote.token)}`;
  return `codebit://file/_abs?path=${encodeURIComponent(path)}${version !== undefined ? `&v=${encodeURIComponent(String(version))}` : ""}`;
};

// Any video or 3D model (.glb/.gltf + companion assets) opened in Codebit's media viewer.
export const mediaAssetUrl = (
  path: string,
  version?: number,
  opts?: { download?: boolean; base?: string },
) => {
  const params = new URLSearchParams();
  params.set("path", path);
  if (opts?.base) params.set("base", opts.base);
  if (version !== undefined) params.set("v", String(version));
  if (opts?.download) params.set("download", "1");
  const remote = activeRemoteBase();
  if (remote) {
    params.set("token", remote.token);
    return `${remote.url}/media/asset?${params.toString()}`;
  }
  return `codebit://media/_abs?${params.toString()}`;
};

// Media (video/image/audio) inside a Video Studio episode folder.
export const studioMediaUrl = (episodeId: string, file: string) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/studio/${encodeURIComponent(episodeId)}?file=${encodeURIComponent(file)}&token=${encodeURIComponent(remote.token)}`;
  return `codebit://studio-media/${encodeURIComponent(episodeId)}?file=${encodeURIComponent(file)}`;
};

// Cast/Style reference images inside a Video Studio series folder.
export const studioSeriesMediaUrl = (seriesId: string, file: string) => {
  const remote = activeRemoteBase();
  if (remote)
    return `${remote.url}/media/studio-series/${encodeURIComponent(seriesId)}?file=${encodeURIComponent(file)}&token=${encodeURIComponent(remote.token)}`;
  return `codebit://studio-series/${encodeURIComponent(seriesId)}?file=${encodeURIComponent(file)}`;
};

export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
export const fileDir = (path: string) => {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : "";
};
export const readBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
