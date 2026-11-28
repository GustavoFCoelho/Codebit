import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { discover, checkAuth, readVersion } from "../src/main/discovery";
import { probeModels } from "../src/main/agents/catalog";
import { nativeModels } from "../src/main/agents/models";
import { selectedTaskModel } from "../src/shared/models";
import type { AgentId, AgentInfo, Installation } from "../src/shared/types";

vi.mock("../src/main/discovery", () => ({
  discover: vi.fn(),
  checkAuth: vi.fn(),
  readVersion: vi.fn(),
}));
const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((f) => f()),
);
function installation(agent: AgentId): Installation {
  return {
    agent,
    command: process.execPath,
    path: process.execPath,
    args: [resolve("tests/fixtures/agent.mjs"), agent],
    version: "test",
  };
}
function agentInfo(id: AgentId): AgentInfo {
  const selected = installation(id);
  return {
    id,
    name: id,
    models: [],
    auth: "unknown",
    selected,
    installations: [selected],
  };
}
beforeEach(() => {
  vi.mocked(discover)
    .mockReset()
    .mockImplementation(async () => [agentInfo("codex"), agentInfo("claude")]);
  vi.mocked(checkAuth)
    .mockReset()
    .mockImplementation(async (a) => ({ ...a, auth: "ready" }));
  vi.mocked(readVersion).mockReset();
});
async function runtime() {
  await mkdir(resolve(".codebit-test"), { recursive: true });
  const root = await mkdtemp(resolve(".codebit-test", "catalog-"));
  const store = new Store(root);
  const rt = new Runtime(
    store,
    () => {},
    () => undefined,
  );
  cleanup.push(() => {
    rt.close();
    store.close();
  });
  return rt;
}
// Catalogs start CLI processes; on a busy machine that takes over the
// default 1 s of waitFor.
async function ready(rt: Runtime) {
  await vi.waitFor(
    () =>
      expect(rt.agents.map((a) => a.catalogStatus)).toEqual(["ready", "ready"]),
    { timeout: 10_000 },
  );
}

it("consulta os dois catálogos na descoberta, sem mensagem nem verificação manual", async () => {
  const rt = await runtime();
  await rt.detect();
  await ready(rt);
  expect(rt.agents.map((a) => a.models[0].efforts)).toEqual([
    ["low", "medium", "high"],
    ["low", "medium", "high"],
  ]);
  expect(rt.store.all("entry")).toEqual([]);
  expect(checkAuth).toHaveBeenCalledTimes(2);
  const a = rt.auth("codex"),
    b = rt.auth("codex");
  await Promise.all([a, b]);
  expect(checkAuth).toHaveBeenCalledTimes(3);
});

it("expõe falha de acesso e permite tentar novamente", async () => {
  const rt = await runtime();
  vi.mocked(checkAuth).mockImplementation(async (a) => ({
    ...a,
    auth: "missing",
    authMessage: "Faça login no CLI.",
  }));
  await rt.detect();
  await vi.waitFor(() =>
    expect(rt.agents.every((a) => a.catalogStatus === "error")).toBe(true),
  );
  expect(rt.agents[0].catalogError).toBe("Faça login no CLI.");
  vi.mocked(checkAuth).mockImplementation(async (a) => ({
    ...a,
    auth: "ready",
  }));
  const refreshed = await rt.auth("codex");
  expect(refreshed.catalogStatus).toBe("ready");
  expect(refreshed.catalogError).toBeUndefined();
});

it("ignora consultas antigas quando a instalação é redetectada", async () => {
  const rt = await runtime();
  let finishOld!: (a: AgentInfo) => void;
  vi.mocked(checkAuth).mockImplementationOnce(
    () =>
      new Promise((r) => {
        finishOld = r;
      }),
  );
  await rt.detect();
  const old = rt.agents[0];
  const oldLoad = rt.auth("codex");
  await rt.detect();
  await ready(rt);
  const current = rt.agents[0];
  finishOld({ ...old, auth: "missing", authMessage: "Resultado antigo" });
  await oldLoad;
  expect(rt.agents[0]).toBe(current);
  expect(current.auth).toBe("ready");
  expect(current.catalogError).toBeUndefined();
});

