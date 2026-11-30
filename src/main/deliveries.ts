import { copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import type {
  DeliveryGroup,
  ProjectDeliveries,
  ProjectDelivery,
} from "../shared/types";

// A delivery project's folder (on the cloud VM, inside Google Drive) holds only
// what was handed over on purpose: the current version of each delivery and
// exactly one previous version. Work files never live there.
//
//   <projeto>/entregas/<nome>-v3.blend           current version
//   <projeto>/anterior/entregas/<nome>-v2.blend  the one previous version
//   <projeto>/pecas/…  <projeto>/scripts/…       reusable pieces and scripts
export const DELIVERY_FOLDERS: Record<DeliveryGroup, string> = {
  entrega: "entregas",
  peca: "pecas",
  script: "scripts",
};
export const PREVIOUS_FOLDER = "anterior";
export const deliveryGroups = Object.keys(DELIVERY_FOLDERS) as DeliveryGroup[];

// Files that only exist while something is being built. Google Drive takes
// about two files per second whatever their size, so these are what fills it.
const BUILD_EXTENSIONS = new Set([
  ".blend1",
  ".blend2",
  ".tmp",
  ".temp",
  ".log",
  ".pyc",
  ".pyo",
  ".bak",
  ".swp",
  ".part",
  ".crdownload",
  ".lock",
  ".cache",
]);
const DOUBLE_EXTENSIONS = [".tar.gz", ".tar.zst", ".tar.xz", ".tar.bz2"];
const SCRIPT_MAX_BYTES = 5 * 1024 * 1024;
// A project is a handful of deliveries, never a dump of many small files.
const MAX_NAMES_PER_GROUP = 300;
const USAGE_MAX_ENTRIES = 5000;

function cleanName(raw: string, max: number, what: string) {
  const clean = raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!clean) throw new Error(`Informe um nome válido para ${what}.`);
  if (clean.length > max)
    throw new Error(`O nome de ${what} deve ter até ${max} caracteres.`);
  return clean;
}
// The folder a project created by name gets inside Codebit's projects folder.
export function projectFolderName(name: string) {
  return cleanName(name, 60, "o projeto");
}
export function deliveryName(name: string) {
  return cleanName(name, 80, "a entrega");
}
function fileExt(file: string) {
  const lower = file.toLowerCase();
  const double = DOUBLE_EXTENSIONS.find((e) => lower.endsWith(e));
  return double ? file.slice(-double.length) : extname(file);
}
function parseVersioned(file: string) {
  const ext = fileExt(file);
  const stem = ext ? file.slice(0, -ext.length) : file;
  const m = /^(.+)-v(\d{1,6})$/.exec(stem);
  return m ? { name: m[1], version: Number(m[2]), ext, file } : undefined;
}
type Versioned = NonNullable<ReturnType<typeof parseVersioned>> & {
  size: number;
  mtime: string;
};
async function versionedFiles(dir: string): Promise<Versioned[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: Versioned[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const parsed = parseVersioned(entry.name);
    if (!parsed) continue;
    const info = await stat(join(dir, entry.name)).catch(() => undefined);
    if (!info) continue;
    found.push({ ...parsed, size: info.size, mtime: info.mtime.toISOString() });
  }
  return found;
}
const folderOf = (project: string, group: DeliveryGroup) =>
  join(project, DELIVERY_FOLDERS[group]);
const previousFolderOf = (project: string, group: DeliveryGroup) =>
  join(project, PREVIOUS_FOLDER, DELIVERY_FOLDERS[group]);
const posix = (...parts: string[]) => parts.join("/");

function inside(parent: string, child: string) {
  const rel = relative(resolve(parent), resolve(child));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

async function usage(project: string) {
  let files = 0;
  let bytes = 0;
  let seen = 0;
  const walk = async (dir: string, depth: number) => {
    if (depth > 6 || seen > USAGE_MAX_ENTRIES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (++seen > USAGE_MAX_ENTRIES) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile()) {
        files++;
        bytes += (await stat(full).catch(() => undefined))?.size ?? 0;
      }
    }
  };
  await walk(project, 0);
  return { files, bytes };
}

// What the project holds, read from the folder itself: the folder is the truth
// even after the database was restored from an older backup.
export async function listDeliveries(
  projectId: string,
  projectPath: string,
): Promise<ProjectDeliveries> {
  const items: ProjectDelivery[] = [];
  let recognized = 0;
  for (const group of deliveryGroups) {
    const current = await versionedFiles(folderOf(projectPath, group));
    const previous = await versionedFiles(previousFolderOf(projectPath, group));
    recognized += current.length + previous.length;
    for (const name of new Set(current.map((f) => f.name))) {
      const latest = current
        .filter((f) => f.name === name)
        .sort((a, b) => b.version - a.version)[0];
      const before = previous
        .filter((f) => f.name === name && f.version < latest.version)
        .sort((a, b) => b.version - a.version)[0];
      items.push({
        name,
        group,
        version: latest.version,
        file: posix(DELIVERY_FOLDERS[group], latest.file),
        size: latest.size,
        updatedAt: latest.mtime,
        ...(before
          ? {
              previous: {
                version: before.version,
                file: posix(PREVIOUS_FOLDER, DELIVERY_FOLDERS[group], before.file),
                size: before.size,
              },
            }
          : {}),
      });
    }
  }
  items.sort(
    (a, b) =>
      deliveryGroups.indexOf(a.group) - deliveryGroups.indexOf(b.group) ||
      a.name.localeCompare(b.name),
  );
  const total = await usage(projectPath);
  return {
    projectId,
    path: projectPath,
    items,
    files: total.files,
    bytes: total.bytes,
    // Anything that did not come in as a delivery: written straight into the folder.
    strayFiles: Math.max(0, total.files - recognized),
  };
}

