import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import {
  inferSkillGroup,
  parseSkillFrontmatter,
  SkillVault,
} from "../src/main/skills";
import { Runtime } from "../src/main/runtime";
import { ImageBridge } from "../src/main/bridge";
import { codebitInstructions, mcpFor } from "../src/main/extensions";
import { postBridge } from "../src/main/bridge-client";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempRoot() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "codebit-skills-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("Cofre de Skills do Codebit (Fase 1)", () => {
  it("infere grupos e analisa frontmatter YAML (inclusive bloco >)", () => {
    expect(inferSkillGroup("blender-character-rigging")).toBe("Blender");
    expect(inferSkillGroup("arcane-modeling")).toBe("Arcane");
    expect(inferSkillGroup("gameplay-video-analysis")).toBe("Vídeo");
    expect(inferSkillGroup("resume-ats-optimizer")).toBe("LinkedIn");
    expect(inferSkillGroup("img2blockbench")).toBe("Jogos");
    expect(inferSkillGroup("custom-helper")).toBe("Geral");

    const parsed = parseSkillFrontmatter(
      [
        "---",
        "name: anti-slop-ui",
        "description: >",
        "  Enforces clean typography",
        "  and spacing tokens.",
        "---",
        "",
        "# Anti Slop UI",
        "Keep it crisp.",
      ].join("\n"),
      "fallback",
    );
    expect(parsed.name).toBe("anti-slop-ui");
    expect(parsed.description).toBe(
      "Enforces clean typography and spacing tokens.",
    );
    expect(parsed.lines).toBe(9);
    expect(parsed.tokens).toBeGreaterThan(10);
  });

  it("sincroniza skills do disco sem habilitar globalmente por padrão e controla escopo por projeto/grupo/tarefa", async () => {
    const root = await tempRoot();
    const skillDir = join(root, "skills", "blender-rigging");
    await mkdir(join(skillDir, "scripts"), { recursive: true });
    await writeFile(
      join(skillDir, "SKILL.md"),
      "---\nname: blender-rigging\ndescription: Rigging 5.3\n---\n\n# Rigging",
    );
    await writeFile(join(skillDir, "scripts", "check.py"), "print('ok')");

    const store = new Store(root);
    cleanups.push(() => store.close());
    const vault = new SkillVault(store);

    const list = vault.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: "blender-rigging",
      group: "Blender",
      status: "library",
      global: false,
      projectIds: [],
      hasScripts: true,
    });

    // Nothing leaks into prompts before the user explicitly enables it.
    expect(vault.activeForTask({ projectId: "proj-a" })).toEqual([]);
    expect(vault.promptCatalog({ projectId: "proj-a" })).toBe("");

    // Enable the Blender group for proj-a only.
    vault.setGroupScope("Blender", { projectId: "proj-a", enabled: true });
    expect(vault.activeForTask({ projectId: "proj-a" }).map((s) => s.id)).toEqual([
      "blender-rigging",
    ]);
    expect(vault.activeForTask({ projectId: "proj-b" })).toEqual([]);
    expect(vault.promptCatalog({ projectId: "proj-a" })).toContain(
      "blender-rigging (Blender, com scripts): Rigging 5.3",
    );

    // Explicit task.skillIds: [] forces a clean control session without skills.
    expect(
      vault.activeForTask({ projectId: "proj-a", skillIds: [] }),
    ).toEqual([]);

    // Creating a skill in "testing" stays out of regular tasks, but can be
    // explicitly targeted by task.skillIds (ready for Skill Tester).
    const candidate = await vault.create({
      name: "Nova Regra",
      description: "Teste A/B",
      group: "Dev",
      status: "testing",
      body: "Use strict types.",
    });
    expect(candidate.status).toBe("testing");
    expect(vault.activeForTask({ projectId: "proj-a" }).map((s) => s.id)).toEqual([
      "blender-rigging",
    ]);
    expect(
      vault.activeForTask({ projectId: "proj-a", skillIds: [candidate.id] }).map((s) => s.id),
    ).toEqual([candidate.id]);
  });

  it("importa pasta com múltiplas skills, lê recursos com segurança e bloqueia path traversal", async () => {
    const root = await tempRoot();
    const ext = await tempRoot();
    await mkdir(join(ext, "skills", "alpha", "references"), { recursive: true });
    await mkdir(join(ext, "skills", "beta"), { recursive: true });
    await writeFile(
      join(ext, "skills", "alpha", "SKILL.md"),
      "---\nname: alpha\ndescription: First\n---\nBody A",
    );
    await writeFile(
      join(ext, "skills", "alpha", "references", "guide.md"),
      "Guide content",
    );
    await writeFile(
      join(ext, "skills", "beta", "SKILL.md"),
      "---\nname: beta\ndescription: Second\n---\nBody B",
    );

    const store = new Store(root);
    cleanups.push(() => store.close());
    const vault = new SkillVault(store);

    const imported = await vault.importFromPath(ext, { status: "testing" });
    expect(imported.map((s) => s.id).sort()).toEqual(["alpha", "beta"]);

    const full = await vault.read("alpha");
    expect(full.files).toEqual(["references/guide.md"]);
    const ref = await vault.readFile("alpha", "references/guide.md");
    expect(ref.content).toBe("Guide content");

    await expect(vault.readFile("alpha", "../beta/SKILL.md")).rejects.toThrow(
      "fora da pasta",
    );

    await vault.remove("beta");
    expect(vault.list().map((s) => s.id)).toEqual(["alpha"]);
  });

  it("expõe codebit_skills via bridge com isolamento por tarefa e reserva o nome no mcpFor", async () => {
    const root = await tempRoot();
    const store = new Store(root);
    cleanups.push(() => store.close());
    const runtime = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => runtime.close());

    const s1 = await runtime.skills.create({
      name: "skill-permitida",
      description: "Liberada na tarefa",
      group: "Dev",
      status: "library",
      body: "Conteúdo permitido",
    });
    const s2 = await runtime.skills.create({
      name: "skill-privada",
      description: "Não liberada na tarefa",
      group: "Dev",
      status: "library",
      body: "Conteúdo restrito",
    });

    const task = await runtime.createTask({
      title: "Teste skills",
      agent: "codex",
      skillIds: [s1.id],
    });

    const bridge = new ImageBridge(runtime, process.execPath, "noop.js");
    await bridge.start();
    cleanups.push(() => bridge.close());

    const cfg = bridge.config(task.id, "skills");
    const listRes = await postBridge(
      cfg.env.CODEBIT_TOOL_URL,
      cfg.env.CODEBIT_TOOL_TOKEN,
      JSON.stringify({ tool: "skills_list", args: {} }),
      10_000,
    );
    expect(listRes.ok).toBe(true);
    const listed = JSON.parse(listRes.data.content[0].text);
    expect(listed.skills.map((s: any) => s.id)).toEqual([s1.id]);

    const readOk = await postBridge(
      cfg.env.CODEBIT_TOOL_URL,
      cfg.env.CODEBIT_TOOL_TOKEN,
      JSON.stringify({ tool: "skill_read", args: { id: s1.id } }),
      10_000,
    );
    expect(readOk.ok).toBe(true);
    expect(JSON.parse(readOk.data.content[0].text).content).toContain(
      "Conteúdo permitido",
    );

    // Asking for a skill not enabled on this task is rejected.
    const readDenied = await postBridge(
      cfg.env.CODEBIT_TOOL_URL,
      cfg.env.CODEBIT_TOOL_TOKEN,
      JSON.stringify({ tool: "skill_read", args: { id: s2.id } }),
      10_000,
    );
    expect(readDenied.ok).toBe(false);
    expect(readDenied.data.error).toContain("não está habilitada nesta tarefa");

    // Instructions mention codebit_skills only when attached.
    expect(codebitInstructions({})).not.toContain("codebit_skills");
    expect(codebitInstructions({ codebit_skills: cfg })).toContain(
      "codebit_skills",
    );
    expect(() =>
      mcpFor(
        "codex",
        [
          {
            id: "x",
            name: "skills",
            agent: "both",
            enabled: true,
            transport: "http",
            url: "http://127.0.0.1:9999",
          },
        ],
        {},
      ),
    ).toThrow("reservados");
  });
});
