import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { ImageBridge } from "../src/main/bridge";
import { postBridge } from "../src/main/bridge-client";
import { codebitInstructions, mcpFor } from "../src/main/extensions";
import {
  executeOrchestratorTool,
  MAX_ORCHESTRATOR_CONCURRENT,
  orchestratorPromptNotes,
  readChildSession,
  validateOrchestratorCall,
  type OrchestratorHost,
} from "../src/main/orchestrator";
import type { AgentId, Installation, Task } from "../src/shared/types";

const fixture = resolve("tests/fixtures/agent.mjs");
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempDir() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "codebit-orch-"));
  cleanups.push(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }),
  );
  return dir;
}

function fakeInstallation(agent: AgentId): Installation {
  return {
    agent,
    path: fixture,
    command: process.execPath,
    args: [fixture, agent],
    version: "1.0.0",
  };
}

async function setupRuntime() {
  const root = await tempDir();
  const projectDir = await tempDir();
  const store = new Store(root);
  cleanups.push(() => store.close());
  const rt = new Runtime(
    store,
    () => {},
    () => undefined,
  );
  cleanups.push(() => rt.close());
  const bridge = new ImageBridge(rt, process.execPath, "noop");
  await bridge.start();
  cleanups.push(() => bridge.close());
  rt.bridgeConfig = (id, kind, env) => bridge.config(id, kind, env);
  rt.revokeBridge = (id) => bridge.revoke(id);
  rt.agents = (["claude", "codex", "antigravity"] as AgentId[]).map((id) => ({
    id,
    name: id,
    auth: "ready",
    models: [],
    installations: [fakeInstallation(id)],
    selected: fakeInstallation(id),
  }));
  const project = await rt.project(projectDir);
  store.put("project", { ...project, trusted: true });
  return { root, projectDir, store, rt, bridge, project };
}

