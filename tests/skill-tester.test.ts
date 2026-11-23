import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import {
  buildExtractPrompt,
  buildProposalPrompt,
  parseExtractedDraft,
  parseProposalReply,
  summarizeTaskMetrics,
} from "../src/main/skill-tester";
import { defaultImages, type Entry, type Task } from "../src/shared/types";

const fixture = resolve("tests/fixtures/agent.mjs");
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempRoot() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "codebit-tester-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function fakeCodexRuntime(store: Store) {
  const runtime = new Runtime(store, () => {}, () => undefined);
  cleanups.push(() => runtime.close());
  runtime.agents = [
    {
      id: "codex",
      name: "Codex",
      auth: "ready",
      models: [{ id: "gpt-test", name: "GPT Test", efforts: ["medium"] }],
      installations: [
        {
          agent: "codex",
          path: fixture,
          command: process.execPath,
          args: [fixture, "codex"],
          version: "1.0.0",
        },
      ],
      selected: {
        agent: "codex",
        path: fixture,
        command: process.execPath,
        args: [fixture, "codex"],
        version: "1.0.0",
      },
    },
  ];
  return runtime;
}

async function waitIdle(runtime: Runtime, taskIds: string[]) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const done = taskIds.every((id) => {
      const status = runtime.task(id).status;
      return status === "idle" || status === "failed" || status === "interrupted";
    });
    if (done) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timeout aguardando sessões do Skill Tester.");
}

