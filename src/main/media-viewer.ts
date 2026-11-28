import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { mentionedPath, resolveMention } from "./mentions";
import { isImageFile } from "./image-viewer";
import type {
  MediaDirEntry,
  MediaDirListing,
  MediaDocument,
  MediaKind,
} from "../shared/types";

export const MAX_VIDEO_VIEWER_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB (streamed with Range)
export const MAX_MODEL3D_VIEWER_BYTES = 250 * 1024 * 1024; // 250 MB
export const MAX_MEDIA_SIBLINGS = 500;

export const VIDEO_EXTENSIONS = [
  ".mp4",
  ".webm",
  ".mov",
  ".m4v",
  ".mkv",
  ".ogg",
  ".ogv",
] as const;

export const MODEL3D_EXTENSIONS = [".glb", ".gltf"] as const;

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|mkv|ogv|ogg)$/i;
const MODEL3D_EXT_RE = /\.(?:glb|gltf)$/i;
const SIDECAR_BIN_RE = /\.bin$/i;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
]);

export function isVideoFile(path: string): boolean {
  return VIDEO_EXT_RE.test(path.trim());
}

export function isModel3DFile(path: string): boolean {
  return MODEL3D_EXT_RE.test(path.trim());
}

export function isMediaFile(path: string): boolean {
  const t = path.trim();
  return VIDEO_EXT_RE.test(t) || MODEL3D_EXT_RE.test(t);
}

export function isMediaAssetFile(path: string): boolean {
  const t = path.trim();
  return isMediaFile(t) || isImageFile(t) || SIDECAR_BIN_RE.test(t);
}

export function mediaKind(path: string): MediaKind | null {
  if (isVideoFile(path)) return "video";
  if (isModel3DFile(path)) return "model3d";
  return null;
}

const naturalSort = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

async function listSiblingMedia(target: string): Promise<string[]> {
  const dir = dirname(target);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const names = entries
      .filter((e) => e.isFile() && isMediaFile(e.name))
      .map((e) => e.name)
      .sort(naturalSort);
    const full = names.map((name) => join(dir, name));
    if (full.length <= MAX_MEDIA_SIBLINGS) return full;
    const idx = full.findIndex(
      (p) => p.toLowerCase() === target.toLowerCase(),
    );
    if (idx < 0) return full.slice(0, MAX_MEDIA_SIBLINGS);
    const half = Math.floor(MAX_MEDIA_SIBLINGS / 2);
    const start = Math.max(
      0,
      Math.min(idx - half, full.length - MAX_MEDIA_SIBLINGS),
    );
    return full.slice(start, start + MAX_MEDIA_SIBLINGS);
  } catch {
    return [target];
  }
}

export async function readMediaDocument(
  raw: string,
  base?: string,
): Promise<MediaDocument> {
  const cleaned = raw.trim();
  if (!cleaned) throw new Error("Caminho de arquivo vazio.");
  let target: string | undefined;
  let rel: string | undefined;
  if (base) {
    const found = await resolveMention(base, cleaned);
    target = found?.path;
    rel = found?.relative;
  } else {
    const direct = mentionedPath(process.cwd(), cleaned);
    if (existsSync(direct)) target = direct;
  }
  if (!target) {
    throw new Error(
      `Arquivo não encontrado: ${raw}. Ele pode ter sido movido, apagado ou ainda não ter sido criado.`,
    );
  }
  const kind = mediaKind(target);
  if (!kind) {
    throw new Error(
      "Apenas arquivos de vídeo (.mp4, .webm, .mov, .mkv) e modelos 3D (.glb, .gltf) podem ser abertos aqui.",
    );
  }
  const info = await stat(target).catch(() => undefined);
  if (!info || !info.isFile()) {
    throw new Error(`Arquivo não encontrado: ${target}`);
  }
  const maxBytes =
    kind === "video" ? MAX_VIDEO_VIEWER_BYTES : MAX_MODEL3D_VIEWER_BYTES;
  if (info.size > maxBytes) {
    throw new Error(
      kind === "video"
        ? "Visualização limitada a vídeos de até 2 GB."
        : "Visualização limitada a modelos 3D de até 250 MB.",
    );
  }
  if (!rel && base) {
    const r = relative(base, target);
    if (r && !r.startsWith("..") && !isAbsolute(r)) rel = r;
  }
  const siblings = await listSiblingMedia(target);
  const idx = siblings.findIndex(
    (p) => p.toLowerCase() === target.toLowerCase(),
  );
  const resolvedSiblings = idx >= 0 ? siblings : [target];
  return {
    path: target,
    name: basename(target),
    ext: extname(target).toLowerCase(),
    kind,
    relative: rel,
    size: info.size,
    mtimeMs: info.mtimeMs,
    siblings: resolvedSiblings,
    index: idx >= 0 ? idx : 0,
  };
}

