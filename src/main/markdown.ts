import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { capture } from "./process";
import { mentionedPath, resolveMention } from "./mentions";
import type { MarkdownAssociation, MarkdownDocument } from "../shared/types";

export const MAX_MARKDOWN_BYTES = 2_000_000;
const PROGID = "Codebit.Markdown";
const EXTENSIONS = [".md", ".markdown"];

export function isMarkdownFile(path: string) {
  return /\.(?:md|markdown|mdx)$/i.test(path.trim());
}

// Reads a Markdown file anywhere the user or chat pointed to, capped at 2 MB.
// Only Markdown extensions are allowed so arbitrary files cannot be read here.
export async function readMarkdownFile(
  raw: string,
  base?: string,
): Promise<MarkdownDocument> {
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
  if (!isMarkdownFile(target))
    throw new Error("Apenas arquivos Markdown (.md) podem ser abertos aqui.");
  const info = await stat(target).catch(() => undefined);
  if (!info || !info.isFile())
    throw new Error(`Arquivo não encontrado: ${target}`);
  if (info.size > MAX_MARKDOWN_BYTES)
    throw new Error("Prévia limitada a arquivos de até 2 MB.");
  if (!rel && base) {
    const r = relative(base, target);
    if (r && !r.startsWith("..") && !isAbsolute(r)) rel = r;
  }
  const text = await readFile(target, "utf8");
  return {
    path: target,
    name: basename(target),
    text,
    relative: rel,
    mtimeMs: info.mtimeMs,
  };
}

// Extracts the first existing Markdown file passed on the command line (e.g.
// double-click / "Open with Codebit" on Windows, or second-instance launch).
export function markdownArg(
  argv: string[],
  isPackaged: boolean,
  cwd = process.cwd(),
): string | undefined {
  const start = isPackaged ? 1 : 1;
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i]?.trim();
    if (!arg || arg.startsWith("-")) continue;
    // Strip optional quotes passed by some shells.
    const unquoted = arg.replace(/^"(.*)"$/, "$1");
    if (!isMarkdownFile(unquoted)) continue;
    try {
      const resolved = mentionedPath(cwd, unquoted);
      if (existsSync(resolved)) return resolved;
    } catch {
      // Ignore malformed URIs/paths in argv.
    }
  }
  return undefined;
}

export function markdownOpenCommand(opts: {
  execPath: string;
  appPath: string;
  isPackaged: boolean;
  portableExe?: string;
}) {
  if (opts.portableExe) return `"${resolve(opts.portableExe)}" "%1"`;
  if (opts.isPackaged) return `"${resolve(opts.execPath)}" "%1"`;
  return `"${resolve(opts.execPath)}" "${resolve(opts.appPath)}" "%1"`;
}

async function reg(args: string[]) {
  return capture("reg", args, undefined, 8000);
}

async function regDefault(key: string): Promise<string | undefined> {
  const r = await reg(["query", key, "/ve"]);
  if (r.code !== 0) return undefined;
  const match = r.stdout.match(/REG_(?:EXPAND_)?SZ\s+(.+)$/im);
  return match?.[1]?.trim();
}

export async function markdownAssociationStatus(): Promise<MarkdownAssociation> {
  if (process.platform !== "win32")
    return { supported: false, associated: false };
  const [extProgId, command] = await Promise.all([
    regDefault("HKCU\\Software\\Classes\\.md"),
    regDefault(`HKCU\\Software\\Classes\\${PROGID}\\shell\\open\\command`),
  ]);
  return {
    supported: true,
    associated: extProgId === PROGID && !!command,
    command,
  };
}

export async function registerMarkdownAssociation(opts: {
  execPath: string;
  appPath: string;
  isPackaged: boolean;
  portableExe?: string;
  iconPath?: string;
}): Promise<MarkdownAssociation> {
  if (process.platform !== "win32")
    throw new Error("A associação de arquivos .md só está disponível no Windows.");
  const command = markdownOpenCommand(opts);
  const ops: string[][] = [
    [
      "add",
      `HKCU\\Software\\Classes\\${PROGID}`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      "Documento Markdown (Codebit)",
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
  for (const ext of EXTENSIONS) {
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
        r.stderr.trim() || "Não foi possível registrar a associação de .md no Windows.",
      );
  }
  // Ask Windows Explorer to refresh file associations without restarting it.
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
  return markdownAssociationStatus();
}

export async function unregisterMarkdownAssociation(): Promise<MarkdownAssociation> {
  if (process.platform !== "win32")
    return { supported: false, associated: false };
  for (const ext of EXTENSIONS) {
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
  return markdownAssociationStatus();
}
