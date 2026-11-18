import { describe, expect, it, vi } from "vitest";
import {
  SubscriptionFallback,
  quotaFailure,
  type AccessMode,
} from "../src/main/agents/subscription-fallback";
import { agentSessionEnv } from "../src/main/agents/api-auth";
import {
  defaultImages,
  type AgentEvent,
  type AgentSession,
  type Task,
} from "../src/shared/types";

const task: Task = {
  id: "test",
  projectId: "",
  title: "Test",
  agent: "codex",
  model: "test",
  cwd: ".",
  mode: "execute",
  status: "running",
  worktree: false,
  archived: false,
  createdAt: "",
  updatedAt: "",
  images: defaultImages,
};
function setup(mode: AccessMode = "subscription", hasKey = true) {
  const events: AgentEvent[] = [];
  const opened: {
    mode: AccessMode;
    task: Task;
    emit: (e: AgentEvent) => void;
    session: AgentSession & {
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    };
  }[] = [];
  const changed = vi.fn(),
    exhausted = vi.fn();
  const wrapper = new SubscriptionFallback({
    task,
    mode,
    hasKey: () => hasKey,
    changed,
    exhausted,
    emit: (e) => events.push(e),
    create: (mode, task, emit) => {
      const session = {
        send: vi.fn(async () => {}),
        close: vi.fn(),
        interrupt: async () => {},
        respond: () => {},
        models: async () => [],
      };
      opened.push({ mode, task, emit, session });
      return session;
    },
  });
  return { wrapper, opened, events, changed, exhausted };
}
describe("subscription/API routing", () => {
  it("missing priority key rejects without starting a CLI", async () => {
    const { wrapper, opened } = setup("api", false);
    await expect(wrapper.send("Test", [])).rejects.toThrow("Priorizar API");
    expect(opened).toHaveLength(0);
    wrapper.close();
  });
  // The question the wrapper puts on screen before any paid use.
  const question = (events: AgentEvent[]) => {
    const asked = events.findLast((e) => e.type === "request");
    if (asked?.type !== "request") throw new Error("No question asked");
    return asked.request;
  };
  it("asks before paid use, then switches once, resumes the native thread and ignores stale done/error events", async () => {
    const { wrapper, opened, events, changed, exhausted } = setup();
    await wrapper.send("Build it", ["ref.png"]);
    opened[0].emit({ type: "native", id: "native-1" });
    opened[0].emit({ type: "error", text: "exhausted", quotaExceeded: true });
    opened[0].emit({ type: "done" });
    await Promise.resolve();
    // Nothing is spent, and the turn has not ended, until the user answers.
    expect(opened).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
    expect(exhausted).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "done" || e.type === "error")).toBe(
      false,
    );
    expect(question(events)).toMatchObject({
      kind: "approval",
      title: "Continuar pela API?",
    });
    wrapper.respond(question(events).id, { decision: "accept" });
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(exhausted).toHaveBeenCalledOnce();
    expect(opened[0].session.close).toHaveBeenCalledOnce();
    expect(opened[1].mode).toBe("api");
    expect(opened[1].task.nativeId).toBe("native-1");
    expect(opened[1].session.send).toHaveBeenCalledExactlyOnceWith("Build it", [
      "ref.png",
    ]);
    expect(changed).toHaveBeenCalledOnce();
    expect(events.some((e) => e.type === "done")).toBe(false);
    opened[1].emit({
      type: "error",
      text: "API quota exceeded",
      quotaExceeded: true,
    });
    expect(events.at(-1)).toMatchObject({
      type: "error",
      text: "API quota exceeded",
    });
    expect(opened).toHaveLength(2);
    wrapper.close();
  });
  it("a refused switch ends the turn with the quota error and spends nothing", async () => {
    const { wrapper, opened, events, changed, exhausted } = setup();
    await wrapper.send("Build it", []);
    opened[0].emit({ type: "error", text: "exhausted", quotaExceeded: true });
    wrapper.respond(question(events).id, { decision: "decline" });
    // The error comes after the caller has recorded the answer.
    expect(events.at(-1)?.type).toBe("request");
    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({
        type: "error",
        text: expect.stringContaining("continuação pela API foi recusada"),
      }),
    );
    expect(opened).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
    // The next sessions try the subscription again, and ask again.
    expect(exhausted).not.toHaveBeenCalled();
    wrapper.close();
  });
  it("continues after partial work and carries changed permission mode", async () => {
    const { wrapper, opened, events } = setup();
    await wrapper.send("Deploy", []);
    await wrapper.setMode("bypass");
    opened[0].emit({ type: "activity", text: "Built" });
    opened[0].emit({ type: "error", text: "You've hit your usage limit" });
    wrapper.respond(question(events).id, { decision: "accept" });
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[1].session.send.mock.calls[0][0]).toContain(
      "não repita ações concluídas",
    );
    expect(opened[1].task.mode).toBe("bypass");
    wrapper.close();
  });
  it("priority starts with API and never falls back after API errors", async () => {
    const { wrapper, opened, events } = setup("api");
    await wrapper.send("Test", []);
    expect(opened[0].mode).toBe("api");
    opened[0].emit({ type: "error", text: "invalid API key" });
    expect(events.at(-1)).toMatchObject({ type: "error" });
    expect(opened).toHaveLength(1);
    wrapper.close();
  });
  it("without a key explains how to continue; network errors do not trigger paid use", async () => {
    const missing = setup("subscription", false);
    await missing.wrapper.send("Test", []);
    missing.opened[0].emit({
      type: "error",
      text: "exhausted",
      quotaExceeded: true,
    });
    expect(missing.events.at(-1)).toMatchObject({
      type: "error",
      text: expect.stringContaining("Cadastre a chave"),
    });
    expect(missing.opened).toHaveLength(1);
    missing.wrapper.close();
    const network = setup();
    await network.wrapper.send("Test", []);
    network.opened[0].emit({
      type: "quota",
      windows: [{ label: "week", usedPercent: 100 }],
    });
    network.opened[0].emit({
      type: "error",
      text: "HTTP 429 Too Many Requests",
    });
    expect(network.opened).toHaveLength(1);
    expect(network.changed).not.toHaveBeenCalled();
    network.wrapper.close();
  });
  it("cancellation prevents a scheduled API attempt", async () => {
    const { wrapper, opened, events } = setup();
    await wrapper.send("Test", []);
    opened[0].emit({ type: "error", text: "exhausted", quotaExceeded: true });
    wrapper.respond(question(events).id, { decision: "accept" });
    await wrapper.interrupt();
    await Promise.resolve();
    expect(opened).toHaveLength(1);
  });
  it("interrupting stops the turn in the CLI and drops what it still sends", async () => {
    const { wrapper, opened, events } = setup();
    await wrapper.send("Test", []);
    const stop = vi.spyOn(opened[0].session, "interrupt");
    await wrapper.interrupt();
    expect(stop).toHaveBeenCalledOnce();
    // The session is closed by its owner afterwards, not by the interrupt.
    expect(opened[0].session.close).not.toHaveBeenCalled();
    opened[0].emit({ type: "error", text: "exhausted", quotaExceeded: true });
    opened[0].emit({ type: "done" });
    expect(events).toEqual([]);
    wrapper.close();
    expect(opened[0].session.close).toHaveBeenCalledOnce();
  });
  it("recognizes only explicit quota exhaustion and isolates auth environment", () => {
    expect(quotaFailure("other", "usageLimitExceeded")).toBe(true);
    expect(
      quotaFailure(
        "TerminalQuotaError: You have exhausted your capacity on this model.",
      ),
    ).toBe(true);
    for (const text of [
      "HTTP 429",
      "model at capacity",
      "unauthorized",
      "context window exceeded",
      "rate limit reached",
    ])
      expect(quotaFailure(text)).toBe(false);
    const values = {
      CODEX_API_KEY: "test-codex",
      CLAUDE_API_KEY: "test-claude",
      ANTIGRAVITY_API_KEY: "test-agy",
      ANTHROPIC_API_KEY: "other",
      GEMINI_API_KEY: "image-key",
      PROJETO: "project",
    };
    expect(agentSessionEnv("codex", values, "subscription").CODEX_API_KEY).toBe(
      "",
    );
    expect(
      agentSessionEnv("claude", values, "subscription").ANTHROPIC_API_KEY,
    ).toBe("");
    expect(
      agentSessionEnv("antigravity", values, "subscription"),
    ).toMatchObject({
      GEMINI_API_KEY: "",
      ANTIGRAVITY_API_KEY: "",
      PROJETO: "project",
    });
    expect(agentSessionEnv("claude", values, "api")).toMatchObject({
      ANTHROPIC_API_KEY: "test-claude",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      PROJETO: "project",
    });
    expect(agentSessionEnv("antigravity", values, "api")).toMatchObject({
      GEMINI_API_KEY: "test-agy",
      ANTIGRAVITY_API_KEY: "test-agy",
      PROJETO: "project",
    });
    expect(values.ANTHROPIC_API_KEY).toBe("other");
    expect(values.GEMINI_API_KEY).toBe("image-key");
  });
});
