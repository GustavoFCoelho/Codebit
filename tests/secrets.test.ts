import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { SecretVault } from "../src/main/secrets";
import { mcpFor } from "../src/main/extensions";
import { apiAuthArgs } from "../src/main/agents/api-auth";
import type { AgentId, Entry } from "../src/shared/types";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  try {
    for (const c of cleanups.splice(0).reverse()) await c();
  } finally {
    vi.unstubAllEnvs();
  }
});
// Stands in for Windows' encryption: reversible, but not the plain value.
const crypto = {
  encrypt: (v: string) => "enc:" + Buffer.from(v).toString("base64"),
  decrypt: (v: string) =>
    Buffer.from(v.replace(/^enc:/, ""), "base64").toString(),
};
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "codebit-secrets-"));
  vi.stubEnv("ANTIGRAVITY_GEMINI_DIR", join(root, "agy"));
  const store = new Store(join(root, "data"));
  const vault = new SecretVault(store, crypto);
  cleanups.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  cleanups.push(() => store.close());
  return { store, vault };
}
const installation = (agent: AgentId) => ({
  agent,
  path: process.execPath,
  command: process.execPath,
  args: [resolve("tests/fixtures/agent.mjs"), agent],
  version: "test",
});
async function eventually(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Condição não atendida");
    await new Promise((r) => setTimeout(r, 20));
  }
}
describe("secrets", () => {
  it.each(["codex", "claude", "antigravity"] as const)("%s troca para API ao esgotar assinatura sem duplicar mensagem", async (agent) => {
    const { store, vault } = await setup();
    const key = vault.save({
      name:
        agent === "codex"
          ? "CODEX_API_KEY"
          : agent === "claude"
            ? "CLAUDE_API_KEY"
            : "ANTIGRAVITY_API_KEY",
      value: "test-fallback-key",
    });
    const rt = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => rt.close());
    rt.secrets = vault;
    rt.agents = [{ id: agent, name: agent, auth: "ready", models: [], installations: [installation(agent)], selected: installation(agent) }];
    const t = await rt.createTask({ title: "Fallback", agent });
    await rt.send(t.id, "ACCESS_CHECK");
    await eventually(() => rt.task(t.id).status === "idle");
    expect(store.entries(t.id).filter((e) => e.kind === "assistant").at(-1)?.text).toBe("access:subscription");
    await rt.send(t.id, "SUBSCRIPTION_QUOTA ACCESS_CHECK");
    // Paid use waits for the user: refused, the turn ends with the error
    // and the next message tries the subscription again.
    const asked = () => store.entries(t.id).findLast((e) => e.kind === "request" && !e.resolved);
    await eventually(() => rt.task(t.id).status === "waiting" && !!asked());
    expect(asked()!.request).toMatchObject({ title: "Continuar pela API?" });
    rt.respond(t.id, asked()!.id, { decision: "decline" });
    await eventually(() => rt.task(t.id).status === "failed");
    expect(store.entries(t.id).filter((e) => e.kind === "error").at(-1)?.text).toContain("continuação pela API foi recusada");
    expect(rt.task(t.id).agentAccess).toMatchObject({ mode: "subscription" });
    await rt.send(t.id, "SUBSCRIPTION_QUOTA ACCESS_CHECK");
    await eventually(() => rt.task(t.id).status === "waiting" && !!asked());
    rt.respond(t.id, asked()!.id, { decision: "accept" });
    await eventually(() => rt.task(t.id).status === "idle");
    expect(store.entries(t.id).filter((e) => e.kind === "assistant").at(-1)?.text).toBe("access:api");
    expect(store.entries(t.id).filter((e) => e.kind === "user")).toHaveLength(3);
    // Only the refused attempt left an error: the accepted one went on.
    expect(store.entries(t.id).filter((e) => e.kind === "error")).toHaveLength(1);
    expect(rt.task(t.id).agentAccess).toMatchObject({ agent, mode: "api", reason: "quota" });
    // Further messages use API while the subscription reset is pending.
    await rt.send(t.id, "ACCESS_CHECK");
    await eventually(() => rt.task(t.id).status === "idle");
    expect(store.entries(t.id).filter((e) => e.kind === "assistant").at(-1)?.text).toBe("access:api");
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    try { await rt.send(t.id, "ACCESS_CHECK"); } finally { clock.mockRestore(); }
    await eventually(() => rt.task(t.id).status === "idle");
    expect(store.entries(t.id).filter((e) => e.kind === "assistant").at(-1)?.text).toBe("access:subscription");
    vault.delete(key.id);
    await rt.send(t.id, "SUBSCRIPTION_QUOTA ACCESS_CHECK");
    await eventually(() => rt.task(t.id).status === "failed");
    expect(store.entries(t.id).filter((e) => e.kind === "error").at(-1)?.text).toContain("Cadastre a chave");
  });
  it("ativa chaves dos agentes explicitamente sem trocar o login por uma chave de imagens", async () => {
    const { vault } = await setup();
    vault.save({ name: "OPENAI_API_KEY", value: "image-key-test" });
    expect(
      apiAuthArgs({ ...installation("codex"), env: vault.env("codex") }),
    ).toEqual([]);
    const codex = vault.save({
      name: "CODEX_API_KEY",
      value: "codex-key-test",
    });
    const claude = vault.save({
      name: "CLAUDE_API_KEY",
      value: "claude-key-test",
    });
    expect(vault.env("claude").ANTHROPIC_API_KEY).toBe("claude-key-test");
    expect(vault.env("claude").CODEX_API_KEY).toBeUndefined();
    expect(vault.env("codex").CLAUDE_API_KEY).toBeUndefined();
    const args = apiAuthArgs({
      ...installation("codex"),
      env: vault.env("codex"),
    });
    expect(args).toContain(
      'model_providers.codebit_api.env_key="CODEX_API_KEY"',
    );
    expect(args.join(" ")).not.toContain("codex-key-test");
    expect(vault.redact("codex-key-test claude-key-test")).toBe(
      "[secret CODEX_API_KEY] [secret CLAUDE_API_KEY]",
    );
    vault.delete(codex.id);
    vault.delete(claude.id);
    expect(
      apiAuthArgs({ ...installation("codex"), env: vault.env("codex") }),
    ).toEqual([]);
    expect(vault.env("claude").ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("guardam o valor cifrado e validam o nome", async () => {
    const { store, vault } = await setup();
    const saved = vault.save({
      name: "openai_api_key",
      value: "sk-proj-123456",
      description: "Chave do projeto de imagens",
    });
    expect(saved.name).toBe("OPENAI_API_KEY");
    // Only the name and description are kept in the clear.
    expect(JSON.stringify(store.all("user-secret"))).not.toContain("sk-proj");
    expect(store.secret(`user:${saved.id}`)).not.toContain("sk-proj");
    expect(vault.env()).toEqual({ OPENAI_API_KEY: "sk-proj-123456" });
    // An empty value on edit keeps the saved one.
    vault.save({ id: saved.id, name: "OPENAI_API_KEY", description: "Nova" });
    expect(vault.value("OPENAI_API_KEY")).toBe("sk-proj-123456");
    expect(vault.list()[0].description).toBe("Nova");
    for (const [input, error] of [
      [{ name: "1CHAVE", value: "x" }, "começando por letra"],
      [{ name: "MINHA-CHAVE", value: "x" }, "só letras"],
      [{ name: "PATH", value: "x" }, "variável do sistema"],
      [{ name: "CODEBIT_TOOLS", value: "x" }, "do Codebit"],
      [{ name: "OPENAI_API_KEY", value: "x" }, "Já existe"],
      [{ name: "OUTRA" }, "Informe o valor"],
    ] as const)
      expect(() => vault.save(input)).toThrow(error);
    vault.delete(saved.id);
    expect(vault.list()).toEqual([]);
    expect(store.secret(`user:${saved.id}`)).toBeUndefined();
    expect(vault.env()).toEqual({});
  });
  it("o agente recebe a variável, conhece só o nome e o valor fica mascarado", async () => {
    const { store, vault } = await setup();
    vault.save({
      name: "PROJETO_TOKEN",
      value: "tok-secreto-987",
      description: "API do projeto",
    });
    // Claude Code and Antigravity would bill these keys instead of the subscription.
    vault.save({ name: "ANTHROPIC_API_KEY", value: "sk-ant-000000" });
    vault.save({ name: "GEMINI_API_KEY", value: "AIza-image-only" });
    const rt = new Runtime(
      store,
      () => {},
      () => undefined,
    );
    cleanups.push(() => rt.close());
    rt.secrets = vault;
    rt.agents = (["codex", "claude", "antigravity"] as AgentId[]).map((id) => ({
      id,
      name: id,
      auth: "ready",
      models: [],
      installations: [installation(id)],
      selected: installation(id),
    }));
    const reply = async (agent: AgentId, text: string, priority = false) => {
      const t = await rt.createTask({ title: text, agent });
      if (priority) rt.updateTask(t.id, { apiPriority: { [agent]: true } });
      await rt.send(t.id, text);
      await eventually(() => rt.task(t.id).status === "idle");
      return store
        .entries(t.id)
        .filter((e: Entry) => e.kind === "assistant")
        .at(-1)!.text;
    };
    // The value reaches the process, and an echo of it is masked.
    expect(await reply("codex", "ENVVAR:PROJETO_TOKEN")).toBe(
      "valor: [secret PROJETO_TOKEN]",
    );
    expect(await reply("claude", "ENVVAR:PROJETO_TOKEN")).toBe(
      "valor: [secret PROJETO_TOKEN]",
    );
    expect(await reply("antigravity", "ENVVAR:PROJETO_TOKEN")).toBe(
      "valor: [secret PROJETO_TOKEN]",
    );
    expect(await reply("codex", "ENVVAR:ANTHROPIC_API_KEY")).toBe(
      "valor: [secret ANTHROPIC_API_KEY]",
    );
    expect(await reply("claude", "ENVVAR:ANTHROPIC_API_KEY")).toBe(
      "valor: ",
    );
    expect(await reply("antigravity", "ENVVAR:GEMINI_API_KEY")).toBe(
      "valor: ",
    );
    // The instructions name the secret, never its value.
    const guide = await reply("claude", "GUIDE");
    expect(guide).toContain("PROJETO_TOKEN (API do projeto)");
    expect(guide).not.toContain("tok-secreto-987");
    expect(guide).not.toContain("ANTHROPIC_API_KEY");
    const agyGuide = await reply("antigravity", "GUIDE");
    expect(agyGuide).toContain("PROJETO_TOKEN (API do projeto)");
    expect(agyGuide).not.toContain("GEMINI_API_KEY");
    vault.save({ name: "CLAUDE_API_KEY", value: "claude-explicit-test" });
    vault.save({ name: "CODEX_API_KEY", value: "codex-explicit-test" });
    vault.save({ name: "ANTIGRAVITY_API_KEY", value: "agy-explicit-test" });
    expect(await reply("claude", "ENVVAR:ANTHROPIC_API_KEY")).toBe(
      "valor: ",
    );
    expect(await reply("codex", "ENVVAR:CODEX_API_KEY")).toBe(
      "valor: ",
    );
    expect(await reply("antigravity", "ENVVAR:GEMINI_API_KEY")).toBe(
      "valor: ",
    );
    expect(await reply("claude", "ENVVAR:ANTHROPIC_API_KEY", true)).toBe(
      "valor: [secret CLAUDE_API_KEY]",
    );
    expect(await reply("codex", "ENVVAR:CODEX_API_KEY", true)).toBe(
      "valor: [secret CODEX_API_KEY]",
    );
    expect(await reply("antigravity", "ENVVAR:GEMINI_API_KEY", true)).toBe(
      "valor: [secret ANTIGRAVITY_API_KEY]",
    );
  });
  it("conexões MCP leem secrets com ${NOME}", () => {
    const servers = mcpFor(
      "codex",
      [
        {
          id: "s",
          name: "busca",
          agent: "both",
          enabled: true,
          transport: "stdio",
          command: "busca.exe",
          args: [],
          env: { TOKEN: "${BUSCA_TOKEN}" },
        } as any,
      ],
      {},
      { BUSCA_TOKEN: "abc123" },
    );
    expect(servers.codebit_busca.env).toEqual({ TOKEN: "abc123" });
  });
});