export async function resolveMediaAssetPath(
  raw: string,
  base?: string,
): Promise<string> {
  const cleaned = raw.trim();
  if (!cleaned) throw new Error("Caminho de mídia vazio.");
  let target: string | undefined;
  if (base) {
    const candidate = resolve(base, cleaned);
    if (existsSync(candidate)) {
      target = candidate;
    } else {
      const found = await resolveMention(base, cleaned);
      target = found?.path;
    }
  } else {
    const direct = mentionedPath(process.cwd(), cleaned);
    if (existsSync(direct)) target = direct;
  }
  if (!target) throw new Error("Arquivo de mídia não encontrado.");
  if (!isMediaAssetFile(target)) {
    throw new Error("Tipo de arquivo não permitido neste endpoint de mídia.");
  }
  const info = await stat(target).catch(() => undefined);
  if (!info?.isFile()) throw new Error("Arquivo de mídia não encontrado.");
  return target;
}

function defaultMediaRoots(taskCwd?: string): { label: string; path: string }[] {
  const rawCandidates: { label: string; path?: string }[] = [
    { label: "Pasta da conversa", path: taskCwd },
    {
      label: "Entregas (VM)",
      path:
        process.env.CODEBIT_DELIVERABLES_DIR ||
        (existsSync("/tmp/codebit-deliverables")
          ? "/tmp/codebit-deliverables"
          : undefined),
    },
    {
      label: "Workspace",
      path:
        process.env.CODEBIT_WORKSPACE_DIR ||
        (existsSync("/content/workspace") ? "/content/workspace" : undefined),
    },
    {
      label: "Drive · Entregas",
      path: existsSync("/content/drive/MyDrive/CodebitCloud/deliverables")
        ? "/content/drive/MyDrive/CodebitCloud/deliverables"
        : undefined,
    },
    { label: "Home", path: homedir() },
  ];
  const seen = new Set<string>();
  const roots: { label: string; path: string }[] = [];
  for (const item of rawCandidates) {
    if (!item.path) continue;
    const full = resolve(item.path);
    const key = process.platform === "win32" ? full.toLowerCase() : full;
    if (seen.has(key) || !existsSync(full)) continue;
    seen.add(key);
    roots.push({ label: item.label, path: full });
  }
  return roots;
}

export async function listMediaDirectory(
  rawDir?: string,
  taskCwd?: string,
): Promise<MediaDirListing> {
  const roots = defaultMediaRoots(taskCwd);
  const target = rawDir?.trim()
    ? resolve(rawDir.trim())
    : roots[0]?.path || homedir();
  const info = await stat(target).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new Error(`Pasta não encontrada: ${target}`);
  }
  const rawEntries = await readdir(target, { withFileTypes: true });
  const dirs: MediaDirEntry[] = [];
  const files: MediaDirEntry[] = [];
  for (const entry of rawEntries) {
    if (entry.name.startsWith(".") && entry.name !== ".quadro") continue;
    const full = join(target, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      dirs.push({ name: entry.name, path: full, kind: "dir" });
      continue;
    }
    const kind = mediaKind(entry.name);
    if (!kind) continue;
    const st = await stat(full).catch(() => undefined);
    if (!st?.isFile()) continue;
    files.push({
      name: entry.name,
      path: full,
      kind,
      size: st.size,
      mtimeMs: st.mtimeMs,
    });
  }
  dirs.sort((a, b) => naturalSort(a.name, b.name));
  // Show most recently generated/modified renders and GLBs first.
  files.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
  const parentDir = dirname(target);
  return {
    path: target,
    parent: parentDir && parentDir !== target ? parentDir : undefined,
    roots,
    entries: [...dirs, ...files].slice(0, 400),
  };
}