it("redetecta o CLI quando um agente o atualiza durante a tarefa", async () => {
  const rt = await runtime();
  await rt.detect();
  await ready(rt);
  vi.mocked(readVersion).mockResolvedValue("desconhecida");
  expect(await rt.checkVersions()).toBe(false);
  // At most one check per minute.
  vi.mocked(readVersion).mockImplementation(async (spec) =>
    spec.args[1] === "codex" ? "0.158.0" : "test",
  );
  expect(await rt.checkVersions()).toBe(false);
  expect(readVersion).toHaveBeenCalledTimes(2);
  const old = rt.agents[0];
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  try {
    expect(await rt.checkVersions()).toBe(true);
  } finally {
    now.mockRestore();
  }
  expect(discover).toHaveBeenCalledTimes(2);
  expect(rt.agents[0]).not.toBe(old);
  await ready(rt);
});

it("preserva os níveis nativos e não inventa esforço para modelos sem suporte", () => {
  const models = nativeModels("claude", [
    {
      value: "opus",
      displayName: "Opus",
      supportsEffort: true,
      supportedEffortLevels: ["low", "high", "max"],
    },
    { value: "haiku", displayName: "Haiku" },
  ]);
  expect(models[0].efforts).toEqual(["low", "high", "max"]);
  expect(models[1].efforts).toEqual([]);
});

it("reconhece fable pelo catálogo atual e fixa a versão ao enviar", async () => {
  vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "1");
  cleanup.push(() => vi.unstubAllEnvs());
  const rt = await runtime();
  const task = await rt.createTask({ agent: "claude", title: "Fable salvo" });
  rt.store.put("task", { ...task, model: "fable", effort: "xhigh" });
  await rt.detect();
  await ready(rt);
  const model = rt.agents[1].models.find((m) => m.id === "fable");
  expect(model).toMatchObject({
    name: "Fable 5.2 · fable",
    resolvedModel: "claude-fable-5-2",
    efforts: ["low", "medium", "high", "xhigh", "max"],
  });
  expect(rt.task(task.id)).toMatchObject({ model: "fable", effort: "xhigh" });
  await rt.send(task.id, "OPTIONS");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), {
    timeout: 10000,
  });
  const reply = rt.store
    .entries(task.id)
    .findLast((e) => e.kind === "assistant")!;
  expect(JSON.parse(reply.text)).toMatchObject({
    model: "claude-fable-5-2",
    effort: "xhigh",
  });
  expect(rt.task(task.id).model).toBe("claude-fable-5-2");
  expect(rt.updateTask(task.id, { effort: "max" }).effort).toBe("max");
});

it("usa as capacidades do Fable anunciado pelo CLI e respeita um alias fixado", () => {
  const rows = [
    {
      value: "claude-fable-5-1",
      displayName: "Fable 5.1",
      supportsEffort: true,
      supportedEffortLevels: ["high"],
    },
    {
      value: "claude-fable-5-2",
      displayName: "Fable 5.2",
      supportsEffort: true,
      supportedEffortLevels: ["high", "xhigh"],
    },
  ];
  expect(
    nativeModels("claude", rows, {}).find((m) => m.id === "fable"),
  ).toMatchObject({
    resolvedModel: "claude-fable-5-2",
    efforts: ["high", "xhigh"],
  });
  expect(
    nativeModels("claude", rows, {
      ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5-1",
    }).find((m) => m.id === "fable"),
  ).toMatchObject({ resolvedModel: "claude-fable-5-1", efforts: ["high"] });
  expect(
    nativeModels("claude", rows, {
      ANTHROPIC_DEFAULT_FABLE_MODEL: "unknown",
    }).some((m) => m.id === "fable"),
  ).toBe(false);
  expect(
    nativeModels("codex", [{ model: "claude-fable-5-2" }]).some(
      (m) => m.id === "fable",
    ),
  ).toBe(false);
  expect(
    nativeModels(
      "claude",
      [...rows, { value: "fable", displayName: "Fable nativo" }],
      {},
    ).filter((m) => m.id === "fable"),
  ).toHaveLength(1);
});

