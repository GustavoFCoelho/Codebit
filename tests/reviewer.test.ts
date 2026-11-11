import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { reviewerFor, type ReviewRun } from "../src/shared/reviewer";
import {
  defaultImages,
  type Task,
  type AgentSession,
  type AgentEvent,
} from "../src/shared/types";
import { codebitInstructions } from "../src/main/extensions";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const model = {
  enabled: true,
  agent: "codex",
  model: "review-model",
  effort: "",
} as const;
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "codebit-review-"));
  cleanup.push(async () => {
    if (!resolve(root).startsWith(join(resolve(tmpdir()), "codebit-review-")))
      throw new Error("Limpeza fora do teste");
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  });
  const store = new Store(join(root, "data"));
  const rt = new Runtime(
    store,
    () => {},
    () => {},
  );
  cleanup.push(() => {
    rt.close();
    store.close();
  });
  const install = {
    agent: "codex" as const,
    command: "fixture",
    path: "fixture",
    args: [],
    version: "test",
  };
  rt.agents = [
    {
      id: "codex",
      name: "Codex",
      models: [],
      selected: install,
      installations: [install],
      auth: "ready",
    },
  ];
  const task = await rt.createTask({
    title: "Revisar entrega",
    agent: "codex",
    cwd: root,
  });
  return { rt, task, store, root };
}
async function eventually(check: () => boolean) {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error("Tempo esgotado");
    await new Promise((r) => setTimeout(r, 10));
  }
}
// edits: whether the main session reports a changed file, as the agents'
// edit tools do. A turn that changes nothing is not reviewed on its own.
function mockSessions(
  rt: Runtime,
  reviewText = "Resultado: requer correções\n\n- Falta teste para entrada vazia.",
  edits = true,
) {
  const seen: { task: Task; mcp: object; prompt: string }[] = [];
  vi.spyOn(rt as any, "createSession").mockImplementation(
    (...args: unknown[]) => {
      const task = args[1] as Task,
        emit = args[3] as (e: AgentEvent) => void;
      const item = { task, mcp: args[2] as object, prompt: "" };
      seen.push(item);
      return {
        send: async (text: string) => {
          item.prompt = text;
          queueMicrotask(() => {
            emit({
              type: "native",
              id: task.id.includes("#review") ? "review-thread" : "main-thread",
            });
            if (edits && !task.id.includes("#review"))
              emit({
                type: "activity",
                text: "Alterar arquivos · validacao.ts",
                files: ["validacao.ts"],
              });
            emit({
              type: "text",
              text: task.id.includes("#review")
                ? reviewText
                : "Entrega concluída: validação implementada.",
            });
            emit({ type: "done" });
          });
        },
        close() {},
        respond() {},
        interrupt: async () => {},
        models: async () => [],
      } satisfies AgentSession;
    },
  );
  return seen;
}
describe("Revisor opcional", () => {
  it("revisão manual não apaga o contexto pendente de uma sessão retomada", async () => {
    const { rt, task, store } = await setup();
    const seen = mockSessions(rt);
    await rt.send(task.id, "Primeira orientação");
    await eventually(() => rt.task(task.id).status === "idle");
    const firstReply = store
      .entries(task.id)
      .findLast((e) => e.kind === "assistant")!;
    await rt.send(
      task.id,
      "Segunda orientação ainda não vista pela sessão retomada",
    );
    await eventually(() => rt.task(task.id).status === "idle");
    rt.updateTask(task.id, {
      contextPending: true,
      seen: { codex: firstReply.id },
    });
    rt.startReview(task.id);
    await eventually(() => rt.task(task.id).status === "idle");
    expect(rt.task(task.id).seen?.codex).toBe(firstReply.id);
    await rt.send(task.id, "Continue");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(seen.at(-1)?.prompt).toContain("Segunda orientação ainda não vista");
    expect(seen.at(-1)?.prompt).toContain("Falta teste para entrada vazia");
  });
  it("espera o trabalho em segundo plano antes de iniciar a única revisão", async () => {
    const { rt, task } = await setup();
    rt.quietMs = 10;
    rt.updateTask(task.id, { reviewer: model });
    let mainEmit: ((event: AgentEvent) => void) | undefined;
    vi.spyOn(rt as any, "createSession").mockImplementation(
      (...args: unknown[]) => {
        const child = args[1] as Task,
          emit = args[3] as (event: AgentEvent) => void;
        return {
          send: async () => {
            queueMicrotask(() => {
              if (child.id === task.id) {
                mainEmit = emit;
                emit({
                  type: "activity",
                  text: "Alterar arquivos · build.ts",
                  files: ["build.ts"],
                });
                emit({
                  type: "text",
                  text: "Entrega concluída, build em segundo plano.",
                });
                emit({ type: "background", count: 1 });
              } else
                emit({
                  type: "text",
                  text: "Resultado: aprovado. Build verificado.",
                });
              emit({ type: "done" });
            });
          },
          close() {},
          respond() {},
          interrupt: async () => {},
          models: async () => [],
        } satisfies AgentSession;
      },
    );
    await rt.send(task.id, "Implemente e compile");
    await eventually(() => !!mainEmit && rt.task(task.id).background === 1);
    expect(rt.reviewHistory(task.id)).toHaveLength(0);
    mainEmit!({ type: "background", count: 0 });
    await eventually(() => rt.task(task.id).review?.status === "completed");
    expect(rt.reviewHistory(task.id)).toHaveLength(1);
  });
  it("reinício marca parecer aberto como interrompido e preserva seu texto", async () => {
    const { store, task } = await setup();
    const review: ReviewRun = {
      id: "review-open",
      taskId: task.id,
      sourceEntryId: "u",
      replyEntryId: "a",
      config: model,
      status: "running",
      startedAt: new Date().toISOString(),
      text: "Achado parcial preservado",
    };
    store.put("review", review);
    store.put("task", { ...task, status: "running", review });
    const reopened = new Store(store.root);
    try {
      expect(reopened.get<ReviewRun>("review", review.id)).toMatchObject({
        status: "interrupted",
        text: "Achado parcial preservado",
      });
      expect(reopened.get<Task>("task", task.id).review?.status).toBe(
        "interrupted",
      );
    } finally {
      reopened.close();
    }
  });
  it("desligado executa somente a sessão principal e não oferece delegação", async () => {
    const { rt, task } = await setup();
    const seen = mockSessions(rt);
    await rt.send(task.id, "Corrija a validação");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(seen).toHaveLength(1);
    expect(seen[0].mcp).not.toHaveProperty("codebit_agents");
    expect(codebitInstructions({})).not.toContain("run_subagents");
    expect(rt.reviewHistory(task.id)).toEqual([]);
  });
  it("faz apenas uma revisão de leitura, publica texto livre e preserva a sessão principal", async () => {
    const { rt, task, store } = await setup();
    rt.updateTask(task.id, { reviewer: model });
    const seen = mockSessions(rt);
    await rt.send(task.id, "Corrija a validação");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(seen).toHaveLength(2);
    expect(seen[1].task).toMatchObject({
      agent: "codex",
      model: "review-model",
      mode: "plan",
    });
    expect(seen[1].task.nativeId).toBeUndefined();
    expect(seen[1].mcp).toEqual({});
    expect(seen[1].prompt).toContain("Corrija a validação");
    expect(seen[1].prompt).toContain("Entrega concluída");
    expect(rt.task(task.id).nativeId).toBe("main-thread");
    const review = rt.task(task.id).review!;
    expect(review.status).toBe("completed");
    expect(review.text).toContain("requer correções");
    expect(rt.reviewHistory(task.id)).toHaveLength(1);
    expect(store.entries(task.id).filter((e) => e.reviewId)).toHaveLength(1);
    // Rejection is a report, not another execution or an approval request.
    expect(store.entries(task.id).filter((e) => e.request)).toHaveLength(0);
    await rt.startReview(task.id);
    await eventually(() => rt.task(task.id).status === "idle");
    expect(rt.reviewHistory(task.id)).toHaveLength(2);
    expect(seen[2].prompt).not.toContain("**Revisor");
  });
  it("não revisa sozinho uma resposta que não alterou arquivos; a revisão manual continua disponível", async () => {
    const { rt, task } = await setup();
    rt.updateTask(task.id, { reviewer: model });
    const seen = mockSessions(rt, undefined, false);
    await rt.send(task.id, "O que este módulo faz?");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(seen).toHaveLength(1);
    expect(rt.reviewHistory(task.id)).toHaveLength(0);
    await rt.review(task.id);
    await eventually(() => rt.task(task.id).status === "idle");
    expect(rt.reviewHistory(task.id)).toHaveLength(1);
  });
  it("em pasta Git, entrega ao Revisor o diff do turno sem o que já estava alterado e sem tocar no índice", async () => {
    const { rt, task, root } = await setup();
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=Teste", "-c", "user.email=teste@example.com", ...args],
        { cwd: root, encoding: "utf8" },
      );
    git("init", "-q");
    // The test keeps Codebit's data inside the folder; a project does not.
    await writeFile(join(root, ".gitignore"), "data/\n");
    await writeFile(join(root, "antigo.ts"), "export const antigo = 1;\n");
    git("add", "-A");
    git("commit", "-q", "-m", "inicial");
    // Work the user had not committed before the turn.
    await writeFile(join(root, "antigo.ts"), "export const antigo = 2;\n");
    await writeFile(join(root, "rascunho.ts"), "export const rascunho = 0;\n");
    const before = git("status", "--porcelain");
    rt.updateTask(task.id, { reviewer: model });
    const seen: { task: Task; prompt: string }[] = [];
    vi.spyOn(rt as any, "createSession").mockImplementation(
      (...args: unknown[]) => {
        const child = args[1] as Task,
          emit = args[3] as (e: AgentEvent) => void;
        const item = { task: child, prompt: "" };
        seen.push(item);
        return {
          send: async (text: string) => {
            item.prompt = text;
            // Changed through a command: no edit tool reports these files.
            if (child.id === task.id) {
              await writeFile(
                join(root, "novo.ts"),
                "export const novo = 'feito no turno';\n",
              );
              await writeFile(
                join(root, "rascunho.ts"),
                "export const rascunho = 1;\n",
              );
            }
            queueMicrotask(() => {
              emit({
                type: "text",
                text: child.id === task.id ? "Feito." : "Resultado: aprovado",
              });
              emit({ type: "done" });
            });
          },
          close() {},
          respond() {},
          interrupt: async () => {},
          models: async () => [],
        } satisfies AgentSession;
      },
    );
    await rt.send(task.id, "Crie o módulo novo");
    await eventually(() => rt.task(task.id).review?.status === "completed");
    const prompt = seen[1].prompt;
    expect(prompt).toContain("Diff do turno");
    expect(prompt).toContain("+export const novo = 'feito no turno';");
    // Only the turn's part of a file that was already changed.
    expect(prompt).toContain("-export const rascunho = 0;");
    expect(prompt).toContain("+export const rascunho = 1;");
    expect(prompt).not.toContain("antigo = 2");
    expect(prompt).not.toContain("antigo.ts");
    // The repository itself is as the turn left it: nothing staged.
    expect(git("status", "--porcelain").split("\n").sort()).toEqual(
      (before + "?? novo.ts\n").split("\n").sort(),
    );
    expect(git("diff", "--cached", "--name-only")).toBe("");
    // The review itself does not delegate.
    expect(seen[1].task.nativeSubagents).toBe(false);
  });
  it("sem nada configurado, sugere um agente de outro fornecedor para revisar", () => {
    const claude = { agent: "claude" as const, model: "main", effort: "high" };
    expect(reviewerFor(claude, {}, ["claude", "codex"])).toEqual({
      enabled: false,
      agent: "codex",
      model: "",
      effort: "",
    });
    expect(
      reviewerFor({ ...claude, agent: "codex" }, {}, ["claude", "codex"]).agent,
    ).toBe("claude");
    // Venice runs on the Codex CLI: Codex is not another vendor's opinion.
    expect(
      reviewerFor({ ...claude, agent: "venice" }, {}, ["codex", "venice"]),
    ).toMatchObject({ agent: "venice", model: "main" });
    // Only the author's own agent installed.
    expect(reviewerFor(claude, {}, ["claude"])).toMatchObject({
      agent: "claude",
      model: "main",
      effort: "high",
    });
  });
  it("usa o padrão global sem ativar recursos antigos e permite configuração por conversa", () => {
    const task = { agent: "claude" as const, model: "main", effort: "high" };
    expect(reviewerFor(task).enabled).toBe(false);
    expect(reviewerFor(task, { defaultReviewer: model })).toEqual(model);
    expect(
      reviewerFor(
        { ...task, reviewer: { ...model, enabled: false } },
        { defaultReviewer: model },
      ).enabled,
    ).toBe(false);
  });
  it("não revisa automaticamente planos nem respostas sem entrega", async () => {
    const { rt, task } = await setup();
    rt.updateTask(task.id, { reviewer: model, mode: "plan" });
    const seen = mockSessions(rt);
    await rt.send(task.id, "Planeje a validação");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(seen).toHaveLength(1);
    expect(rt.reviewHistory(task.id)).toHaveLength(0);
    rt.startReview(task.id);
    await eventually(() => rt.task(task.id).status === "idle");
    expect(rt.reviewHistory(task.id)).toHaveLength(1);
  });
  it("falha na revisão mantém a entrega e não a marca como validada", async () => {
    const { rt, task, store } = await setup();
    rt.updateTask(task.id, { reviewer: model });
    mockSessions(rt, "");
    await rt.send(task.id, "Corrija a validação");
    await eventually(() => rt.task(task.id).status === "idle");
    expect(rt.task(task.id).review?.status).toBe("failed");
    expect(
      store.entries(task.id).some((e) => e.kind === "assistant" && !e.reviewId),
    ).toBe(true);
    expect(
      store
        .entries(task.id)
        .some((e) => e.kind === "warning" && e.text.includes("falhou")),
    ).toBe(true);
  });
  it("interrompe a revisão sem iniciar outra execução", async () => {
    const { rt, task } = await setup();
    rt.updateTask(task.id, { reviewer: model });
    const seen = mockSessions(rt);
    const create = (rt as any).createSession;
    create.mockImplementationOnce((...args: unknown[]) => {
      const emit = args[3] as (e: AgentEvent) => void;
      return {
        send: async () => {
          queueMicrotask(() => {
            emit({
              type: "activity",
              text: "Alterar arquivos · a.ts",
              files: ["a.ts"],
            });
            emit({ type: "text", text: "Entrega pronta" });
            emit({ type: "done" });
          });
        },
        close() {},
        respond() {},
        interrupt: async () => {},
        models: async () => [],
      };
    });
    create.mockImplementationOnce(() => ({
      send: async () => {},
      close() {},
      respond() {},
      interrupt: async () => {},
      models: async () => [],
    }));
    await rt.send(task.id, "Corrija");
    await eventually(() => rt.task(task.id).review?.status === "running");
    await rt.interrupt(task.id);
    expect(rt.task(task.id).status).toBe("interrupted");
    expect(rt.reviewHistory(task.id)[0].status).toBe("interrupted");
    expect(seen).toHaveLength(0);
  });
  it("migra as configurações removidas preservando conversa, histórico e profissões arquivadas", async () => {
    const { store, task } = await setup();
    const oldRun = {
      id: "old-run",
      taskId: task.id,
      status: "working",
      units: [{ title: "Parte anterior" }],
    };
    store.put("task", {
      ...task,
      subagents: { enabled: true },
      coordination: { enabled: true },
      coordinationRun: oldRun,
    });
    store.put("settings", {
      ...store.settings(),
      id: "main",
      defaultSubagents: { enabled: true },
      professions: [{ id: "custom", name: "Ofício salvo" }],
    });
    store.put("entry", {
      id: "entry-old",
      taskId: task.id,
      kind: "assistant",
      text: "Entrega anterior",
      createdAt: "",
    });
    const reopened = new Store(store.root);
    try {
      const migrated = reopened.get<any>("task", task.id);
      expect(migrated.subagents).toBeUndefined();
      expect(migrated.coordination).toBeUndefined();
      expect(migrated.coordinationRun).toBeUndefined();
      expect(migrated.reviewer).toBeUndefined();
      expect(reopened.get<any>("coordination", "old-run").status).toBe(
        "interrupted",
      );
      expect(
        reopened.get<any>("retired-agent-config", "settings").professions[0]
          .name,
      ).toBe("Ofício salvo");
      expect(reopened.entries(task.id)[0].text).toBe("Entrega anterior");
    } finally {
      reopened.close();
    }
  });
});
