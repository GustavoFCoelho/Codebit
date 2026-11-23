import { animatedGif } from "./fixtures/animated-gif";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  stat,
  truncate,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { JsonLines, Channel } from "../src/main/agents/protocol";
import { bindWorkflow, sdxlPreset, validateWorkflow } from "../src/main/images";
import { within, createWorktree, changes } from "../src/main/workspace";
import { capture } from "../src/main/process";
import { CodexSession } from "../src/main/agents/codex";
import { ClaudeSession } from "../src/main/agents/claude";
import { DevinSession } from "../src/main/agents/devin";
import { Runtime } from "../src/main/runtime";
import { codebitInstructions, mcpFor } from "../src/main/extensions";
import { parseClaudeUsage } from "../src/main/agents/quota";
import {
  appVersion,
  defaultGuidelines,
  defaultImages,
  defaultDeleteGuard,
  type AgentEvent,
  type AgentId,
  type AgentSession,
  type Task,
} from "../src/shared/types";
const sessions = {
  codex: CodexSession,
  claude: ClaudeSession,
  devin: DevinSession,
};
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function temp() {
  const base = resolve(tmpdir());
  const path = await mkdtemp(join(base, "codebit-test-"));
  cleanups.push(() => {
    if (!resolve(path).startsWith(join(base, "codebit-test-")))
      throw new Error("Limpeza fora da pasta de testes");
    return rm(path, {
      recursive: true,
      force: true,
      maxRetries: 30,
      retryDelay: 100,
    });
  });
  return path;
}
function task(cwd: string, agent: AgentId): Task {
  return {
    id: "task",
    projectId: "project",
    title: "Teste",
    cwd,
    agent,
    model: "",
    mode: "execute",
    worktree: false,
    status: "idle",
    archived: false,
    createdAt: "",
    updatedAt: "",
    images: defaultImages,
  };
}
function installation(agent: AgentId) {
  return {
    agent,
    path: process.execPath,
    command: process.execPath,
    args: [resolve("tests/fixtures/agent.mjs"), agent],
    version: "test",
  };
}
async function eventually(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Condição não atendida");
    await new Promise((r) => setTimeout(r, 20));
  }
}
describe("protocolo dos agentes", () => {
  it("distingue aprovação do servidor de resposta com o mesmo id", async () => {
    const requests: any[] = [];
    const errors: Error[] = [];
    const channel = new Channel(
      installation("codex"),
      [],
      await temp(),
      "codex",
      (m) => requests.push(m),
      (e) => errors.push(e),
    );
    cleanups.push(() => channel.close());
    expect(await channel.request("collision")).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("item/commandExecution/requestApproval");
    expect(errors).toEqual([]);
  });
  it("preserva UTF-8 com JSON dividido entre chunks e isola linhas inválidas", () => {
    const values: any[] = [],
      errors: Error[] = [];
    const parser = new JsonLines(
      (v) => values.push(v),
      (e) => errors.push(e),
    );
    const data = Buffer.from('{"text":"ação"}\r\n{invalid}\n{"ok":true}\n');
    for (const byte of data) parser.push(Buffer.from([byte]));
    expect(values).toEqual([{ text: "ação" }, { ok: true }]);
    expect(errors).toHaveLength(1);
  });
  for (const agent of ["codex", "claude", "devin"] as const)
    it(`${agent}: streaming, catálogo e aprovação explícita`, async () => {
      const events: AgentEvent[] = [];
      const session = new sessions[agent](
        installation(agent),
        task(await temp(), agent),
        {},
        (e) => events.push(e),
      );
      cleanups.push(() => session.close());
      await session.send("APPROVE", []);
      await eventually(() => events.some((e) => e.type === "request"));
      expect(events.some((e) => e.type === "done")).toBe(false);
      expect((await session.models()).slice(0, 1)).toMatchObject([
        agent === "devin"
          ? {
              id: "swe-2-high",
              name: "SWE-2 High",
              verified: true,
              efforts: [],
            }
          : {
              id: "test-model",
              name: "Test model",
              verified: true,
              efforts: ["low", "medium", "high"],
            },
      ]);
      const request = events.find((e) => e.type === "request") as any;
      session.respond(request.request.id, { decision: "decline" });
      await eventually(() => events.some((e) => e.type === "done"));
      expect(
        events
          .filter((e) => e.type === "text")
          .map((e: any) => e.text)
          .join(""),
      ).toBe("Olá, ação concluída.");
    });
  for (const [agent, expected] of [
    ["codex", { sandbox: "danger-full-access", approvalPolicy: "never" }],
    ["claude", { permissionMode: "bypassPermissions", dangerous: true }],
    ["devin", { mode: "bypass", model: "swe-2-high" }],
  ] as const)
    it(`${agent}: modo bypass desliga os pedidos de permissão`, async () => {
      let text = "";
      let done = false;
      const session = new sessions[agent](
        installation(agent),
        { ...task(await temp(), agent), mode: "bypass" },
        {},
        (e) => {
          if (e.type === "text") text += e.text;
          if (e.type === "done") done = true;
        },
      );
      cleanups.push(() => session.close());
      await session.send("MODE", []);
      await eventually(() => done);
      expect(JSON.parse(text)).toEqual(expected);
    });
  it.each(["high", "max"])("Devin converte a variante Flash %s em modelo ACP e raciocínio", async (effort) => {
    let text = "";
    let done = false;
    const session = new DevinSession(installation("devin"), {
      ...task(await temp(), "devin"), model: `swe-2-flash-${effort}`,
    }, {}, (e) => {
      if (e.type === "text") text += e.text;
      if (e.type === "done") done = true;
    });
    cleanups.push(() => session.close());
    await session.send("MODE", []);
    await eventually(() => done);
    expect(JSON.parse(text)).toEqual({ mode: "accept-edits", model: "swe-2-flash-medium", effort });
  });
  it("Devin rejeita modelos desconhecidos sem trocar de família", async () => {
    const session = new DevinSession(installation("devin"), {
      ...task(await temp(), "devin"), model: "missing-high",
    }, {}, () => {});
    cleanups.push(() => session.close());
    await expect(session.send("MODE", [])).rejects.toThrow('O modelo "missing-high" não está disponível');
  });
  it("ACP preserva o detalhe de parâmetros inválidos", async () => {
    const channel = new Channel(installation("devin"), ["acp"], await temp(), "acp", () => {}, () => {});
    cleanups.push(() => channel.close());
    await expect(channel.request("session/set_config_option", { configId: "model", value: "missing" })).rejects.toThrow("Invalid params: Invalid model: missing");
  });
  it("Codex separa as mensagens de um mesmo turno", async () => {
    let text = "";
    let done = false;
    const session = new CodexSession(
      installation("codex"),
      task(await temp(), "codex"),
      {},
      (e) => {
        if (e.type === "text") text += e.text;
        if (e.type === "done") done = true;
      },
    );
    cleanups.push(() => session.close());
    await session.send("TWO", []);
    await eventually(() => done);
    expect(text).toBe("um\n\ndois");
  });
  it("Codex pede aprovação de ferramentas MCP em vez de cancelá-las", async () => {
    const events: AgentEvent[] = [];
    const session = new CodexSession(
      installation("codex"),
      task(await temp(), "codex"),
      {},
      (e) => events.push(e),
    );
    cleanups.push(() => session.close());
    await session.send("ELICIT", []);
    await eventually(() => events.some((e) => e.type === "request"));
    const request = events.find((e) => e.type === "request") as any;
    expect(request.request.detail).toContain("run_subagents");
    session.respond(request.request.id, { decision: "accept" });
    await eventually(() => events.some((e) => e.type === "done"));
    expect(events).toContainEqual({
      type: "activity",
      text: "Terminal · decision:accept",
    });
  });
  it("Devin retoma a sessão sem repetir o histórico na conversa", async () => {
    let text = "";
    let done = false;
    const session = new DevinSession(
      installation("devin"),
      { ...task(await temp(), "devin"), nativeId: "native-devin" },
      {},
      (e) => {
        if (e.type === "text") text += e.text;
        if (e.type === "done") done = true;
      },
    );
    cleanups.push(() => session.close());
    await session.send("MODE", []);
    await eventually(() => done);
    expect(text).not.toContain("REPLAY");
    expect(JSON.parse(text).mode).toBe("accept-edits");
  });
  it("Claude pede o texto dos pensamentos só às versões que aceitam", async () => {
    for (const [version, display] of [
      ["2.1.300", "summarized"],
      ["2.1.292", "summarized"],
      ["2.1.284", null],
      ["test", null],
    ] as const) {
      let text = "";
      let done = false;
      const session = new ClaudeSession(
        { ...installation("claude"), version },
        task(await temp(), "claude"),
        {},
        (e) => {
          if (e.type === "text") text += e.text;
          if (e.type === "done") done = true;
        },
      );
      cleanups.push(() => session.close());
      await session.send("OPTIONS", []);
      await eventually(() => done);
      expect(JSON.parse(text).thinkingDisplay ?? null, version).toBe(display);
    }
  });
  it("Claude encaminha perguntas e aceita uma resposta", async () => {
    const events: AgentEvent[] = [];
    const session = new ClaudeSession(
      installation("claude"),
      task(await temp(), "claude"),
      {},
      (e) => events.push(e),
    );
    cleanups.push(() => session.close());
    await session.send("QUESTION", []);
    await eventually(() => events.some((e) => e.type === "request"));
    const request = events.find((e) => e.type === "request") as any;
    expect(request.request.kind).toBe("question");
    session.respond(request.request.id, { answers: { "Qual opção?": "B" } });
    await eventually(() => events.some((e) => e.type === "done"));
  });
  // Devin has no system prompt; ECHO returns the first prompt, which carries it.
  for (const [agent, marker] of [
    ["codex", "GUIDE"],
    ["claude", "GUIDE"],
    ["devin", "ECHO"],
  ] as const)
    it(`${agent}: recebe as diretrizes do usuário`, async () => {
      let text = "";
      let done = false;
      const session = new sessions[agent](
        installation(agent),
        task(await temp(), agent),
        {},
        (e) => {
          if (e.type === "text") text += e.text;
          if (e.type === "done") done = true;
        },
        "Atualize CLIs desatualizados.",
      );
      cleanups.push(() => session.close());
      await session.send(marker, []);
      await eventually(() => done);
      expect(text).toContain(
        "Diretrizes do usuário para este workspace:\nAtualize CLIs desatualizados.",
      );
    });
});
describe("persistência e isolamento", () => {
  it("limita um diff Git grande e mantém a listagem de arquivos", async () => {
    const root = await temp();
    await capture("git", ["init"], root);
    await writeFile(join(root, "large.txt"), "original\n");
    await capture("git", ["add", "large.txt"], root);
    await capture(
      "git",
      [
        "-c",
        "user.name=Codebit Test",
        "-c",
        "user.email=test@localhost",
        "commit",
        "-m",
        "fixture",
      ],
      root,
    );
    await writeFile(join(root, "large.txt"), "conteúdo novo\n".repeat(800_000));
    const preview = await changes(root);
    expect(preview.git).toBe(true);
    expect(preview.truncated).toBe(true);
    expect(Buffer.byteLength(preview.diff)).toBeLessThanOrEqual(512_000);
    expect(preview.diff).toContain("diff --git");
    expect(preview.status).toContain("large.txt");
  });
  it("restaura histórico e marca execuções interrompidas após reiniciar", async () => {
    const root = await temp();
    let store = new Store(root);
    store.put("task", { ...task(root, "codex"), status: "running" });
    store.put("entry", {
      id: "e1",
      taskId: "task",
      kind: "user",
      text: "Olá",
      createdAt: "",
    });
    store.close();
    store = new Store(root);
    expect(store.get<Task>("task", "task").status).toBe("interrupted");
    expect(store.entries("task")[0].text).toBe("Olá");
    store.close();
  });
  it("a versão do app acompanha o package.json", async () => {
    const pkg = JSON.parse(await readFile("package.json", "utf8"));
    expect(appVersion).toBe(pkg.version);
  });
  it("configurações antigas recebem as diretrizes padrão; texto vazio é mantido", async () => {
    const store = new Store(await temp());
    cleanups.push(() => store.close());
    const { guidelines, ...old } = store.settings();
    store.put("settings", { ...old, id: "main" });
    expect(store.settings().guidelines).toBe(defaultGuidelines);
    expect(defaultGuidelines).toContain("desatualizada");
    store.saveSettings({ ...old, guidelines: "" });
    expect(store.settings().guidelines).toBe("");
  });
  it("rejeita leitura fora da pasta do projeto", async () => {
    const root = await temp();
    const inner = join(root, "project");
    await mkdir(inner);
    await writeFile(join(root, "private.txt"), "secret");
    await writeFile(join(inner, "public.txt"), "public");
    expect(await within(inner, "public.txt")).toBe(join(inner, "public.txt"));
    await expect(within(inner, "../private.txt")).rejects.toThrow("fora");
  });
  it("várias conversas do mesmo projeto rodam ao mesmo tempo", async () => {
    const root = await temp();
    const store = new Store(join(root, "data"));
    const rt = new Runtime(
      store,
      () => {},
      () => undefined,
    );
    cleanups.push(() => {
      rt.close();
      store.close();
    });
    rt.agents = [
      {
        id: "codex",
        name: "Codex",
        auth: "ready",
        models: [],
        installations: [installation("codex")],
        selected: installation("codex"),
      },
    ];
    const p = await rt.project(root);
    store.put("project", { ...p, trusted: true });
    const a = await rt.createTask({
        projectId: p.id,
        title: "A",
        agent: "codex",
      }),
      b = await rt.createTask({ projectId: p.id, title: "B", agent: "codex" }),
      c = await rt.createTask({ projectId: p.id, title: "C", agent: "codex" });
    await rt.send(a.id, "HOLD");
    await rt.send(b.id, "HOLD");
    await rt.send(c.id, "ECHO paralelo");
    expect(rt.task(a.id).status).toBe("running");
    expect(rt.task(b.id).status).toBe("running");
    await eventually(() => rt.task(c.id).status === "idle");
    expect(
      rt.store.entries(c.id).find((e) => e.kind === "assistant")?.text,
    ).toContain("paralelo");
    await rt.interrupt(b.id);
    expect(rt.task(a.id).status).toBe("running");
    await rt.interrupt(a.id);
  });
  it("worktree parte do commit e preserva mudanças locais", async () => {
    const root = await temp();
    const repo = join(root, "repo");
    await mkdir(repo);
    await capture("git", ["init"], repo);
    await capture("git", ["config", "user.name", "Codebit Test"], repo);
    await capture("git", ["config", "user.email", "test@localhost"], repo);
    await writeFile(join(repo, "file.txt"), "original");
    await capture("git", ["add", "."], repo);
    await capture("git", ["commit", "-m", "fixture"], repo);
    await writeFile(join(repo, "file.txt"), "local edit");
    const target = join(root, "worktree");
    await createWorktree(repo, target, "12345678-test");
    expect(await readFile(join(target, "file.txt"), "utf8")).toBe("original");
    expect(await readFile(join(repo, "file.txt"), "utf8")).toBe("local edit");
    expect((await changes(repo)).diff).toContain("local edit");
  });
});
async function runtime(agents: AgentId[]) {
  const root = await temp();
  const store = new Store(join(root, "data"));
  const rt = new Runtime(
    store,
    () => {},
    () => undefined,
  );
  cleanups.push(() => {
    rt.close();
    store.close();
  });
  rt.agents = agents.map((id) => ({
    id,
    name: id,
    auth: "ready",
    models: [],
    installations: [installation(id)],
    selected: {
      ...installation(id),
      ...(id === "antigravity"
        ? { env: { ANTIGRAVITY_GEMINI_DIR: join(root, "agy") } }
        : {}),
    },
  }));
  return rt;
}
const idle = (rt: Runtime, id: string) =>
  eventually(() => rt.task(id).status === "idle");
