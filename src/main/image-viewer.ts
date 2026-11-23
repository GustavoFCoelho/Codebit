import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { capture } from "./process";
import { mentionedPath, resolveMention } from "./mentions";
import { markdownOpenCommand } from "./markdown";
import type { ImageAssociation, ImageDocument } from "../shared/types";

export const MAX_IMAGE_VIEWER_BYTES = 50_000_000;
export const MAX_IMAGE_SIBLINGS = 500;

const PROGID = "Codebit.Image";
export const IMAGE_ASSOCIATION_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".svg",
  ".ico",
  ".avif",
] as const;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;

export function isImageFile(path: string) {
  return IMAGE_EXT_RE.test(path.trim());
}

const naturalSort = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

async function listSiblingImages(target: string): Promise<string[]> {
  const dir = dirname(target);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const names = entries
      .filter((e) => e.isFile() && isImageFile(e.name))
      .map((e) => e.name)
      .sort(naturalSort);
    const full = names.map((name) => join(dir, name));
    if (full.length <= MAX_IMAGE_SIBLINGS) return full;
    // Keep a balanced window centered around the currently opened image.
    const idx = full.findIndex(
      (p) => p.toLowerCase() === target.toLowerCase(),
    );
    if (idx < 0) return full.slice(0, MAX_IMAGE_SIBLINGS);
    const half = Math.floor(MAX_IMAGE_SIBLINGS / 2);
    const start = Math.max(
      0,
      Math.min(idx - half, full.length - MAX_IMAGE_SIBLINGS),
    );
    return full.slice(start, start + MAX_IMAGE_SIBLINGS);
  } catch {
    return [target];
  }
}

// Reads image metadata and sibling list anywhere the user or chat pointed to,
// capped at 50 MB. Only image extensions are allowed so arbitrary files cannot
// be inspected through this endpoint.
export async function readImageDocument(
  raw: string,
  base?: string,
): Promise<ImageDocument> {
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
  if (!target)
    throw new Error(
      `Arquivo não encontrado: ${raw}. Ele pode ter sido movido, apagado ou ainda não ter sido criado.`,
    );
  if (!isImageFile(target))
    throw new Error("Apenas arquivos de imagem podem ser abertos aqui.");
  const info = await stat(target).catch(() => undefined);
  if (!info || !info.isFile())
    throw new Error(`Arquivo não encontrado: ${target}`);
  if (info.size > MAX_IMAGE_VIEWER_BYTES)
    throw new Error("Visualização limitada a imagens de até 50 MB.");
  if (!rel && base) {
    const r = relative(base, target);
    if (r && !r.startsWith("..") && !isAbsolute(r)) rel = r;
  }
  const siblings = await listSiblingImages(target);
  const idx = siblings.findIndex(
    (p) => p.toLowerCase() === target.toLowerCase(),
  );
  const resolvedSiblings = idx >= 0 ? siblings : [target];
  return {
    path: target,
    name: basename(target),
    ext: extname(target).toLowerCase(),
    relative: rel,
    size: info.size,
    mtimeMs: info.mtimeMs,
    siblings: resolvedSiblings,
    index: idx >= 0 ? idx : 0,
  };
}

// Extracts the first existing image file passed on the command line (e.g.
// double-click / "Open with Codebit" on Windows, or second-instance launch).
export function imageArg(
  argv: string[],
  _isPackaged: boolean,
  cwd = process.cwd(),
): string | undefined {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]?.trim();
    if (!arg || arg.startsWith("-")) continue;
    const unquoted = arg.replace(/^"(.*)"$/, "$1");
    if (!isImageFile(unquoted)) continue;
    try {
      const resolved = mentionedPath(cwd, unquoted);
      if (existsSync(resolved)) return resolved;
    } catch {
      // Ignore malformed URIs/paths in argv.
    }
  }
  return undefined;
}

export const imageOpenCommand = markdownOpenCommand;

async function reg(args: string[]) {
  return capture("reg", args, undefined, 8000);
}

async function regDefault(key: string): Promise<string | undefined> {
  const r = await reg(["query", key, "/ve"]);
  if (r.code !== 0) return undefined;
  const match = r.stdout.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/im);
  return match?.[1]?.trim();
}

export async function imageAssociationStatus(): Promise<ImageAssociation> {
  if (process.platform !== "win32")
    return { supported: false, associated: false };
  const [pngProgId, jpgProgId, command] = await Promise.all([
    regDefault("HKCU\\Software\\Classes\\.png"),
    regDefault("HKCU\\Software\\Classes\\.jpg"),
    regDefault(`HKCU\\Software\\Classes\\${PROGID}\\shell\\open\\command`),
  ]);
  return {
    supported: true,
    associated: (pngProgId === PROGID || jpgProgId === PROGID) && !!command,
    command,
  };
}

export async function registerImageAssociation(opts: {
  execPath: string;
  appPath: string;
  isPackaged: boolean;
  portableExe?: string;
  iconPath?: string;
}): Promise<ImageAssociation> {
  if (process.platform !== "win32")
    throw new Error("A associação de imagens só está disponível no Windows.");
  const command = imageOpenCommand(opts);
  const ops: string[][] = [
    [
      "add",
      `HKCU\\Software\\Classes\\${PROGID}`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      "Imagem (Codebit)",
      "/f",
    ],
    [
      "add",
      `HKCU\\Software\\Classes\\${PROGID}\\shell\\open\\command`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      command,
      "/f",
    ],
  ];
  if (opts.iconPath && existsSync(opts.iconPath)) {
    ops.push([
      "add",
      `HKCU\\Software\\Classes\\${PROGID}\\DefaultIcon`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      `"${opts.iconPath}",0`,
      "/f",
    ]);
  }
  for (const ext of IMAGE_ASSOCIATION_EXTENSIONS) {
    ops.push([
      "add",
      `HKCU\\Software\\Classes\\${ext}`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      PROGID,
      "/f",
    ]);
    ops.push([
      "add",
      `HKCU\\Software\\Classes\\${ext}\\OpenWithProgids`,
      "/v",
      PROGID,
      "/t",
      "REG_NONE",
      "/f",
    ]);
  }
  for (const args of ops) {
    const r = await reg(args);
    if (r.code !== 0)
      throw new Error(
        r.stderr.trim() ||
          "Não foi possível registrar a associação de imagens no Windows.",
      );
  }
  await capture(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      "Add-Type -Namespace Codebit -Name Shell -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int id, uint flags, IntPtr a, IntPtr b);'; [Codebit.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)",
    ],
    undefined,
    5000,
  ).catch(() => {});
  return imageAssociationStatus();
}

export async function unregisterImageAssociation(): Promise<ImageAssociation> {
  if (process.platform !== "win32")
    return { supported: false, associated: false };
  for (const ext of IMAGE_ASSOCIATION_EXTENSIONS) {
    const current = await regDefault(`HKCU\\Software\\Classes\\${ext}`);
    if (current === PROGID)
      await reg(["delete", `HKCU\\Software\\Classes\\${ext}`, "/ve", "/f"]);
    await reg([
      "delete",
      `HKCU\\Software\\Classes\\${ext}\\OpenWithProgids`,
      "/v",
      PROGID,
      "/f",
    ]);
  }
  await reg(["delete", `HKCU\\Software\\Classes\\${PROGID}`, "/f"]);
  return imageAssociationStatus();
}
