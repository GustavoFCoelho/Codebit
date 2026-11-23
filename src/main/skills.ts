import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import type { ManagedSkill, ManagedSkillStatus, Task } from "../shared/types";
import type { Store } from "./store";
import { within } from "./workspace";

const RECORD_KIND = "managed-skill";
const MAX_RESOURCE_BYTES = 512_000;
const SCRIPT_EXT = /\.(?:py|js|mjs|cjs|ts|sh|ps1|bat|cmd)$/i;

interface StoredSkill {
  id: string;
  group: string;
  status: ManagedSkillStatus;
  global: boolean;
  projectIds: string[];
  origin?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export function slugifySkill(raw: string) {
  const slug = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "skill";
}

export function inferSkillGroup(id: string) {
  const low = id.toLowerCase();
  if (low.startsWith("blender-") || low.includes("blender")) return "Blender";
  if (low.startsWith("arcane-")) return "Arcane";
  if (
    low.includes("video") ||
    low.includes("youtube") ||
    low.includes("ffmpeg") ||
    low.includes("remotion") ||
    low.includes("davinci")
  )
    return "Vídeo";
  if (
    low.includes("linkedin") ||
    low.includes("resume") ||
    low.includes("interview") ||
    low.includes("career") ||
    low.includes("job")
  )
    return "LinkedIn";
  if (
    low.includes("game") ||
    low.includes("blockbench") ||
    low.includes("er-mod") ||
    low.includes("yugioh") ||
    low.includes("godot") ||
    low.includes("unity") ||
    low.includes("unreal")
  )
    return "Jogos";
  return "Geral";
}

export function parseSkillFrontmatter(text: string, fallbackName: string) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (key: string) => {
    const m = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(fm);
    if (!m) return "";
    const val = m[1].trim();
    if (val === ">" || val === "|") {
      // Multi-line YAML scalar: collect following indented lines.
      const after = fm.slice(m.index + m[0].length);
      const lines: string[] = [];
      for (const line of after.split(/\r?\n/).slice(1)) {
        if (/^[ \t]+/.test(line)) lines.push(line.trim());
        else if (!line.trim()) continue;
        else break;
      }
      return lines.join(" ").trim();
    }
    return val.replace(/^["']|["']$/g, "").trim();
  };
  const name = field("name") || fallbackName;
  const description = field("description");
  const lines = text ? text.split(/\r?\n/).length : 0;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const tokens = Math.ceil(words * 1.33);
  return { name, description, lines, tokens };
}

function detectScriptsSync(dir: string): boolean {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && e.name.toLowerCase() === "scripts") {
        const sub = readdirSync(join(dir, e.name));
        if (sub.length > 0) return true;
      }
      if (e.isFile() && SCRIPT_EXT.test(e.name)) return true;
    }
  } catch {}
  return false;
}

async function listSkillFiles(root: string, maxFiles = 100): Promise<string[]> {
  const found: string[] = [];
  async function walk(cur: string, depth: number) {
    if (depth > 4 || found.length >= maxFiles) return;
    const entries = await readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (found.length >= maxFiles) return;
      if (e.name === ".git" || e.name === "node_modules" || e.name === "__pycache__")
        continue;
      const full = join(cur, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (e.isFile()) found.push(relative(root, full).replace(/\\/g, "/"));
    }
  }
  await walk(root, 0);
  return found.sort();
}

export class SkillVault {
  readonly root: string;

  constructor(private store: Store) {
    this.root = join(store.root, "skills");
    mkdirSync(this.root, { recursive: true });
    this.sync();
  }