const lastReply = (rt: Runtime, id: string) =>
  rt.store
    .entries(id)
    .filter((e) => e.kind === "assistant")
    .at(-1)!;
describe("runtime: agentes, conversas e sub-agentes", () => {
  it.each(["claude", "codex"] as const)(
    "%s: os sub-agentes do próprio CLI ficam ligados, e desligam por conversa",
    async (agent) => {
      const rt = await runtime([agent]);
      const t = await rt.createTask({ title: "Delegação", agent });
      const delegation = async () => {
        await rt.send(t.id, "DELEGATION");
        await eventually(() => rt.task(t.id).status === "idle");
        return JSON.parse(lastReply(rt, t.id).text);
      };
      // Nothing takes the CLI's delegation away, nor tells the agent not to.
      expect(await delegation()).toEqual({ off: false, instructed: false });
      rt.updateTask(t.id, { nativeSubagents: false });
      expect(await delegation()).toEqual({ off: true, instructed: true });
    },
  );
  it("interromper para o turno no CLI antes de fechar a sessão", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Parar", agent: "claude" });
    const calls: string[] = [];
    vi.spyOn(rt as any, "createSession").mockImplementation(() => ({
      send: async () => {},
      interrupt: async () => void calls.push("interrupt"),
      close: () => void calls.push("close"),
      respond() {},
      models: async () => [],
    }));
    await rt.send(t.id, "Trabalhe");
    await rt.interrupt(t.id);
    expect(calls).toEqual(["interrupt", "close"]);
    expect(rt.task(t.id).status).toBe("interrupted");
  });
  it("novas tarefas começam no modo padrão das configurações, Bypass se vazio", async () => {
    const rt = await runtime(["codex"]);
    const create = () => rt.createTask({ title: "Modo", agent: "codex" });
    expect((await create()).mode).toBe("bypass");
    rt.store.saveSettings({ ...rt.store.settings(), defaultMode: "execute" });
    expect((await create()).mode).toBe("execute");
  });
  it("conversa sem projeto troca de agente e envia só o contexto perdido", async () => {
    const rt = await runtime(["codex", "devin"]);
    const t = await rt.createTask({ title: "Livre", agent: "codex" });
    expect(t.projectId).toBe("");
    expect(t.cwd.startsWith(join(rt.store.root, "scratch"))).toBe(true);
    expect(rt.trusted(t)).toBe(true);
    await rt.send(t.id, "Primeira pergunta");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).agent).toBe("codex");
    const switched = rt.updateTask(t.id, { agent: "devin" });
    expect(switched).toMatchObject({
      nativeIds: { codex: "native-codex" },
      contextPending: true,
    });
    expect(switched.nativeId).toBeUndefined();
    await rt.send(t.id, "ECHO segunda");
    await idle(rt, t.id);
    const devinReply = lastReply(rt, t.id);
    expect(devinReply.agent).toBe("devin");
    expect(devinReply.text).toContain("Usuário: Primeira pergunta");
    expect(devinReply.text).toContain("Codex: Olá, ação concluída.");
    expect(rt.task(t.id).contextPending).toBe(false);
    const back = rt.updateTask(t.id, { agent: "codex" });
    expect(back.nativeId).toBe("native-codex");
    expect(back.nativeIds?.devin).toBe("native-devin");
    await rt.send(t.id, "ECHO terceira");
    await idle(rt, t.id);
    // Codex already saw the first exchange: its context starts afterwards.
    expect(lastReply(rt, t.id).text).toMatch(
      /atendeu\):\n\nUsuário: ECHO segunda\n\nDevin: /,
    );
  });
  it("excluir apaga histórico, imagens, anexos e plano; pastas só quando pedido", async () => {
    const rt = await runtime(["codex"]);
    const root = rt.store.root;
    const owned = (id: string) => [
      join(root, "attachments", id),
      join(root, "artifacts", id),
      join(root, "plans", `${id}.md`),
    ];
    const make = async (projectId?: string) => {
      const t = await rt.createTask({
        title: "Apagar",
        agent: "codex",
        projectId,
      });
      rt.entry(t.id, "user", "oi");
      rt.store.put("artifact", {
        id: randomUUID(),
        taskId: t.id,
        path: join(root, "artifacts", t.id, "a.png"),
        prompt: "gato",
        provider: "codex",
        model: "gpt-image",
        createdAt: "",
        options: defaultImages,
      });
      for (const dir of ["attachments", "artifacts"]) {
        await mkdir(join(root, dir, t.id), { recursive: true });
        await writeFile(join(root, dir, t.id, "a.png"), "x");
      }
      await mkdir(join(root, "plans"), { recursive: true });
      await writeFile(join(root, "plans", `${t.id}.md`), "# Plano");
      await writeFile(join(t.cwd, "nota.txt"), "x");
      return t;
    };
    // The conversation's own folder stays unless asked.
    const kept = await make();
    await rt.deleteTask(kept.id);
    expect(() => rt.task(kept.id)).toThrow();
    expect(rt.store.entries(kept.id)).toEqual([]);
    expect(rt.store.artifacts(kept.id)).toEqual([]);
    for (const path of owned(kept.id)) expect(existsSync(path)).toBe(false);
    expect(existsSync(join(kept.cwd, "nota.txt"))).toBe(true);
    const gone = await make();
    await rt.deleteTask(gone.id, true);
    expect(existsSync(gone.cwd)).toBe(false);
    // A project folder is never removed, even when asked.
    const project = await rt.project(await temp());
    const inProject = await make(project.id);
    await rt.deleteTask(inProject.id, true);
    expect(existsSync(join(project.path, "nota.txt"))).toBe(true);
    // A task still working is not deleted.
    const busy = await rt.createTask({ title: "Ocupada", agent: "codex" });
    await rt.send(busy.id, "HOLD");
    await eventually(() => rt.task(busy.id).status === "running");
    await expect(rt.deleteTask(busy.id)).rejects.toThrow("Interrompa");
    await rt.interrupt(busy.id);
    expect(rt.task(busy.id).title).toBe("Ocupada");
  });
  it("vídeos anexados podem ter até 100 MB; os demais anexos, 20 MB", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Vídeo", agent: "codex" });
    const folder = await temp();
    // Files of the given size, without writing their bytes.
    const sized = async (name: string, bytes: number) => {
      const path = join(folder, name);
      await writeFile(path, "");
      await truncate(path, bytes);
      return path;
    };
    const mb = 1024 * 1024;
    const [saved] = await rt.attach(t.id, [await sized("teste.mp4", 30 * mb)]);
    expect((await stat(saved)).size).toBe(30 * mb);
    await expect(
      rt.attach(t.id, [await sized("pacote.zip", 30 * mb)]),
    ).rejects.toThrow("20 MB (vídeos, até 100 MB)");
    await expect(
      rt.attach(t.id, [await sized("longo.MOV", 100 * mb + 1)]),
    ).rejects.toThrow("Vídeos anexados devem ter até 100 MB");
    expect(
      (await rt.attach(t.id, [await sized("limite.webm", 100 * mb)])).length,
    ).toBe(1);
  });
  it("salva imagem colada como anexo da tarefa", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Anexo", agent: "codex" });
    await expect(
      rt.attachData(t.id, "imagem-colada.png", Buffer.alloc(0)),
    ).rejects.toThrow("20 MB");
    const path = await rt.attachData(
      t.id,
      "imagem-colada.png",
      Buffer.from("png"),
    );
    expect(await readFile(path, "utf8")).toBe("png");
    expect(rt.store.get<any>("attachment", path).taskId).toBe(t.id);
  });
});
describe("trabalho em segundo plano", () => {
  const open = (rt: Runtime, id: string) => (rt as any).sessions.has(id);
  const parked = (rt: Runtime, id: string, count: number) =>
    eventually(
      () => rt.task(id).status === "idle" && rt.task(id).background === count,
    );
  it("Claude: a sessão continua aberta e o agente relata sozinho o que terminou", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Fundo", agent: "claude" });
    await rt.send(t.id, "BACKGROUND");
    await parked(rt, t.id, 1);
    expect(open(rt, t.id)).toBe(true);
    expect(lastReply(rt, t.id).text).toBe("iniciado");
    // Sub-agent messages share the stream: only their tool use is shown.
    const texts = rt.store.entries(t.id).map((e) => e.text);
    expect(texts).toContain("Sub-agente do Claude · Bash · sleep 1");
    expect(texts.some((text) => text.includes("SUBAGENT"))).toBe(false);
    await eventually(
      () => lastReply(rt, t.id).text === "concluído em segundo plano",
    );
    await eventually(() => !open(rt, t.id));
    expect(rt.task(t.id).status).toBe("idle");
    expect(rt.task(t.id).background).toBeUndefined();
  });
  it("Claude: depois de uma parada abrupta, a próxima mensagem é respondida", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Retomada", agent: "claude" });
    // Claude first ends a turn of its own (the stopped background work),
    // which used to close the session before our message was answered.
    await rt.send(t.id, "ORPHAN ECHO depois da parada");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id)?.text).toBe("ORPHAN ECHO depois da parada");
  });
  it("Claude: a próxima mensagem vai para a sessão aberta e interromper encerra tudo", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Fundo", agent: "claude" });
    await rt.send(t.id, "BGWAIT");
    await parked(rt, t.id, 1);
    await rt.send(t.id, "COUNT");
    // A new process would have received only one message.
    await eventually(() => lastReply(rt, t.id).text === "mensagens:2");
    await parked(rt, t.id, 1);
    await rt.interrupt(t.id);
    expect(open(rt, t.id)).toBe(false);
    expect(rt.task(t.id).status).toBe("interrupted");
    expect(rt.task(t.id).background).toBeUndefined();
  });
  it("Codex: um comando que o turno deixou rodando mantém a sessão até terminar", async () => {
    const rt = await runtime(["codex"]);
    rt.quietMs = 50;
    const t = await rt.createTask({ title: "Servidor", agent: "codex" });
    await rt.send(t.id, "BACKGROUND");
    await parked(rt, t.id, 1);
    expect(open(rt, t.id)).toBe(true);
    await eventually(() => !open(rt, t.id));
    expect(rt.task(t.id).status).toBe("idle");
    expect(rt.task(t.id).background).toBeUndefined();
  });
  it("Antigravity: a sessão continua aberta em standby e relata quando termina", async () => {
    const rt = await runtime(["antigravity"]);
    rt.quietMs = 50;
    const t = await rt.createTask({ title: "Standby", agent: "antigravity" });
    await rt.send(t.id, "BACKGROUND");
    await parked(rt, t.id, 1);
    expect(open(rt, t.id)).toBe(true);
    expect(lastReply(rt, t.id).text).toBe("iniciado");
    await eventually(
      () => lastReply(rt, t.id).text === "concluído em segundo plano",
    );
    await eventually(() => !open(rt, t.id));
    expect(rt.task(t.id).status).toBe("idle");
    expect(rt.task(t.id).background).toBeUndefined();
  });
  it("Codex: a thread de um sub-agente não encerra nem preenche a conversa", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Filho", agent: "codex" });
    await rt.send(t.id, "CHILD");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).toBe("Olá, ação concluída.");
    expect(rt.store.entries(t.id).some((e) => e.text.includes("FILHO"))).toBe(
      false,
    );
  });
  it("trabalho em segundo plano não sobrevive a reiniciar o app", async () => {
    const root = await temp();
    let store = new Store(root);
    store.put("task", { ...task(root, "claude"), background: 2 });
    store.close();
    store = new Store(root);
    cleanups.push(() => store.close());
    expect(store.get<Task>("task", "task")).toMatchObject({
      status: "interrupted",
    });
    expect(store.get<Task>("task", "task").background).toBeUndefined();
  });
});
describe("conversas paralelas e notificações", () => {
  it("avisa as duas conversas quando alteram o mesmo arquivo ao mesmo tempo", async () => {
    const rt = await runtime(["codex", "claude", "devin"]);
    const root = await temp();
    const p = await rt.project(root);
    rt.store.put("project", { ...p, trusted: true });
    const create = (title: string, agent: AgentId) =>
      rt.createTask({ projectId: p.id, title, agent });
    const a = await create("A", "codex"),
      b = await create("B", "claude"),
      c = await create("C", "devin");
    const warnings = (id: string) =>
      rt.store.entries(id).filter((e) => e.kind === "warning");
    // One after the other is not a conflict.
    await rt.send(a.id, "EDIT");
    await idle(rt, a.id);
    await rt.send(b.id, "EDIT");
    await idle(rt, b.id);
    expect(warnings(a.id)).toHaveLength(0);
    expect(warnings(b.id)).toHaveLength(0);
    // A is still working and already changed the file when C changes it.
    await rt.send(a.id, "EDIT HOLD");
    await eventually(
      () =>
        rt.store.entries(a.id).filter((e) => e.kind === "activity").length ===
        2,
    );
    await rt.send(c.id, "EDIT");
    await idle(rt, c.id);
    expect(warnings(c.id)).toHaveLength(1);
    expect(warnings(c.id)[0].text).toMatch(/“A” também alterou src.shared\.ts/);
    expect(warnings(a.id)).toHaveLength(1);
    expect(warnings(a.id)[0].text).toContain("“C” também alterou");
    expect(warnings(b.id)).toHaveLength(0);
    await rt.interrupt(a.id);
  });
  it("pede atenção quando a tarefa termina, falha ou precisa de você", async () => {
    const rt = await runtime(["codex"]);
    const notices: { title: string; body: string; taskId?: string }[] = [];
    rt.attention = (n) => notices.push(n);
    const t = await rt.createTask({ title: "Avisos", agent: "codex" });
    await rt.send(t.id, "SLOW");
    // The queued message keeps the task working: one notice at the end.
    rt.enqueue(t.id, "segunda");
    await eventually(
      () =>
        rt.store.entries(t.id).filter((e) => e.kind === "assistant").length ===
          2 && rt.task(t.id).status === "idle",
    );
    expect(notices).toEqual([
      { title: "Avisos", body: "Codex terminou.", taskId: t.id },
    ]);
    await rt.send(t.id, "APPROVE");
    await eventually(() => rt.task(t.id).status === "waiting");
    expect(notices.at(-1)!.body).toBe("Aguardando você: Permitir execução?");
    await rt.interrupt(t.id);
    const before = notices.length;
    await rt.send(t.id, "FAILTURN");
    await eventually(() => rt.task(t.id).status === "failed");
    expect(notices.slice(before)).toEqual([
      { title: "Avisos", body: "A execução falhou.", taskId: t.id },
    ]);
  });
});
describe("prompts salvos", () => {
  const finished = (rt: Runtime) =>
    eventually(() =>
      rt
        .quickRuns()
        .every((r) => r.status !== "running" && r.status !== "waiting"),
    );
  it("rodam à parte com o agente da tarefa aberta e podem virar conversa", async () => {
    const rt = await runtime(["codex", "claude"]);
    const t = await rt.createTask({ title: "Principal", agent: "claude" });
    await rt.send(t.id, "HOLD");
    const echo = rt.savePrompt({
      name: "Eco",
      text: "ECHO pedido rápido",
      projectId: "",
      mode: "plan",
    });
    const started = await rt.startQuick(echo.id, t.id);
    expect(started).toMatchObject({ agent: "claude", mode: "plan" });
    await finished(rt);
    const done = rt.quickRuns()[0];
    expect(done.status).toBe("done");
    expect(done.reply).toContain("ECHO pedido rápido");
    // The open task keeps working and its chat stays as it was.
    expect(rt.task(t.id).status).toBe("running");
    expect(rt.store.entries(t.id).map((e) => e.text)).toEqual(["HOLD"]);
    // Each prompt runs with its own permission mode.
    const mode = rt.savePrompt({
      name: "Modo",
      text: "MODE",
      projectId: "",
      mode: "bypass",
    });
    await rt.startQuick(mode.id, t.id);
    await finished(rt);
    expect(rt.quickRuns()[0]).toMatchObject({ name: "Modo" });
    expect(rt.quickRuns()[0].reply).toContain("bypassPermissions");
    const kept = await rt.keepQuick(done.id);
    expect(kept).toMatchObject({
      title: "Eco",
      agent: "claude",
      mode: "plan",
      nativeId: "native-claude",
    });
    expect(rt.store.entries(kept.id).map((e) => [e.kind, e.text])).toEqual([
      ["user", "ECHO pedido rápido"],
      ["assistant", done.reply],
    ]);
    expect(rt.quickRuns().map((r) => r.name)).toEqual(["Modo"]);
    await rt.interrupt(t.id);
  });
  it("Claude em só leitura responde sem pedir para sair do planejamento", async () => {
    const rt = await runtime(["claude"]);
    const ask = (mode: "plan" | "execute") =>
      rt.savePrompt({ name: mode, text: "EXITPLAN", projectId: "", mode });
    await rt.startQuick(ask("plan").id);
    await finished(rt);
    expect(rt.quickRuns()[0]).toMatchObject({ status: "done" });
    expect(rt.quickRuns()[0].reply).toContain("só de leitura");
    // With permission to execute, leaving plan mode is up to the user.
    await rt.startQuick(ask("execute").id);
    await eventually(() => rt.quickRuns()[0].status === "waiting");
    expect(rt.quickRuns()[0].request?.tool).toBe("ExitPlanMode");
    await rt.stopQuick(rt.quickRuns()[0].id);
  });
  it("aprovação no painel, confiança no projeto e exclusão", async () => {
    const rt = await runtime(["codex"]);
    const approve = rt.savePrompt({
      name: "Testes",
      text: "APPROVE",
      projectId: "",
      mode: "execute",
    });
    const started = await rt.startQuick(approve.id);
    expect(started.agent).toBe("codex");
    await eventually(() => rt.quickRuns()[0].status === "waiting");
    rt.respondQuick(started.id, { decision: "accept" });
    await finished(rt);
    expect(rt.quickRuns()[0].activity).toContain("Terminal · decision:accept");
    const p = await rt.project(await temp());
    const local = rt.savePrompt({
      name: "Local",
      text: "Olá",
      projectId: p.id,
      mode: "plan",
    });
    await expect(rt.startQuick(local.id)).rejects.toThrow("Confie no projeto");
    rt.deletePrompt(local.id);
    expect(rt.store.snapshot().prompts.map((x) => x.name)).toEqual(["Testes"]);
  });
});
describe("confirmação antes de apagar", () => {
  const files = async (dir: string, n: number) => {
    await mkdir(dir, { recursive: true });
    for (let i = 0; i < n; i++) await writeFile(join(dir, `${i}.txt`), "x");
  };
  const pending = (rt: Runtime, id: string) =>
    rt.store
      .entries(id)
      .filter((e) => e.kind === "request" && !e.resolved)
      .at(-1)!;
  it("Claude: apagar o que já existia antes da conversa para, mesmo em Bypass", async () => {
    const rt = await runtime(["claude"]);
    const p = await rt.project(await temp());
    rt.store.put("project", { ...p, trusted: true });
    await files(join(p.path, "antiga"), 3);
    await new Promise((r) => setTimeout(r, 30));
    const t = await rt.createTask({
      title: "Limpeza",
      agent: "claude",
      projectId: p.id,
    });
    expect(t.mode).toBe("bypass");
    // What the agent made during the conversation goes on its own, however big.
    await new Promise((r) => setTimeout(r, 30));
    await files(join(t.cwd, "renders"), 60);
    await rt.send(t.id, "DELETE:rm -rf renders");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).toBe("liberado");
    // Files from before: the user sees what it reaches and decides.
    await rt.send(t.id, "DELETE:rm -rf antiga renders");
    await eventually(() => rt.task(t.id).status === "waiting");
    const asked = pending(rt, t.id);
    expect(asked.request!.blast).toMatchObject({
      files: 63,
      dirs: 2,
      outside: false,
      existing: { files: 3, bytes: 3 },
    });
    rt.respond(t.id, asked.id, { decision: "decline" });
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).toMatch(
      /^bloqueado: O usuário viu o alcance no Codebit \(Apaga 63 arquivos/,
    );
    // Allowed: it runs, and when Claude asks about it again the answer is
    // already given.
    await rt.send(t.id, "DELETEASK:rm -rf antiga");
    await eventually(() => rt.task(t.id).status === "waiting");
    rt.respond(t.id, pending(rt, t.id).id, { decision: "accept" });
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).toBe("de novo: allow");
    expect(
      rt.store.entries(t.id).filter((e) => e.kind === "request"),
    ).toHaveLength(2);
    // Turned off, nothing stops.
    rt.store.saveSettings({
      ...rt.store.settings(),
      deleteGuard: { ...defaultDeleteGuard, enabled: false },
    });
    await rt.send(t.id, "DELETE:rm -rf antiga");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).toBe("liberado");
  });
  it("Codex: o pedido de aprovação mostra o alcance do comando", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Limpar", agent: "codex" });
    rt.updateTask(t.id, { mode: "execute" });
    await files(join(t.cwd, "saida"), 3);
    await rt.send(t.id, "APPROVE:rm -rf saida");
    await eventually(() => rt.task(t.id).status === "waiting");
    expect(pending(rt, t.id).request!.blast).toMatchObject({
      files: 3,
      summary: "Apaga 3 arquivos e 1 pasta · 3 bytes",
    });
    await rt.interrupt(t.id);
  });
});
describe("imagens pelos agentes", () => {
  it("MCP salva GIF sem converter a animação e retorna seus metadados", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "GIF", agent: "codex" });
    rt.images.generate = async (id, prompt, options) => rt.images.save(id, prompt, options, animatedGif);
    const result = await rt.imageTool(t.id, { prompt: "Piscar", outputFormat: "gif", frameCount: 2, frameDurationMs: 100, saveAs: "animacoes/luz" });
    const info = JSON.parse(result.content[0].text!);
    expect(info).toMatchObject({ format: "gif", frames: 2, durationMs: 200 });
    expect(info.savedTo).toMatch(/luz\.gif$/);
    expect(await readFile(info.savedTo)).toEqual(animatedGif);
    expect(result.content).toHaveLength(1);
    await expect(rt.imageTool(t.id, { prompt: "Piscar", outputFormat: "gif", saveAs: "luz.png" })).rejects.toThrow(".gif");
  });

  // A 1×1 grayscale PNG with no alpha channel.
  const opaque = () => {
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8uoAAAAASUVORK5CYII=",
      "base64",
    );
    bytes[25] = 0;
    return bytes;
  };
  it("aceita formato, fundo, referências da pasta e salva no projeto", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Arte", agent: "codex" });
    await mkdir(join(t.cwd, "refs"), { recursive: true });
    await writeFile(join(t.cwd, "refs", "base.png"), opaque());
    const result = await rt.imageTool(t.id, {
      prompt: "Um elmo",
      images: ["refs/base.png"],
      aspect: "landscape",
      background: "transparent",
      saveAs: "concepts/elmo",
    });
    const info = JSON.parse(result.content[0].text!);
    expect(info).toMatchObject({
      savedTo: join(t.cwd, "concepts", "elmo.png"),
      width: 1,
      height: 1,
      transparent: false,
      promptKept: true,
    });
    expect(info.revisedPrompt).toBeUndefined();
    // Asked for transparency and did not get it: the agent is told.
    expect(info.warnings[0]).toContain("não devolveu fundo transparente");
    expect(await readFile(info.savedTo)).toEqual(opaque());
    expect(result.content[1]).toMatchObject({
      type: "image",
      mimeType: "image/png",
    });
    const [artifact] = rt.store.artifacts(t.id);
    expect(artifact.options).toMatchObject({
      size: "1536x1024",
      background: "transparent",
    });
    expect(artifact.references).toEqual([join(t.cwd, "refs", "base.png")]);
    // A rewritten prompt goes back to the agent.
    const rewritten = JSON.parse(
      (await rt.imageTool(t.id, { prompt: "REWRITE" })).content[0].text!,
    );
    expect(rewritten).toMatchObject({
      promptKept: false,
      revisedPrompt: "versão reescrita pelo modelo",
    });
    // Copies stay inside the task folder, as PNG; references must exist.
    await expect(
      rt.imageTool(t.id, { prompt: "x", saveAs: "../fora.png" }),
    ).rejects.toThrow("dentro da pasta");
    await expect(
      rt.imageTool(t.id, { prompt: "x", saveAs: "a.jpg" }),
    ).rejects.toThrow(".png");
    await expect(
      rt.imageTool(t.id, { prompt: "x", images: ["nada.png"] }),
    ).rejects.toThrow("Imagem não encontrada");
    // Planning never generates.
    rt.updateTask(t.id, { mode: "plan" });
    await expect(rt.imageTool(t.id, { prompt: "x" })).rejects.toThrow(
      "planejamento",
    );
  });
});
describe("chat rápido", () => {
  const settle = (rt: Runtime) =>
    eventually(() =>
      rt
        .quickRuns()
        .every((r) => r.status !== "running" && r.status !== "waiting"),
    );
  it("cada mensagem retoma a sessão anterior, sem criar conversa", async () => {
    const rt = await runtime(["codex"]);
    const first = await rt.startQuickChat({
      text: "WHERE",
      agent: "codex",
      mode: "plan",
    });
    expect(first).toMatchObject({ kind: "chat", name: "Chat rápido" });
    await settle(rt);
    const one = rt.quickRuns()[0];
    expect(one.status).toBe("done");
    // No project: a scratch folder of Codebit, in a fresh session.
    expect(JSON.parse(one.reply)).toEqual({
      resumed: null,
      cwd: join(rt.store.root, "scratch", "quick"),
    });
    expect(one.nativeId).toBe("native-codex");
    // While an answer is on the way, the next message waits.
    const slow = await rt.startQuickChat({
      text: "SLOW ECHO segunda",
      agent: "codex",
      mode: "execute",
      after: one.id,
    });
    await expect(
      rt.startQuickChat({
        text: "terceira",
        agent: "codex",
        mode: "plan",
        after: slow.id,
      }),
    ).rejects.toThrow("Aguarde a resposta anterior");
    await settle(rt);
    // Only the latest message's run is kept, and it is not a conversation.
    expect(rt.quickRuns().map((r) => r.id)).toEqual([slow.id]);
    expect(rt.quickRuns()[0]).toMatchObject({
      mode: "execute",
      nativeId: "native-codex",
    });
    expect(rt.store.snapshot().tasks).toHaveLength(0);
    const third = await rt.startQuickChat({
      text: "WHERE",
      agent: "claude" as any,
      mode: "plan",
      after: slow.id,
    });
    // The agent and folder are those of the first message.
    expect(third.agent).toBe("codex");
    await settle(rt);
    expect(JSON.parse(rt.quickRuns()[0].reply).resumed).toBe("native-codex");
    // A run that is gone cannot be continued.
    await expect(
      rt.startQuickChat({
        text: "oi",
        agent: "codex",
        mode: "plan",
        after: one.id,
      }),
    ).rejects.toThrow("Este chat rápido terminou");
  });
  it("trabalha na pasta do projeto escolhido e vira conversa com tudo", async () => {
    const rt = await runtime(["codex"]);
    const dir = await temp();
    const p = await rt.project(dir);
    await expect(
      rt.startQuickChat({
        text: "oi",
        agent: "codex",
        mode: "plan",
        projectId: p.id,
      }),
    ).rejects.toThrow("Confie no projeto");
    rt.store.put("project", { ...p, trusted: true });
    const notices: string[] = [];
    rt.attention = (n) => notices.push(n.body);
    await rt.startQuickChat({
      text: "WHERE",
      agent: "codex",
      mode: "plan",
      projectId: p.id,
    });
    await settle(rt);
    const first = rt.quickRuns()[0];
    expect(JSON.parse(first.reply).cwd).toBe(p.path);
    expect(notices).toEqual(["Resposta pronta."]);
    const second = await rt.startQuickChat({
      text: "ECHO e agora?",
      agent: "codex",
      mode: "plan",
      after: first.id,
    });
    await settle(rt);
    // Keeping it makes a conversation with every exchange.
    const reply = rt.quickRuns()[0].reply;
    const task = await rt.keepQuickChat(second.id, [
      { user: "WHERE", assistant: first.reply },
      { user: "ECHO e agora?", assistant: reply },
    ]);
    expect(task).toMatchObject({
      title: "WHERE",
      projectId: p.id,
      agent: "codex",
      mode: "plan",
      nativeId: "native-codex",
    });
    expect(rt.store.entries(task.id).map((e) => [e.kind, e.text])).toEqual([
      ["user", "WHERE"],
      ["assistant", first.reply],
      ["user", "ECHO e agora?"],
      ["assistant", reply],
    ]);
    expect(rt.quickRuns()).toHaveLength(0);
  });
});
describe("plano no modo Planejar", () => {
  it("falha ao mudar permissões mantém plano pendente e permite nova aprovação", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Plano", agent: "claude" });
    rt.updateTask(t.id, { mode: "plan" });
    await rt.send(t.id, "PLAN");
    await eventually(() => rt.task(t.id).status === "waiting" && !!rt.task(t.id).plan);
    const session = (rt as any).sessions.get(t.id) as AgentSession;
    const change = vi.spyOn(session, "setMode").mockRejectedValue(new Error("Modo não disponível"));
    const revision = rt.task(t.id).plan!.revision!;
    await expect(rt.approvePlan(t.id, revision)).rejects.toThrow("Modo não disponível");
    expect(rt.task(t.id).mode).toBe("plan");
    expect(rt.task(t.id).status).toBe("waiting");
    expect(rt.store.entries(t.id).some(e => e.request?.plan && !e.resolved)).toBe(true);
    change.mockRestore();
    await rt.approvePlan(t.id, revision);
    await idle(rt, t.id);
    expect(rt.task(t.id).mode).toBe("bypass");
  });
  it("Claude: após pedir mudanças, aprova o plano revisado sem novo ExitPlanMode", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Revisar plano", agent: "claude" });
    rt.updateTask(t.id, { mode: "plan" });
    await rt.send(t.id, "PLAN");
    await eventually(() => rt.task(t.id).status === "waiting" && !!rt.task(t.id).plan);
    const original = rt.task(t.id).plan!;
    const request = rt.store.entries(t.id).findLast(e => e.request?.plan)!;
    rt.respond(t.id, request.id, { decision: "decline" });
    await idle(rt, t.id);
    await rt.send(t.id, "ECHO # Plano revisado\n\n1. Preservar os dados\n2. Conferir o resultado");
    await idle(rt, t.id);
    const revised = rt.task(t.id).plan!;
    expect(revised.text).toContain("Preservar os dados");
    expect(revised.revision).not.toBe(original.revision);
    expect(rt.store.entries(t.id).filter(e => e.request?.plan && !e.resolved)).toHaveLength(0);
    await expect(rt.approvePlan(t.id, original.revision!)).rejects.toThrow("mudou");
    await rt.approvePlan(t.id, revised.revision!);
    expect(rt.task(t.id).mode).toBe("bypass");
    await idle(rt, t.id);
    expect(rt.store.entries(t.id).filter(e => e.kind === "user").at(-1)?.text).toContain(revised.text);
    await rt.send(t.id, "MODE");
    await idle(rt, t.id);
    expect(JSON.parse(lastReply(rt, t.id).text).permissionMode).toBe("bypassPermissions");
  });
  it("Codex: aprova plano salvo e recusa aprovação enquanto há mudanças em andamento", async () => {
    const rt = await runtime(["codex"]);
    rt.store.saveSettings({ ...rt.store.settings(), defaultMode: "plan" });
    const t = await rt.createTask({ title: "Plano", agent: "codex" });
    await rt.send(t.id, "Planeje");
    await idle(rt, t.id);
    const revision = rt.task(t.id).plan!.revision!;
    await rt.send(t.id, "HOLD");
    await expect(rt.approvePlan(t.id, revision)).rejects.toThrow("Aguarde");
    await rt.interrupt(t.id);
    await expect(rt.approvePlan(t.id, revision)).rejects.toThrow("última orientação");
    await rt.send(t.id, "ECHO # Plano atual");
    await idle(rt, t.id);
    await rt.approvePlan(t.id, rt.task(t.id).plan!.revision!);
    expect(rt.task(t.id).mode).toBe("execute");
    await idle(rt, t.id);
  });
  it("Claude: o plano vai para o painel como .md e aprovar muda o modo", async () => {
    const rt = await runtime(["claude"]);
    const shown: string[] = [];
    (rt as any).emit = (e: any) => e.type === "plan" && shown.push(e.taskId);
    const t = await rt.createTask({ title: "Plano", agent: "claude" });
    rt.updateTask(t.id, { mode: "plan" });
    await rt.send(t.id, "PLAN");
    await eventually(() => rt.task(t.id).status === "waiting");
    const plan = rt.task(t.id).plan!;
    expect(plan.text).toContain("# Plano de teste");
    expect(plan.text).toContain("- passo dois");
    expect(plan.path).toMatch(/codebit-plano-\d+\.md$/);
    expect(await readFile(plan.path, "utf8")).toBe(plan.text);
    expect(shown).toEqual([t.id]);
    // The chat keeps a short card, not the raw tool input.
    const card = rt.store.entries(t.id).find((e) => e.kind === "request")!;
    expect(card.request).toMatchObject({
      title: "Plano pronto para revisão",
      detail: "",
      plan: true,
    });
    rt.respond(t.id, card.id, { decision: "accept" });
    expect(rt.task(t.id).mode).toBe("bypass");
    await idle(rt, t.id);
    await rt.send(t.id, "MODE");
    await idle(rt, t.id);
    expect(JSON.parse(lastReply(rt, t.id).text).permissionMode).toBe(
      "bypassPermissions",
    );
  });
  it("Claude: setMode muda o modo da sessão aberta", async () => {
    const events: AgentEvent[] = [];
    const session = new ClaudeSession(
      installation("claude"),
      { ...task(await temp(), "claude"), mode: "plan" },
      {},
      (e) => events.push(e),
    );
    cleanups.push(() => session.close());
    await session.setMode("execute");
    await session.send("MODE", []);
    await eventually(() => events.some((e) => e.type === "done"));
    const text = events
      .filter((e) => e.type === "text")
      .map((e: any) => e.text)
      .join("");
    expect(JSON.parse(text).permissionMode).toBe("manual");
  });
  it("Codex: a resposta no modo Planejar e o item de plano viram o plano", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Plano", agent: "codex" });
    rt.updateTask(t.id, { mode: "plan" });
    await rt.send(t.id, "Planeje");
    await idle(rt, t.id);
    await eventually(() => !!rt.task(t.id).plan);
    const plan = rt.task(t.id).plan!;
    expect(plan.text).toBe("Olá, ação concluída.");
    expect(plan.path).toBe(join(rt.store.root, "plans", `${t.id}.md`));
    expect(await readFile(plan.path, "utf8")).toBe("Olá, ação concluída.");
    // Outside plan mode the reply is not a plan, but a native plan item is.
    rt.updateTask(t.id, { mode: "execute" });
    await rt.send(t.id, "PLANITEM");
    await idle(rt, t.id);
    await eventually(() => rt.task(t.id).plan!.text.includes("Plano do Codex"));
  });
});
describe("contexto, skills e comandos", () => {
  for (const [agent, usage, command] of [
    ["codex", { used: 1200, size: 200000 }, "revisar"],
    ["claude", { used: 1200, size: 500000 }, "revisar"],
    ["devin", { used: 900, size: 262000 }, "compact"],
  ] as const)
    it(`${agent}: informa o uso de contexto e os comandos disponíveis`, async () => {
      const events: AgentEvent[] = [];
      const session = new sessions[agent](
        installation(agent),
        task(await temp(), agent),
        {},
        (e) => events.push(e),
      );
      cleanups.push(() => session.close());
      // The total of the answer; Claude's breakdown has a test of its own.
      await session.send("Olá NOCONTEXT", []);
      await eventually(() => events.some((e) => e.type === "done"));
      expect(events.filter((e) => e.type === "usage").at(-1)).toEqual({
        type: "usage",
        ...usage,
      });
      const listed = events.find((e) => e.type === "commands") as any;
      expect(listed.commands.map((c: any) => c.name)).toEqual([command]);
    });
  it("Codex envia as skills citadas com $nome", async () => {
    let text = "";
    let done = false;
    const session = new CodexSession(
      installation("codex"),
      task(await temp(), "codex"),
      {},
      (e) => {
        if (e.type === "text") text += e.text;
        if (e.type === "done") done = true;
      },
    );
    cleanups.push(() => session.close());
    await session.send("SKILLS use $revisar e $inexistente", []);
    await eventually(() => done);
    expect(JSON.parse(text)).toEqual([
      { type: "skill", name: "revisar", path: "C:/skills/revisar/SKILL.md" },
    ]);
  });
  it("lista skills e comandos de cada CLI na pasta da tarefa", async () => {
    const rt = await runtime(["codex", "claude", "devin"]);
    const list = async (agent: AgentId) => {
      const t = await rt.createTask({ title: agent, agent });
      return rt.commands(t.id);
    };
    expect(await list("codex")).toEqual([
      {
        name: "revisar",
        description: "Revisa o código",
        kind: "skill",
        path: "C:/skills/revisar/SKILL.md",
      },
    ]);
    expect(await list("claude")).toEqual([
      {
        name: "revisar",
        description: "Revisa o código",
        kind: "command",
        hint: "[arquivo]",
      },
    ]);
    // Model-only Devin skills cannot be typed by the user.
    expect(await list("devin")).toEqual([
      { name: "revisar", description: "Revisa o código", kind: "skill" },
    ]);
    const p = await rt.project(await temp());
    const untrusted = await rt.createTask({
      projectId: p.id,
      title: "x",
      agent: "claude",
    });
    expect(await rt.commands(untrusted.id)).toEqual([]);
  });
  it("guarda o contexto usado e o descarta ao trocar de modelo", async () => {
    const rt = await runtime(["claude"]);
    const t = await rt.createTask({ title: "Contexto", agent: "claude" });
    await rt.send(t.id, "Olá");
    await idle(rt, t.id);
    // Claude Code tells what the context is made of, at no model cost.
    const context = rt.task(t.id).context!;
    expect(context).toMatchObject({
      used: 100000,
      size: 200000,
      deferred: 21000,
    });
    expect(context.parts!.map((p) => [p.id, p.tokens])).toEqual([
      ["instructions", 2700],
      ["tools", 10500],
      ["skills", 5200],
      ["conversation", 81600],
      ["reserve", 33000],
    ]);
    const [instructions, tools, , conversation] = context.parts!;
    expect(instructions.items).toContainEqual({
      label: "CLAUDE.md (projeto)",
      tokens: 300,
    });
    // MCP tools left out of the context do not count.
    expect(tools.items).toEqual([
      { label: "Ferramentas do Claude Code", tokens: 9500 },
      { label: "MCP · codebit_images", tokens: 1000 },
    ]);
    expect(conversation.items![0]).toEqual({
      label: "Resultados de ferramentas (arquivos lidos, saídas de comandos)",
      tokens: 60000,
    });
    // Without the breakdown (older versions), the total of the answer.
    const old = await rt.createTask({ title: "Antigo", agent: "claude" });
    await rt.send(old.id, "NOCONTEXT");
    await idle(rt, old.id);
    expect(rt.task(old.id).context).toEqual({ used: 1200, size: 500000 });
    expect(rt.updateTask(t.id, { model: "outro" }).context).toBeUndefined();
  });
  it("trocar de agente e voltar sem novas mensagens não reenvia contexto", async () => {
    const rt = await runtime(["codex", "claude"]);
    const t = await rt.createTask({ title: "Volta", agent: "claude" });
    await rt.send(t.id, "Primeira");
    await idle(rt, t.id);
    // Replies from 0.1.x did not record which agent wrote them.
    rt.store.put("entry", { ...lastReply(rt, t.id), agent: undefined });
    rt.updateTask(t.id, { agent: "codex" });
    rt.updateTask(t.id, { agent: "claude" });
    await rt.send(t.id, "ECHO volta");
    await idle(rt, t.id);
    expect(lastReply(rt, t.id).text).not.toContain("Contexto da conversa");
  });
});
describe("modo multitarefa", () => {
  it("inicia tarefas no quadro que rodam em paralelo", async () => {
    const rt = await runtime(["codex", "devin"]);
    const a = await rt.startOnBoard({ agent: "codex", text: "HOLD primeira" });
    const b = await rt.startOnBoard({
      agent: "devin",
      text: "HOLD segunda\ncom detalhes",
    });
    expect(b.title).toBe("HOLD segunda");
    // Conversations without a project have their own folders.
    await eventually(
      () =>
        rt.task(a.id).status === "running" &&
        rt.task(b.id).status === "running",
    );
    const cards = rt.board();
    expect(cards.map((c) => c.task.id)).toEqual([a.id, b.id]);
    expect(cards[0].entries.map((e) => e.text)).toContain("HOLD primeira");
    await rt.interrupt(a.id);
    await rt.interrupt(b.id);
  });
  it("mostra pedidos pendentes e tira tarefas do quadro", async () => {
    const rt = await runtime(["devin"]);
    const t = await rt.startOnBoard({ agent: "devin", text: "APPROVE" });
    await eventually(() => rt.board()[0]?.entries.some((e) => !!e.request));
    const [card] = rt.board();
    expect(card.entries.at(-1)!.kind).toBe("request");
    expect(card.entries.at(-1)!.resolved).toBeFalsy();
    const since = rt.task(t.id).boardAt;
    expect(rt.setBoard(t.id, true).boardAt).toBe(since);
    rt.setBoard(t.id, false);
    expect(rt.board()).toEqual([]);
    await rt.interrupt(t.id);
  });
  it("não cria tarefa em projeto sem confiança", async () => {
    const rt = await runtime(["codex"]);
    const p = await rt.project(await temp());
    await expect(
      rt.startOnBoard({ projectId: p.id, agent: "codex", text: "x" }),
    ).rejects.toThrow("Confie no projeto");
    expect(rt.store.all("task")).toEqual([]);
  });
});
describe("cota do plano e imagens do agente", () => {
  it("lê o /usage do Claude Code com os horários de renovação", () => {
    const windows = parseClaudeUsage(
      [
        "You are currently using your subscription",
        "",
        "Current session: 27% used · resets Sep 25, 7:29pm (America/Sao_Paulo)",
        "Current week (all models): 40% used · resets Sep 26, 10:59pm (America/Sao_Paulo)",
        "Current week (Fable): 0% used · resets Sep 26, 11pm (America/Sao_Paulo)",
      ].join("\n"),
      new Date(2026, 8, 25, 12, 0),
    );
    expect(windows).toEqual([
      {
        label: "Sessão (5 horas)",
        usedPercent: 27,
        resetsAt: new Date(2026, 8, 25, 19, 29).getTime() / 1000,
      },
      {
        label: "Semana · todos os modelos",
        usedPercent: 40,
        resetsAt: new Date(2026, 8, 26, 22, 59).getTime() / 1000,
      },
      {
        label: "Semana · Fable",
        usedPercent: 0,
        resetsAt: new Date(2026, 8, 26, 23, 0).getTime() / 1000,
      },
    ]);
  });
  it("consulta a cota de cada CLI e reaproveita a leitura recente", async () => {
    const rt = await runtime(["codex", "claude", "devin"]);
    const codex = await rt.quota("codex");
    expect(codex).toMatchObject({
      plan: "Pro",
      note: "Créditos disponíveis: 12.",
      windows: [
        { label: "Sessão (5 horas)", usedPercent: 42, resetsAt: 1790000000 },
        { label: "Semana", usedPercent: 99, resetsAt: 1790500000 },
      ],
    });
    expect(await rt.quota("codex")).toBe(codex);
    expect(
      (await rt.quota("claude")).windows.map((w) => [w.label, w.usedPercent]),
    ).toEqual([
      ["Sessão (5 horas)", 27],
      ["Semana · todos os modelos", 40],
      ["Semana · Fable", 0],
    ]);
    expect(await rt.quota("devin")).toMatchObject({
      plan: "Devin Pro",
      windows: [],
    });
  });
  it("atualiza a cota com os dados que chegam durante as respostas", async () => {
    const rt = await runtime(["codex", "claude"]);
    await rt.quota("codex");
    await rt.quota("claude");
    for (const agent of ["codex", "claude"] as const) {
      const t = await rt.createTask({ title: agent, agent });
      await rt.send(t.id, "LIMITS");
      await idle(rt, t.id);
    }
    const windows = (agent: AgentId) =>
      rt.agents
        .find((a) => a.id === agent)!
        .quota!.windows.map((w) => [w.label, w.usedPercent]);
    expect(windows("codex")).toEqual([
      ["Sessão (5 horas)", 42],
      ["Semana", 100],
    ]);
    expect(windows("claude")).toEqual([
      ["Sessão (5 horas)", 50],
      ["Semana · todos os modelos", 41],
      ["Semana · Fable", 0],
    ]);
  });
  it("publica no chat as imagens que o Codex gera com a própria ferramenta", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Imagem", agent: "codex" });
    await rt.send(t.id, "IMAGE");
    await idle(rt, t.id);
    const image = rt.store.entries(t.id).find((e) => e.kind === "image")!;
    expect(image.text).toBe("um raio verde");
    const [artifact] = rt.store.artifacts(t.id);
    expect(artifact).toMatchObject({
      id: image.artifactId,
      provider: "codex",
      model: "gpt-image",
    });
    expect((await readFile(artifact.path)).subarray(1, 4).toString()).toBe(
      "PNG",
    );
  });
});
describe("fila de mensagens", () => {
  const userTexts = (rt: Runtime, id: string) =>
    rt.store
      .entries(id)
      .filter((e) => e.kind === "user")
      .map((e) => e.text);
  it("envia a próxima mensagem quando o agente termina", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Fila", agent: "codex" });
    await rt.send(t.id, "SLOW primeira");
    await eventually(() => rt.task(t.id).status === "running");
    rt.enqueue(t.id, "segunda");
    expect(rt.task(t.id).queue).toHaveLength(1);
    await eventually(
      () => userTexts(rt, t.id).length === 2 && rt.task(t.id).status === "idle",
    );
    expect(userTexts(rt, t.id)).toEqual(["SLOW primeira", "segunda"]);
    expect(rt.task(t.id).queue).toEqual([]);
  });
  it("edita, reordena e remove; aguarda confiança no projeto", async () => {
    const rt = await runtime(["codex"]);
    const p = await rt.project(await temp());
    const t = await rt.createTask({
      projectId: p.id,
      title: "Fila",
      agent: "codex",
    });
    const [a, b, c] = ["a", "b", "c"].map((text) => rt.enqueue(t.id, text));
    // Untrusted projects keep the queue instead of starting the CLI.
    expect(rt.task(t.id).queue).toHaveLength(3);
    rt.setQueue(t.id, [
      { id: c.id, text: "c editada" },
      { id: a.id, text: "a" },
    ]);
    expect(rt.task(t.id).queue!.map((q) => q.text)).toEqual(["c editada", "a"]);
    expect(() => rt.setQueue(t.id, [{ id: b.id, text: "b" }])).toThrow(
      "não encontrada",
    );
    expect(() => rt.setQueue(t.id, [{ id: a.id, text: " " }])).toThrow("vazia");
  });
  it("enviar agora injeta a mensagem na resposta do Codex", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Codex", agent: "codex" });
    await rt.send(t.id, "HOLD");
    await eventually(() => rt.task(t.id).status === "running");
    const item = rt.enqueue(t.id, "extra");
    expect(await rt.sendQueued(t.id, item.id)).toBe("steered");
    expect(rt.task(t.id).queue).toEqual([]);
    await idle(rt, t.id);
    expect(userTexts(rt, t.id)).toEqual(["HOLD", "extra"]);
    expect(lastReply(rt, t.id).text).toContain("steer:extra");
  });
  for (const agent of ["claude", "devin"] as const)
    it(`${agent}: enviar agora durante a resposta vira a próxima da fila`, async () => {
      const rt = await runtime([agent]);
      const t = await rt.createTask({ title: agent, agent });
      await rt.send(t.id, "HOLD");
      await eventually(() => rt.task(t.id).status === "running");
      const a = rt.enqueue(t.id, "a");
      const b = rt.enqueue(t.id, "b");
      expect(await rt.sendQueued(t.id, b.id)).toBe("next");
      expect(rt.task(t.id).queue!.map((q) => q.id)).toEqual([b.id, a.id]);
      await rt.interrupt(t.id);
      // An interrupted response does not release the queue.
      expect(rt.task(t.id).queue).toHaveLength(2);
      expect(await rt.sendQueued(t.id, a.id)).toBe("sent");
      await eventually(() => userTexts(rt, t.id).includes("a"));
    });
});
describe("workflows de imagens", () => {
  it("aplica prompt, modelo e seed sem alterar o preset", () => {
    const preset = sdxlPreset();
    const bound = bindWorkflow(preset, {
      prompt: "Uma paisagem",
      model: "sdxl.safetensors",
      seed: 42,
      width: 1024,
      height: 1024,
    });
    expect(bound["6"].inputs.text).toBe("Uma paisagem");
    expect(bound["3"].inputs.seed).toBe(42);
    expect(preset.graph["6"].inputs.text).toBe("");
    validateWorkflow(preset);
  });
  it("rejeita mapeamentos inexistentes e prototype pollution", () => {
    const preset = sdxlPreset();
    preset.bindings.prompt = "__proto__.inputs.text";
    expect(() => bindWorkflow(preset, { prompt: "x" })).toThrow();
    preset.bindings.prompt = "999.inputs.text";
    expect(() => bindWorkflow(preset, { prompt: "x" })).toThrow();
  });
  it("edição SDXL usa a imagem carregada como latente", () => {
    const preset = sdxlPreset(true);
    const bound = bindWorkflow(preset, { image: "input.png" });
    expect(bound["10"].inputs.image).toBe("input.png");
    expect(bound["3"].inputs.latent_image).toEqual(["11", 0]);
  });
});
describe("transferência de contexto", () => {
  it.each(["codex", "claude", "devin"] as const)(
    "%s: o agente de origem prepara o prompt antes da criação da tarefa",
    async (agent) => {
      const rt = await runtime([agent]);
      const t = await rt.createTask({ title: "Trabalho em andamento", agent });
      await rt.send(t.id, "Precisamos preservar as decisões da conversa.");
      await idle(rt, t.id);
      const nativeId = rt.task(t.id).nativeId;
      const before = rt.store.entries(t.id);
      const summary = await rt.handoffSummary(t.id);
      expect(summary).toContain(`Prompt preparado pelo agente ${agent}`);
      expect(summary).not.toContain("Contexto visível");
      expect(rt.task(t.id)).toMatchObject({ status: "idle", nativeId, agent });
      expect(rt.store.entries(t.id).slice(0, before.length)).toEqual(before);
      expect(rt.store.all<Task>("task")).toHaveLength(1);
      const edited = summary + "\nComece pelos testes pendentes.";
      const result = await rt.handoff(
        t.id,
        agent === "codex" ? "claude" : "codex",
        edited,
      );
      expect(result.draft).toBe(edited);
      expect(result.task).toMatchObject({
        parentId: t.id,
        cwd: t.cwd,
        status: "idle",
      });
      expect(result.task.nativeId).toBeUndefined();
      expect(
        rt.store.entries(result.task.id).some((e) => e.kind === "user"),
      ).toBe(false);
    },
  );
  it("retoma a sessão nativa da origem e preserva seu plano", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "HANDOFF_INSPECT", agent: "codex" });
    const request = rt.entry(t.id, "user", "Prepare um plano.");
    const plan = {
      text: "Plano original aprovado para revisão",
      path: "original.md",
      agent: "codex" as const,
      at: "hoje",
      sourceEntryId: request.id,
    };
    rt.updateTask(t.id, { nativeId: "original-thread", mode: "plan", plan });
    const result = JSON.parse(await rt.handoffSummary(t.id));
    expect(result.resumed).toBe("original-thread");
    expect(result.mode.sandbox).toBe("read-only");
    expect(result.prompt).toContain(plan.text);
    expect(rt.task(t.id).plan).toEqual(plan);
    expect(rt.task(t.id).mode).toBe("plan");
    await rt.approvePlan(t.id, plan.at);
    await idle(rt, t.id);
    expect(rt.task(t.id).mode).toBe("bypass");
  });
  it("sem sessão nativa, inclui o início da conversa e exclui pensamentos internos", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "HANDOFF_INSPECT", agent: "codex" });
    rt.entry(
      t.id,
      "user",
      "Requisito inicial: preservar compatibilidade da API.",
    );
    rt.entry(t.id, "thought", "PENSAMENTO_INTERNO_NAO_TRANSFERIR");
    for (let i = 0; i < 12; i++)
      rt.entry(t.id, "assistant", `Decisão ${i}: ${"x".repeat(2000)}`, {
        agent: "codex",
      });
    const result = JSON.parse(await rt.handoffSummary(t.id));
    expect(result.prompt).toContain(
      "Requisito inicial: preservar compatibilidade da API.",
    );
    expect(result.prompt).toContain("Decisão 11");
    expect(result.prompt).not.toContain("PENSAMENTO_INTERNO_NAO_TRANSFERIR");
  });
  it("inclui o contexto que a origem ainda não viu depois de uma troca de agente", async () => {
    const rt = await runtime(["codex", "claude"]);
    const t = await rt.createTask({ title: "HANDOFF_INSPECT", agent: "codex" });
    rt.updateTask(t.id, { nativeId: "original-thread" });
    rt.entry(t.id, "assistant", "Primeira decisão", { agent: "codex" });
    rt.updateTask(t.id, { agent: "claude" });
    rt.entry(t.id, "user", "Nova orientação: priorize a correção do login.");
    rt.entry(t.id, "assistant", "Correção de login preparada", {
      agent: "claude",
    });
    rt.updateTask(t.id, { agent: "codex" });
    const result = JSON.parse(await rt.handoffSummary(t.id));
    expect(result.resumed).toBe("original-thread");
    expect(result.prompt).toContain(
      "Nova orientação: priorize a correção do login.",
    );
    expect(result.prompt).toContain("Correção de login preparada");
    expect(rt.task(t.id).contextPending).toBe(false);
  });
  it("pede o prompt de transferência sem iniciar o Revisor", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({
      title: "Preparar transferência",
      agent: "codex",
    });
    rt.updateTask(t.id, { reviewer: { enabled: true, agent: "devin", model: "", effort: "" } });
    expect(await rt.handoffSummary(t.id)).toContain(
      "Prompt preparado pelo agente codex",
    );
    expect(rt.task(t.id).review).toBeUndefined();
    expect(rt.task(t.id).reviewer?.enabled).toBe(true);
  });
  it("bloqueia cliques e envios concorrentes e permite cancelar e tentar novamente", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "HOLD", agent: "codex" });
    const pending = rt.handoffSummary(t.id);
    const rejected = expect(pending).rejects.toThrow("cancelada");
    await eventually(() => !!rt.task(t.id).nativeId);
    await expect(rt.handoffSummary(t.id)).rejects.toThrow("Encerre o turno");
    await expect(rt.send(t.id, "Outro pedido")).rejects.toThrow(
      "Aguarde a geração",
    );
    await rt.cancelHandoff(t.id);
    await rejected;
    expect(rt.task(t.id).status).toBe("interrupted");
    rt.updateTask(t.id, { title: "Nova tentativa" });
    expect(await rt.handoffSummary(t.id)).toContain(
      "Prompt preparado pelo agente codex",
    );
  });
  it("ignora respostas tardias de uma geração cancelada ao tentar novamente", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "Transferência", agent: "codex" });
    const receive: ((event: AgentEvent) => void)[] = [];
    vi.spyOn(rt as any, "createSession").mockImplementation(
      (...args: any[]) => {
        receive.push(args[3]);
        return {
          send: async () => {},
          models: async () => [],
          interrupt: async () => {},
          close() {},
        };
      },
    );
    const first = rt.handoffSummary(t.id);
    const rejected = expect(first).rejects.toThrow("cancelada");
    await rt.cancelHandoff(t.id);
    await rejected;
    const second = rt.handoffSummary(t.id);
    receive[0]({ type: "text", text: "Prompt antigo" });
    receive[0]({ type: "done" });
    expect(rt.task(t.id).status).toBe("running");
    receive[1]({ type: "text", text: "Prompt da nova tentativa" });
    receive[1]({ type: "done" });
    expect(await second).toBe("Prompt da nova tentativa");
  });
  it("não substitui uma falha ou resposta vazia por um prompt automático", async () => {
    const rt = await runtime(["codex"]);
    const t = await rt.createTask({ title: "HANDOFF_EMPTY", agent: "codex" });
    await expect(rt.handoffSummary(t.id)).rejects.toThrow(
      "não retornou um prompt",
    );
    rt.updateTask(t.id, { title: "FAILTURN" });
    await expect(rt.handoffSummary(t.id)).rejects.toThrow();
    expect(rt.task(t.id).status).toBe("failed");
    expect(rt.store.all<Task>("task")).toHaveLength(1);
    await expect(rt.handoff(t.id, "claude", " ")).rejects.toThrow("está vazio");
  });
  it("respeita a confiança no projeto antes de pedir o prompt ao agente", async () => {
    const rt = await runtime(["codex"]);
    const project = await rt.project(await temp());
    const t = await rt.createTask({
      title: "Transferência",
      agent: "codex",
      projectId: project.id,
    });
    await expect(rt.handoffSummary(t.id)).rejects.toThrow(
      "Confirme a confiança",
    );
    expect(rt.task(t.id).status).toBe("idle");
    expect(rt.store.entries(t.id)).toHaveLength(0);
  });
});
describe("pensamentos", () => {
  it("cada agente mostra o que pensa antes da resposta, numa entrada à parte", async () => {
    const rt = await runtime(["codex", "claude", "devin"]);
    for (const agent of ["codex", "claude", "devin"] as AgentId[]) {
      const t = await rt.createTask({ title: agent, agent });
      await rt.send(t.id, "THINK oi");
      await idle(rt, t.id);
      const entries = rt.store.entries(t.id);
      // One entry for the thought, even with empty blocks and several parts.
      const thoughts = entries.filter((e) => e.kind === "thought");
      expect(thoughts, agent).toHaveLength(1);
      expect(thoughts[0].text.replace(/\*/g, ""), agent).toMatch(
        /^Lendo o pedido\.?\n\nVou responder\.$/,
      );
      expect(thoughts[0].agent).toBe(agent);
      // It comes before the reply, which stays apart from it.
      const kinds = entries.map((e) => e.kind);
      expect(kinds.indexOf("thought")).toBeLessThan(
        kinds.lastIndexOf("assistant"),
      );
      expect(lastReply(rt, t.id).text).not.toContain("Vou responder");
    }
  });
});