it("mantém o Fable 5.2 salvo e enviado mesmo quando o catálogo volta ao 5.1", async () => {
  vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "1");
  cleanup.push(() => vi.unstubAllEnvs());
  const rt = await runtime();
  await rt.detect();
  await ready(rt);
  const task = await rt.createTask({ agent: "claude", title: "Versão fixa" });
  const chosen = rt.updateTask(task.id, { model: "fable", effort: "xhigh" });
  expect(chosen.model).toBe("claude-fable-5-2");

  vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "old");
  await rt.auth("claude");
  expect(rt.agents[1].models.some((m) => m.id === chosen.model)).toBe(false);
  expect(selectedTaskModel(rt.task(task.id), rt.agents[1].models)).toMatchObject({
    name: "Fable 5.2", verified: false, efforts: expect.arrayContaining(["xhigh"]),
  });
  for (let turn = 0; turn < 2; turn++) {
    await rt.send(task.id, "OPTIONS");
    await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), { timeout: 10_000 });
    const reply = rt.store.entries(task.id).findLast((e) => e.kind === "assistant")!;
    expect(JSON.parse(reply.text)).toEqual({ model: "claude-fable-5-2", effort: "xhigh" });
  }
  await rt.detect();
  await ready(rt);
  const reopened = new Store(rt.store.root);
  try {
    expect(reopened.get<any>("task", task.id)).toMatchObject({
      model: "claude-fable-5-2", effort: "xhigh", modelInfo: { name: "Fable 5.2" },
    });
  } finally { reopened.close(); }
});

it("um alias sem esforço aguarda o catálogo e não roda se a versão for desconhecida", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const task = await rt.createTask({ agent: "claude", title: "Alias antigo" });
  rt.store.put("task", { ...task, model: "fable" });
  await expect(rt.send(task.id, "OPTIONS")).rejects.toThrow("não informou a versão");
  expect(rt.store.entries(task.id)).toHaveLength(0);
  expect(rt.task(task.id).model).toBe("fable");
});

it("uma seleção feita durante a consulta não executa com esforço sem validação", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const task = await rt.createTask({ agent: "claude", title: "Consulta pendente" });
  rt.store.put("task", { ...task, model: "test-model", effort: "high" });
  let resume!: () => void;
  vi.spyOn(rt, "auth").mockImplementation(async () => {
    await new Promise<void>((done) => { resume = done; });
    Object.assign(rt.agents[0], { catalogStatus: "ready", models: [{ id: "test-model", name: "Test", efforts: ["high"] }] });
    return rt.agents[0];
  });
  const pending = rt.send(task.id, "OPTIONS");
  const rejected = expect(pending).rejects.toThrow("mudou durante a verificação");
  rt.updateTask(task.id, { model: "manual-other-model" });
  resume();
  await rejected;
  expect(rt.store.entries(task.id)).toHaveLength(0);
});

it("restaura modelo e esforço ao voltar ao agente e permite uma troca explícita", async () => {
  vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "1");
  cleanup.push(() => vi.unstubAllEnvs());
  const rt = await runtime();
  await rt.detect();
  await ready(rt);
  const task = await rt.createTask({ agent: "claude", title: "Alternar" });
  rt.updateTask(task.id, { model: "fable", effort: "xhigh" });
  rt.updateTask(task.id, { agent: "codex", model: "test-model", effort: "low" });
  expect(rt.updateTask(task.id, { agent: "claude" })).toMatchObject({ model: "claude-fable-5-2", effort: "xhigh" });
  expect(rt.updateTask(task.id, { agent: "codex" })).toMatchObject({ model: "test-model", effort: "low" });
  expect(rt.updateTask(task.id, { agent: "claude", model: "test-model", effort: "medium" })).toMatchObject({ model: "test-model", effort: "medium" });
  rt.updateTask(task.id, { model: "" });
  rt.updateTask(task.id, { agent: "codex" });
  expect(rt.updateTask(task.id, { agent: "claude" }).model).toBe("");
});

it("oferece IDs resolvidos sem perder o modificador de contexto nem inventar versões", () => {
  const models = nativeModels("claude", [
    { value: "opus[1m]", resolvedModel: "claude-opus-4-6", supportedEffortLevels: ["high"] },
    { value: "haiku", resolvedModel: "claude-haiku-5-5" },
    { value: "default", resolvedModel: "claude-opus-5-5" },
  ], {});
  expect(models.find((m) => m.id === "claude-opus-4-6[1m]")?.efforts).toEqual(["high"]);
  expect(models.find((m) => m.id === "claude-haiku-5-5")).toBeDefined();
  expect(models.some((m) => m.id === "claude-opus-5-5")).toBe(false);
  expect(models.some((m) => m.id === "fable")).toBe(false);
});