  // Reconciles folders inside userData/skills with metadata stored in SQLite.
  // Folders discovered on disk without a record start in the library with
  // global=false and projectIds=[] so nothing pollutes prompts automatically.
  sync(): ManagedSkill[] {
    mkdirSync(this.root, { recursive: true });
    const stored = new Map(
      this.store.all<StoredSkill>(RECORD_KIND).map((s) => [s.id, s]),
    );
    const onDisk = new Set<string>();
    const entries = readdirSync(this.root, { withFileTypes: true });
    const now = new Date().toISOString();
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = join(this.root, e.name);
      const skillPath = join(dir, "SKILL.md");
      if (!existsSync(skillPath)) continue;
      onDisk.add(e.name);
      if (!stored.has(e.name)) {
        const record: StoredSkill = {
          id: e.name,
          group: inferSkillGroup(e.name),
          status: "library",
          global: false,
          projectIds: [],
          origin: "Cofre local",
          createdAt: now,
          updatedAt: now,
        };
        this.store.put(RECORD_KIND, record);
        stored.set(e.name, record);
      }
    }
    for (const id of stored.keys()) {
      if (!onDisk.has(id)) this.store.delete(RECORD_KIND, id);
    }
    return this.list();
  }

  private hydrate(record: StoredSkill): ManagedSkill | undefined {
    const dir = join(this.root, record.id);
    const path = join(dir, "SKILL.md");
    if (!existsSync(path)) return undefined;
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
    const parsed = parseSkillFrontmatter(text, record.id);
    return {
      ...record,
      name: parsed.name,
      description: parsed.description,
      path,
      dir,
      tokens: parsed.tokens,
      lines: parsed.lines,
      hasScripts: detectScriptsSync(dir),
    };
  }

  list(): ManagedSkill[] {
    const result: ManagedSkill[] = [];
    for (const rec of this.store.all<StoredSkill>(RECORD_KIND)) {
      const hydrated = this.hydrate(rec);
      if (hydrated) result.push(hydrated);
    }
    return result.sort(
      (a, b) =>
        a.group.localeCompare(b.group, "pt-BR") ||
        a.name.localeCompare(b.name, "pt-BR"),
    );
  }

  get(id: string): ManagedSkill {
    const rec = this.store.get<StoredSkill>(RECORD_KIND, id);
    const hydrated = this.hydrate(rec);
    if (!hydrated) throw new Error(`Skill não encontrada: ${id}`);
    return hydrated;
  }

  // Exact skills exposed to an agent session.
  // Explicit task.skillIds overrides project/global defaults (allowing [] for
  // clean control sessions and allowing "testing" skills during evaluation).
  activeForTask(task: Pick<Task, "projectId" | "skillIds">): ManagedSkill[] {
    const all = this.list();
    if (task.skillIds !== undefined) {
      const wanted = new Set(task.skillIds);
      return all.filter((s) => wanted.has(s.id));
    }
    return all.filter(
      (s) =>
        s.status === "library" &&
        (s.global || (!!task.projectId && s.projectIds.includes(task.projectId))),
    );
  }

  // Minimal 1-line-per-skill index injected into guidelines only when the task
  // has active Codebit skills. Keeps context lean via progressive disclosure.
  promptCatalog(task: Pick<Task, "projectId" | "skillIds">): string {
    const active = this.activeForTask(task);
    if (!active.length) return "";
    const lines = active.map((s) => {
      const desc = s.description
        ? s.description.replace(/\s+/g, " ").slice(0, 180)
        : "Sem descrição";
      return `- ${s.id} (${s.group}${s.hasScripts ? ", com scripts" : ""}): ${desc}`;
    });
    return `Skills do Codebit disponíveis nesta tarefa (leia sob demanda com codebit_skills → skill_read; não altere arquivos da pasta da skill):\n${lines.join("\n")}`;
  }

  async read(id: string) {
    const skill = this.get(id);
    const [content, files] = await Promise.all([
      readFile(skill.path, "utf8"),
      listSkillFiles(skill.dir),
    ]);
    return {
      ...skill,
      content,
      files: files.filter((f) => f !== "SKILL.md"),
    };
  }

  async readFile(id: string, relativePath: string) {
    const skill = this.get(id);
    const target = await within(skill.dir, relativePath);
    const info = await stat(target);
    if (!info.isFile())
      throw new Error(`Arquivo não encontrado na skill: ${relativePath}`);
    if (info.size > MAX_RESOURCE_BYTES)
      throw new Error("Arquivo auxiliar da skill excede 512 KB.");
    return {
      id: skill.id,
      path: relative(skill.dir, target).replace(/\\/g, "/"),
      absolutePath: target,
      content: await readFile(target, "utf8"),
    };
  }

  private uniqueId(preferred: string) {
    const base = slugifySkill(preferred);
    let candidate = base;
    let n = 2;
    while (existsSync(join(this.root, candidate))) {
      candidate = `${base}-${n++}`;
    }
    return candidate;
  }

  async create(input: {
    name: string;
    description?: string;
    group?: string;
    status?: ManagedSkillStatus;
    body?: string;
    content?: string;
    origin?: string;
    note?: string;
  }): Promise<ManagedSkill> {
    const name = input.name.trim();
    if (!name) throw new Error("Informe um nome para a skill.");
    const id = this.uniqueId(name);
    const dir = join(this.root, id);
    await mkdir(dir, { recursive: true });
    const desc = (input.description ?? "").trim().replace(/\r?\n/g, " ");
    const content = input.content?.trim()
      ? input.content
      : [
          "---",
          `name: ${name}`,
          `description: ${JSON.stringify(desc)}`,
          "---",
          "",
          `# ${name}`,
          "",
          (input.body ?? "").trim() || "Descreva aqui as instruções objetivas desta skill.",
          "",
        ].join("\n");
    await writeFile(join(dir, "SKILL.md"), content, "utf8");
    const now = new Date().toISOString();
    const record: StoredSkill = {
      id,
      group: input.group?.trim() || inferSkillGroup(id),
      status: input.status ?? "testing",
      global: false,
      projectIds: [],
      origin: input.origin ?? "Criada no Codebit",
      note: input.note?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(RECORD_KIND, record);
    return this.get(id);
  }

  async update(
    id: string,
    patch: {
      group?: string;
      status?: ManagedSkillStatus;
      global?: boolean;
      projectIds?: string[];
      note?: string;
      content?: string;
    },
  ): Promise<ManagedSkill> {
    const current = this.store.get<StoredSkill>(RECORD_KIND, id);
    const skillPath = join(this.root, id, "SKILL.md");
    if (!existsSync(skillPath)) throw new Error(`Skill não encontrada: ${id}`);
    if (patch.content !== undefined) {
      await writeFile(skillPath, patch.content, "utf8");
    }
    const next: StoredSkill = {
      ...current,
      ...(patch.group !== undefined
        ? { group: patch.group.trim() || "Geral" }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.global !== undefined ? { global: patch.global } : {}),
      ...(patch.projectIds !== undefined
        ? { projectIds: [...new Set(patch.projectIds)] }
        : {}),
      ...(patch.note !== undefined ? { note: patch.note.trim() || undefined } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.store.put(RECORD_KIND, next);
    return this.get(id);
  }

  setGroupScope(
    group: string,
    opts: { projectId?: string; global?: boolean; enabled: boolean },
  ): ManagedSkill[] {
    const now = new Date().toISOString();
    const targets = this.store
      .all<StoredSkill>(RECORD_KIND)
      .filter((s) => s.group === group && s.status === "library");
    for (const s of targets) {
      let nextGlobal = s.global;
      let nextProjects = [...s.projectIds];
      if (opts.global) {
        nextGlobal = opts.enabled;
      } else if (opts.projectId) {
        nextProjects = opts.enabled
          ? [...new Set([...nextProjects, opts.projectId])]
          : nextProjects.filter((p) => p !== opts.projectId);
      }
      this.store.put(RECORD_KIND, {
        ...s,
        global: nextGlobal,
        projectIds: nextProjects,
        updatedAt: now,
      });
    }
    return this.list();
  }

  // Imports either a single skill folder (containing SKILL.md) or a parent
  // folder containing multiple skill subdirectories (e.g. a cloned repo's skills/).
  async importFromPath(
    sourcePath: string,
    opts: {
      group?: string;
      status?: ManagedSkillStatus;
      origin?: string;
    } = {},
  ): Promise<ManagedSkill[]> {
    const resolved = resolve(sourcePath);
    if (!existsSync(resolved))
      throw new Error(`Caminho não encontrado: ${sourcePath}`);
    const st = statSync(resolved);
    const rootDir = st.isFile() && basename(resolved) === "SKILL.md"
      ? resolve(resolved, "..")
      : resolved;

    const dirs: string[] = [];
    if (existsSync(join(rootDir, "SKILL.md"))) {
      dirs.push(rootDir);
    } else {
      // Scan direct children and an optional nested "skills/" subdirectory.
      const scanRoots = [rootDir];
      if (existsSync(join(rootDir, "skills"))) scanRoots.push(join(rootDir, "skills"));
      const seen = new Set<string>();
      for (const sr of scanRoots) {
        for (const e of await readdir(sr, { withFileTypes: true }).catch(() => [])) {
          if (!e.isDirectory()) continue;
          const candidate = join(sr, e.name);
          if (existsSync(join(candidate, "SKILL.md")) && !seen.has(candidate)) {
            seen.add(candidate);
            dirs.push(candidate);
          }
        }
      }
    }

    if (!dirs.length)
      throw new Error(
        "Nenhum arquivo SKILL.md encontrado nesta pasta (nem nas subpastas imediatas).",
      );

    const imported: ManagedSkill[] = [];
    const now = new Date().toISOString();
    for (const srcDir of dirs) {
      const id = this.uniqueId(basename(srcDir));
      const destDir = join(this.root, id);
      await cp(srcDir, destDir, {
        recursive: true,
        dereference: true,
        filter: (p) => !/[\\/](?:\.git|node_modules|__pycache__)(?:[\\/]|$)/.test(p),
      });
      const record: StoredSkill = {
        id,
        group: opts.group?.trim() || inferSkillGroup(id),
        status: opts.status ?? "testing",
        global: false,
        projectIds: [],
        origin: opts.origin ?? srcDir,
        createdAt: now,
        updatedAt: now,
      };
      this.store.put(RECORD_KIND, record);
      imported.push(this.get(id));
    }
    return imported;
  }

  async remove(id: string) {
    const dir = await within(this.root, id).catch(() => undefined);
    if (dir && dir !== this.root) {
      await rm(dir, { recursive: true, force: true });
    }
    this.store.delete(RECORD_KIND, id);
  }

  // Keeps skill projectIds clean when a project is removed from Codebit.
  removeProject(projectId: string) {
    for (const s of this.store.all<StoredSkill>(RECORD_KIND)) {
      if (!s.projectIds.includes(projectId)) continue;
      this.store.put(RECORD_KIND, {
        ...s,
        projectIds: s.projectIds.filter((p) => p !== projectId),
        updatedAt: new Date().toISOString(),
      });
    }
  }
}