describe("Modo Orquestrador (Fase 1)", () => {
  it("valida argumentos do MCP codebit_orchestrator e reserva o nome do servidor", () => {
    expect(() =>
      validateOrchestratorCall({
        tool: "session_spawn",
        args: { title: "Construtor", prompt: "Crie o modelo", agent: "codex" },
      }),
    ).not.toThrow();
    expect(() =>
      validateOrchestratorCall({
        tool: "session_wait",
        args: { mode: "all", timeoutSec: 60 },
      }),
    ).not.toThrow();
    expect(() =>
      validateOrchestratorCall({ tool: "session_status", args: {} }),
    ).not.toThrow();

    expect(() =>
      validateOrchestratorCall({ tool: "desconhecida", args: {} }),
    ).toThrow("inválida");
    expect(() =>
      validateOrchestratorCall({
        tool: "session_spawn",
        args: { title: "", prompt: "oi" },
      }),
    ).toThrow("session_spawn");
    expect(() =>
      validateOrchestratorCall({
        tool: "session_wait",
        args: { timeoutSec: 999 },
      }),
    ).toThrow("session_wait");
    expect(() =>
      validateOrchestratorCall({
        tool: "session_read",
        args: { taskId: "x", maxChars: 100 },
      }),
    ).toThrow("session_read");

    expect(() =>
      mcpFor(
        "claude",
        [
          {
            id: "1",
            name: "orchestrator",
            agent: "both",
            enabled: true,
            transport: "stdio",
            command: "node",
          },
        ],
        {},
      ),
    ).toThrow("reservados");

    const text = codebitInstructions({ codebit_orchestrator: {} }, "", false);
    expect(text).toContain("codebit_orchestrator");
    expect(text).not.toContain("Não use subagentes");
  });

  it("abre sub-sessão cross-provider via ponte HTTP, aguarda, lê, retoma e desanexa ao excluir o pai", async () => {
    const { rt, bridge, project } = await setupRuntime();
    const parent = await rt.createTask({
      projectId: project.id,
      title: "Shadow Lord",
      agent: "claude",
      orchestrator: true,
    });

    const cfg = bridge.config(parent.id, "orchestrator");
    const call = async (tool: string, args: any = {}) => {
      const res = await postBridge(
        cfg.env.CODEBIT_TOOL_URL,
        cfg.env.CODEBIT_TOOL_TOKEN,
        JSON.stringify({ tool, args }),
        15_000,
      );
      expect(res.ok, res.data?.error).toBe(true);
      return JSON.parse(res.data.content[0].text);
    };

    // Spawn a real Codex child session from a Claude orchestrator.
    const spawned = await call("session_spawn", {
      title: "Modelagem Espada",
      role: "Construtor",
      agent: "codex",
      prompt: "Construa a espada do chefe",
    });
    expect(spawned.spawned).toBe(true);
    expect(spawned.agent).toBe("codex");
    expect(spawned.role).toBe("Construtor");

    const child = rt.task(spawned.taskId);
    expect(child.orchestratorParentId).toBe(parent.id);
    expect(child.projectId).toBe(project.id);
    expect(child.orchestrator).toBeUndefined();

    // Wait for completion without manual polling.
    const waited = await call("session_wait", {
      taskIds: [child.id],
      mode: "all",
      timeoutSec: 15,
    });
    expect(waited.done).toBe(true);
    expect(waited.timedOut).toBe(false);
    expect(waited.sessions[0].status).toBe("idle");

    // Read child's reply and status.
    const read = await call("session_read", { taskId: child.id });
    expect(read.turns).toBe(1);
    expect(read.reply).toContain("Olá, ação concluída.");

    const status = await call("session_status");
    expect(status.counts.total).toBe(1);
    expect(status.counts.idle).toBe(1);
    expect(status.availableAgents.map((a: any) => a.id)).toContain("codex");

    // Send a follow-up turn to the same child session.
    const sent = await call("session_send", {
      taskId: child.id,
      message: "Ajuste a lâmina",
    });
    expect(sent.sent).toBe(true);
    const waited2 = await call("session_wait", {
      taskIds: [child.id],
      mode: "all",
      timeoutSec: 15,
    });
    expect(waited2.done).toBe(true);
    const read2 = await call("session_read", { taskId: child.id, turns: 2 });
    expect(read2.turns).toBe(2);
    expect(read2.reply.split("\n\n---\n\n")).toHaveLength(2);

    // Child sessions cannot turn on orchestrator mode (depth = 1).
    expect(() => rt.updateTask(child.id, { orchestrator: true })).toThrow(
      "Sub-sessões não podem ativar o modo Orquestrador",
    );

    // Deleting the parent detaches the child so it stays visible in the sidebar.
    await rt.deleteTask(parent.id);
    expect(rt.task(child.id).orchestratorParentId).toBeUndefined();
  });

  it("impõe isolamento de posse, teto de concorrência, truncagem e interrupção em aprovação pendente", async () => {
    const parent: Task = {
      id: "parent-1",
      projectId: "p1",
      title: "Orquestrador",
      agent: "claude",
      model: "",
      effort: "",
      cwd: ".",
      worktree: false,
      mode: "bypass",
      status: "running",
      orchestrator: true,
      archived: false,
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
      images: {
        provider: "codex",
        model: "gpt-image",
        quality: "auto",
        size: "1024x1024",
        workflow: "sdxl-text",
        seed: 0,
      },
    };
    const otherTask: Task = {
      ...parent,
      id: "stranger-1",
      orchestrator: false,
      orchestratorParentId: undefined,
    };
    const busyChildren: Task[] = Array.from(
      { length: MAX_ORCHESTRATOR_CONCURRENT },
      (_, i) => ({
        ...parent,
        id: `child-${i}`,
        title: `Filha ${i}`,
        orchestrator: undefined,
        orchestratorParentId: parent.id,
        status: i === 0 ? "waiting" : "running",
      }),
    );
    const byId = new Map<string, Task>([
      [parent.id, parent],
      [otherTask.id, otherTask],
      ...busyChildren.map((c) => [c.id, c] as const),
    ]);

    const host: OrchestratorHost = {
      task: (id) => {
        const t = byId.get(id);
        if (!t) throw new Error("missing");
        return t;
      },
      childrenOf: (pid) =>
        [...byId.values()].filter((t) => t.orchestratorParentId === pid),
      entries: (id) =>
        id === "child-0"
          ? [
              {
                id: "e1",
                taskId: id,
                kind: "assistant",
                text: "A".repeat(2000),
                createdAt: "2026-11-26T00:00:01Z",
              },
            ]
          : [],
      openRequests: (id) =>
        id === "child-0"
          ? [
              {
                id: "req1",
                taskId: id,
                kind: "request",
                text: "",
                createdAt: "2026-11-26T00:00:02Z",
                request: {
                  id: "r1",
                  kind: "approval",
                  title: "Aprovar comando",
                  detail: "rm -rf",
                  tool: "Bash",
                },
              },
            ]
          : [],
      agents: () => [],
      spawnChild: async () => {
        throw new Error("should not spawn over cap");
      },
      send: async () => {},
      interrupt: async (id) => {
        const cur = byId.get(id)!;
        byId.set(id, { ...cur, status: "interrupted" });
      },
      isParentBusy: () => true,
      pollMs: 10,
    };

    // Cannot spawn beyond MAX_ORCHESTRATOR_CONCURRENT active children.
    await expect(
      executeOrchestratorTool(host, parent.id, {
        tool: "session_spawn",
        args: { title: "Extra", prompt: "mais uma" },
      }),
    ).rejects.toThrow(`Limite de ${MAX_ORCHESTRATOR_CONCURRENT}`);

    // Cannot access a task that belongs to another conversation.
    await expect(
      executeOrchestratorTool(host, parent.id, {
        tool: "session_read",
        args: { taskId: otherTask.id },
      }),
    ).rejects.toThrow("não pertence");

    // Non-orchestrator task is blocked.
    await expect(
      executeOrchestratorTool(host, otherTask.id, {
        tool: "session_status",
        args: {},
      }),
    ).rejects.toThrow("não está habilitado");

    // session_wait wakes immediately when a child needs user approval.
    const waitRes = await executeOrchestratorTool(host, parent.id, {
      tool: "session_wait",
      args: { taskIds: ["child-0", "child-1"], mode: "all", timeoutSec: 5 },
    });
    const waitData = JSON.parse(waitRes.content[0].text);
    expect(waitData.done).toBe(true);
    expect(waitData.reason).toBe("waiting-approval");
    expect(waitData.sessions[0].waitingApproval?.tool).toBe("Bash");

    // readChildSession truncates cleanly at maxChars.
    const read = readChildSession(
      busyChildren[0],
      host.entries("child-0"),
      host.openRequests("child-0"),
      { maxChars: 600 },
    );
    expect(read.truncated).toBe(true);
    expect(read.reply).toContain("truncado em 600 caracteres");

    // session_stop interrupts the owned child.
    const stopRes = await executeOrchestratorTool(host, parent.id, {
      tool: "session_stop",
      args: { taskId: "child-1" },
    });
    expect(JSON.parse(stopRes.content[0].text).status).toBe("interrupted");
  });

  it("sub-sessão crítica em modo plan não trava em ExitPlanMode e bloqueia EnterPlanMode no Claude", async () => {
    const { rt, bridge, store, project } = await setupRuntime();
    const parent = await rt.createTask({
      projectId: project.id,
      title: "Orquestrador",
      agent: "claude",
      mode: "bypass",
      orchestrator: true,
    });

    const cfg = bridge.config(parent.id, "orchestrator");
    const call = async (tool: string, args: any = {}) => {
      const res = await postBridge(
        cfg.env.CODEBIT_TOOL_URL,
        cfg.env.CODEBIT_TOOL_TOKEN,
        JSON.stringify({ tool, args }),
        15_000,
      );
      expect(res.ok, res.data?.error).toBe(true);
      return JSON.parse(res.data.content[0].text);
    };

    // 1. Sub-sessão crítica em modo "plan" que dispara ExitPlanMode deve receber
    // recusa automática, responder em texto e concluir sem aprovação humana.
    const critic = await call("session_spawn", {
      title: "Crítico",
      role: "Crítico",
      agent: "claude",
      mode: "plan",
      prompt: "Revise o trabalho EXITPLAN",
    });

    const waited = await call("session_wait", {
      taskIds: [critic.taskId],
      mode: "all",
      timeoutSec: 15,
    });
    expect(waited.done).toBe(true);
    expect(waited.reason).toBe("all-finished");
    expect(waited.sessions[0].status).toBe("idle");
    expect(waited.sessions[0].waitingApproval).toBeUndefined();
    expect(store.openRequests(critic.taskId)).toHaveLength(0);
    expect(rt.task(critic.taskId).plan).toBeUndefined();

    const read = await call("session_read", { taskId: critic.taskId });
    expect(read.reply).toContain("sub-sessão autônoma");

    // 2. Sub-sessão do Claude recebe EnterPlanMode e ExitPlanMode em --disallowedTools.
    const worker = await call("session_spawn", {
      title: "Worker Claude",
      agent: "claude",
      prompt: "DISALLOWED",
    });
    const waitedWorker = await call("session_wait", {
      taskIds: [worker.taskId],
      mode: "all",
      timeoutSec: 15,
    });
    expect(waitedWorker.done).toBe(true);
    const readWorker = await call("session_read", { taskId: worker.taskId });
    const disallowed = JSON.parse(readWorker.reply);
    expect(disallowed).toEqual(["Agent", "Task", "EnterPlanMode", "ExitPlanMode"]);

    // 3. Notas do orquestrador orientam a manter sub-sessões autônomas.
    expect(orchestratorPromptNotes(rt.agents)).toContain("sem intervenção humana");
  });
});