for (const mismatch of ["startup", "mid-turn"] as const) {
  it(`interrompe a troca não solicitada de 5.2 para 5.1 (${mismatch})`, async () => {
    vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "1");
    if (mismatch === "startup") vi.stubEnv("CODEBIT_FIXTURE_CLAUDE_ACTUAL_MODEL", "claude-fable-5-1");
    cleanup.push(() => vi.unstubAllEnvs());
    const rt = await runtime();
    await rt.detect();
    await ready(rt);
    const task = await rt.createTask({ agent: "claude", title: "Sem downgrade" });
    rt.updateTask(task.id, { model: "claude-fable-5-2", effort: "high" });
    await rt.send(task.id, mismatch === "startup" ? "OPTIONS" : "MODEL_DRIFT");
    await vi.waitFor(() => expect(rt.task(task.id).status).toBe("failed"), { timeout: 10_000 });
    expect(rt.task(task.id).model).toBe("claude-fable-5-2");
    expect(rt.store.entries(task.id).findLast((e) => e.kind === "error")?.text).toContain("troca de modelo não solicitada");
    expect(rt.store.entries(task.id).some((e) => e.kind === "assistant")).toBe(false);
  });
}

it("permite modelos diferentes nos subagentes sem alterar a escolha principal", async () => {
  vi.stubEnv("CODEBIT_FIXTURE_FABLE_CATALOG", "1");
  cleanup.push(() => vi.unstubAllEnvs());
  const rt = await runtime();
  await rt.detect();
  await ready(rt);
  const task = await rt.createTask({ agent: "claude", title: "Subagente" });
  rt.updateTask(task.id, { model: "claude-fable-5-2" });
  await rt.send(task.id, "MODEL_SUBAGENT OPTIONS");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), { timeout: 10_000 });
  expect(rt.task(task.id).model).toBe("claude-fable-5-2");
});

it("/compact funciona sem validar esforço e preserva contexto pendente, plano e imagens", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const original = await rt.createTask({ title: "Compactar", agent: "claude" });
  const plan = {
    text: "Plano anterior",
    path: "original.md",
    agent: "claude" as const,
    at: "antes",
  };
  rt.store.put("task", {
    ...original,
    model: "fable",
    effort: "xhigh",
    mode: "plan",
    contextPending: true,
    images: { ...original.images, inputImage: "imagem-selecionada" },
    plan,
  });
  const auth = vi.spyOn(rt, "auth");
  const baseline = vi.spyOn(rt as any, "setBaseline");
  const create = (rt as any).createSession.bind(rt);
  const efforts: string[] = [];
  vi.spyOn(rt as any, "createSession").mockImplementation((...args: any[]) => {
    efforts.push(args[1].effort);
    return create(...args);
  });
  await rt.send(original.id, "/compact");
  await vi.waitFor(() => expect(rt.task(original.id).status).toBe("idle"), {
    timeout: 10000,
  });
  expect(auth).not.toHaveBeenCalled();
  expect(efforts.every((effort) => !effort)).toBe(true);
  expect(baseline).not.toHaveBeenCalled();
  expect(rt.task(original.id)).toMatchObject({
    model: "fable",
    effort: "xhigh",
    contextPending: true,
    plan,
    context: { used: 4096 },
  });
  expect(rt.task(original.id).images.inputImage).toBe("imagem-selecionada");
  expect(
    rt.store
      .entries(original.id)
      .some((e) => e.text === "Contexto compactado."),
  ).toBe(true);
  expect(
    rt.store
      .entries(original.id)
      .some((e) => e.text === "Executando /compact…"),
  ).toBe(true);
  expect(rt.store.all("review")).toHaveLength(0);
});