describe("Skill Tester (Fase 2)", () => {
  it("gera prompt de proposta cego ao corpo e faz parsing resiliente de JSON e texto livre", () => {
    const prompt = buildProposalPrompt(
      {
        id: "ui-polish",
        name: "ui-polish",
        group: "Dev",
        description: "Melhora contraste e hierarquia visual.",
        hasScripts: false,
      },
      "MeuApp",
    );
    expect(prompt).toContain("ui-polish");
    expect(prompt).toContain("MeuApp");
    expect(prompt).toContain("nunca o conteúdo interno dela");

    const parsed = parseProposalReply(
      '```json\n{"mainPrompt":"Crie tela X","edgePrompt":"Crie tela Y","criteria":["C1","C2"]}\n```',
    );
    expect(parsed).toEqual({
      mainPrompt: "Crie tela X",
      edgePrompt: "Crie tela Y",
      criteria: ["C1", "C2"],
    });

    const fallback = parseProposalReply("Faça uma página de dashboard.");
    expect(fallback.mainPrompt).toBe("Faça uma página de dashboard.");
    expect(fallback.criteria).toEqual([]);
  });

  it("monta prompt de extração parcial e interpreta rascunho enxuto", () => {
    const p = buildExtractPrompt({
      skillName: "mega-skill",
      skillGroup: "Dev",
      skillContent: "---\nname: mega-skill\n---\nRegras enormes",
      userFocus: "Só a checagem de contraste WCAG",
      prompt: "Crie um card",
      controlReply: "Sem skill",
      skillReply: "Com skill",
    });
    expect(p).toContain("Só a checagem de contraste WCAG");
    expect(p).toContain("Máximo de 45 linhas");

    const draft = parseExtractedDraft(
      '{"name":"wcag-contrast","description":"Valida contraste WCAG","content":"---\\nname: wcag-contrast\\ndescription: Valida contraste WCAG\\n---\\n\\n# Contraste\\nVerifique 4.5:1."}',
      "mega-skill",
    );
    expect(draft.name).toBe("wcag-contrast");
    expect(draft.content).toContain("4.5:1");
  });

  it("calcula métricas objetivas e detecta se skill_read foi chamada", () => {
    const t: Task = {
      id: "t1",
      projectId: "",
      title: "T",
      agent: "codex",
      model: "m",
      cwd: ".",
      worktree: false,
      mode: "bypass",
      status: "idle",
      archived: false,
      createdAt: "2026-11-19T10:00:00.000Z",
      updatedAt: "2026-11-19T10:00:12.000Z",
      context: { used: 4200 },
      images: defaultImages,
    };
    const entries: Entry[] = [
      { id: "1", taskId: "t1", kind: "user", text: "go", createdAt: "2026-11-19T10:00:00.000Z" },
      { id: "2", taskId: "t1", kind: "activity", text: "MCP · codebit_skills/skill_read", ok: true, createdAt: "2026-11-19T10:00:03.000Z" },
      { id: "3", taskId: "t1", kind: "activity", text: "Shell · npm test", ok: false, createdAt: "2026-11-19T10:00:05.000Z" },
      { id: "4", taskId: "t1", kind: "assistant", text: "Pronto!", createdAt: "2026-11-19T10:00:10.000Z" },
    ];
    const summary = summarizeTaskMetrics(t, entries, ["index.ts"]);
    expect(summary.durationMs).toBe(10_000);
    expect(summary.tokensUsed).toBe(4200);
    expect(summary.toolCalls).toBe(2);
    expect(summary.toolErrors).toBe(1);
    expect(summary.skillReadCalled).toBe(true);
    expect(summary.reply).toBe("Pronto!");
    expect(summary.files).toEqual(["index.ts"]);
  });

  it("executa teste A/B isolado (sem skill vs. com skill) e aplica vereditos (aprovar, extrair e recusar)", async () => {
    const root = await tempRoot();
    const store = new Store(root);
    cleanups.push(() => store.close());
    const runtime = fakeCodexRuntime(store);

    const candidate = await runtime.skills.create({
      name: "skill-candidata",
      description: "Testando impacto real",
      group: "Dev",
      status: "testing",
      body: "Use validação estrita.",
    });

    const run = await runtime.startSkillTest({
      skillId: candidate.id,
      prompt: "Crie um resumo curto.",
      scenarioKind: "main",
      agent: "codex",
      mode: "bypass",
    });

    // Control task has explicit empty skillIds=[]; treatment has [candidate.id].
    const controlTask = runtime.task(run.controlTaskId);
    const skillTask = runtime.task(run.skillTaskId);
    expect(controlTask.skillIds).toEqual([]);
    expect(skillTask.skillIds).toEqual([candidate.id]);
    expect(controlTask.skillTestId).toBe(run.id);
    expect(skillTask.skillTestId).toBe(run.id);
    expect(controlTask.cwd).not.toBe(skillTask.cwd);

    await waitIdle(runtime, [run.controlTaskId, run.skillTaskId]);
    const detail = await runtime.readSkillTest(run.id);
    expect(detail.control.reply.length).toBeGreaterThan(0);
    expect(detail.withSkill.reply.length).toBeGreaterThan(0);

    // 1) Approve moves skill to library.
    await runtime.decideSkillTest({
      id: run.id,
      outcome: "approved",
      note: "Ficou muito melhor com a skill.",
    });
    expect(runtime.skills.get(candidate.id).status).toBe("library");
    expect(runtime.skills.get(candidate.id).note).toBe(
      "Ficou muito melhor com a skill.",
    );

    // 2) Extract creates a lean mini-skill in testing and archives original.
    const extractedRun = await runtime.decideSkillTest({
      id: run.id,
      outcome: "extracted",
      note: "Só a checagem final valeu a pena.",
      archiveOriginal: true,
      extracted: {
        name: "checagem-final",
        description: "Checklist enxuta",
        content: "---\nname: checagem-final\ndescription: Checklist enxuta\n---\n\n# Check\nValide tipos.",
      },
    });
    expect(extractedRun.extractedSkillId).toBeTruthy();
    expect(runtime.skills.get(extractedRun.extractedSkillId!).status).toBe(
      "testing",
    );
    expect(runtime.skills.get(candidate.id).status).toBe("archived");

    // 3) Reject archives the skill and keeps reason.
    await runtime.decideSkillTest({
      id: run.id,
      outcome: "rejected",
      note: "Limitou o modelo sem ganho.",
    });
    expect(runtime.skills.get(candidate.id).status).toBe("archived");
    expect(runtime.skills.get(candidate.id).global).toBe(false);

    // Cleanup deletes the test and both isolated tasks.
    await runtime.deleteSkillTest(run.id);
    expect(runtime.skillTests()).toEqual([]);
  });
});