export interface DeliverInput {
  // Absolute path of the finished file, wherever the agent built it.
  source: string;
  name?: string;
  group?: DeliveryGroup;
}
export interface DeliverResult {
  delivery: ProjectDelivery;
  // Versions that left the project to keep a single previous one.
  removed: string[];
}

// Puts a finished file into the project as the next version of a delivery.
// The new file is in place before the old one moves, so a failure halfway never
// leaves the project without its current version.
export async function deliverFile(
  projectPath: string,
  input: DeliverInput,
): Promise<DeliverResult> {
  const group = input.group ?? "entrega";
  if (!deliveryGroups.includes(group))
    throw new Error("Tipo de entrega inválido: use entrega, peca ou script.");
  const project = await stat(projectPath).catch(() => undefined);
  if (!project?.isDirectory())
    throw new Error(
      `Pasta do projeto não encontrada: ${projectPath}. Na VM, confira se o Google Drive está montado.`,
    );
  const source = resolve(input.source);
  const info = await stat(source).catch(() => undefined);
  if (!info)
    throw new Error(`Arquivo não encontrado: ${source}`);
  if (!info.isFile())
    throw new Error(
      "Entregue um arquivo por vez. Para vários arquivos, junte-os em um pacote (.zip) e entregue o pacote.",
    );
  if (!info.size) throw new Error("O arquivo está vazio.");
  if (inside(projectPath, source))
    throw new Error(
      "Este arquivo já está dentro do projeto. Entregue o arquivo gerado na sua pasta de trabalho.",
    );
  const ext = fileExt(basename(source));
  if (BUILD_EXTENSIONS.has(ext.toLowerCase()))
    throw new Error(
      `Arquivos ${ext} são de construção e não entram no projeto. Entregue apenas o arquivo final.`,
    );
  if (group === "script" && info.size > SCRIPT_MAX_BYTES)
    throw new Error("Scripts de referência devem ter até 5 MB.");
  const stem = ext ? basename(source).slice(0, -ext.length) : basename(source);
  const name = deliveryName(
    input.name?.trim() || stem.replace(/[-_ .]v\d+$/i, "") || stem,
  );

  const folder = folderOf(projectPath, group);
  const previousFolder = previousFolderOf(projectPath, group);
  const current = await versionedFiles(folder);
  const previous = await versionedFiles(previousFolder);
  const mine = (f: Versioned) => f.name === name;
  if (
    !current.some(mine) &&
    new Set(current.map((f) => f.name)).size >= MAX_NAMES_PER_GROUP
  )
    throw new Error(
      `O projeto já tem ${MAX_NAMES_PER_GROUP} itens em ${DELIVERY_FOLDERS[group]}. Um projeto guarda entregas, não arquivos de trabalho: reúna os arquivos em um pacote ou remova o que não é mais usado.`,
    );
  const version =
    Math.max(0, ...[...current, ...previous].filter(mine).map((f) => f.version)) + 1;
  const file = `${name}-v${version}${ext}`;
  await mkdir(folder, { recursive: true });
  const partial = join(folder, `.${file}.parcial`);
  try {
    await copyFile(source, partial);
    await rename(partial, join(folder, file));
  } catch (e) {
    await rm(partial, { force: true }).catch(() => {});
    throw new Error(
      `Não foi possível gravar a entrega no projeto: ${(e as Error).message}`,
    );
  }

  // From here on the new version is safe; the rest only tidies up.
  const removed: string[] = [];
  const older = current.filter(mine).sort((a, b) => b.version - a.version);
  const keep = older[0];
  if (keep) {
    await mkdir(previousFolder, { recursive: true });
    await rename(join(folder, keep.file), join(previousFolder, keep.file));
  }
  for (const stale of older.slice(1)) {
    await rm(join(folder, stale.file), { force: true });
    removed.push(posix(DELIVERY_FOLDERS[group], stale.file));
  }
  for (const stale of previous.filter(mine)) {
    if (keep || stale.version < Math.max(...previous.filter(mine).map((f) => f.version))) {
      await rm(join(previousFolder, stale.file), { force: true });
      removed.push(posix(PREVIOUS_FOLDER, DELIVERY_FOLDERS[group], stale.file));
    }
  }
  const kept = keep
    ? keep
    : previous.filter(mine).sort((a, b) => b.version - a.version)[0];
  return {
    delivery: {
      name,
      group,
      version,
      file: posix(DELIVERY_FOLDERS[group], file),
      size: info.size,
      updatedAt: new Date().toISOString(),
      ...(kept
        ? {
            previous: {
              version: kept.version,
              file: posix(PREVIOUS_FOLDER, DELIVERY_FOLDERS[group], kept.file),
              size: kept.size,
            },
          }
        : {}),
    },
    removed,
  };
}