it("um /compact com falha termina como erro e uma compactação pode ser interrompida", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const task = await rt.createTask({ title: "Compactar", agent: "claude" });
  await rt.send(task.id, "/compact FAIL_COMPACT");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("failed"), {
    timeout: 10000,
  });
  expect(
    rt.store.entries(task.id).findLast((e) => e.kind === "error")?.text,
  ).toBe("Error: No messages to compact");
  await rt.send(task.id, "/compact HOLD");
  await vi.waitFor(
    () =>
      expect(
        rt.store
          .entries(task.id)
          .filter((e) => e.text === "Executando /compact…"),
      ).toHaveLength(2),
    { timeout: 10000 },
  );
  await rt.interrupt(task.id);
  expect(rt.task(task.id).status).toBe("interrupted");
});

it("compactar antes da primeira mensagem não perde o contexto recebido de outro agente", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const task = await rt.createTask({
    agent: "claude",
    title: "Contexto pendente",
  });
  rt.entry(task.id, "user", "Orientação importante: preserve a API existente.");
  rt.entry(task.id, "assistant", "Implementação iniciada pelo Codex.", {
    agent: "codex",
  });
  rt.updateTask(task.id, { contextPending: true });
  await rt.send(task.id, "/compact");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), {
    timeout: 10000,
  });
  expect(rt.task(task.id).contextPending).toBe(true);
  await rt.send(task.id, "ECHO prossiga");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), {
    timeout: 10000,
  });
  const reply = rt.store
    .entries(task.id)
    .findLast((e) => e.kind === "assistant")!;
  expect(reply.text).toContain(
    "Orientação importante: preserve a API existente.",
  );
  expect(reply.text).toContain("Implementação iniciada pelo Codex.");
  expect(reply.text).not.toContain("Contexto compactado.");
  expect(rt.task(task.id).contextPending).toBe(false);
});

it("compactar não invalida a aprovação de um plano já salvo", async () => {
  const rt = await runtime();
  rt.agents = [agentInfo("claude")];
  const task = await rt.createTask({
    agent: "claude",
    title: "Plano e contexto",
  });
  const request = rt.entry(
    task.id,
    "user",
    "Prepare o plano de implementação.",
  );
  const plan = {
    text: "Implementar a validação",
    path: "plano.md",
    agent: "claude" as const,
    at: "agora",
    sourceEntryId: request.id,
  };
  rt.updateTask(task.id, { mode: "plan", plan });
  await rt.send(task.id, "/compact");
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), {
    timeout: 10000,
  });
  expect(rt.task(task.id).plan).toEqual(plan);
  await rt.approvePlan(task.id, plan.at);
  await vi.waitFor(() => expect(rt.task(task.id).status).toBe("idle"), {
    timeout: 10000,
  });
  expect(rt.task(task.id).mode).toBe("bypass");
});

for (const agent of ["codex", "claude"] as const) {
  it(`${agent}: salva modelo/esforço e aplica a escolha também na retomada`, async () => {
    const rt = await runtime();
    await rt.detect();
    await ready(rt);
    const p = await rt.project(rt.store.root);
    rt.store.put("project", { ...p, trusted: true });
    const t = await rt.createTask({ projectId: p.id, agent, title: "Esforço" });
    for (const effort of ["high", "low", ""]) {
      rt.updateTask(t.id, { model: "test-model", effort });
      await rt.send(t.id, "OPTIONS");
      await vi.waitFor(() => expect(rt.task(t.id).status).toBe("idle"));
      const reply = rt.store
        .entries(t.id)
        .filter((e) => e.kind === "assistant")
        .at(-1)!;
      expect(JSON.parse(reply.text)).toEqual({
        model: "test-model",
        effort: effort || (agent === "codex" ? "medium" : null),
      });
      expect(rt.task(t.id).nativeId).toBe(`native-${agent}`);
    }
    rt.updateTask(t.id, { effort: "high" });
    expect(() => rt.updateTask(t.id, { effort: "ultra" })).toThrow(
      "não está disponível",
    );
    const db = new Store(rt.store.root);
    expect(db.get<any>("task", t.id).effort).toBe("high");
    db.close();
    expect(rt.updateTask(t.id, { model: "manual-other-model" }).effort).toBe(
      "",
    );
    expect(() => rt.updateTask(t.id, { effort: "high" })).toThrow(
      "não está disponível",
    );
  });
}

it("encerra a consulta do catálogo quando cancelada", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    probeModels(installation("codex"), process.cwd(), controller.signal),
  ).rejects.toThrow();
});
