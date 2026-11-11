import { it, expect } from "vitest";
import { ImageBridge } from "../src/main/bridge";
import type { Runtime } from "../src/main/runtime";

const send = (url: string, token: string, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
it("ponte MCP limita chamadas à tarefa autorizada e revoga a credencial", async () => {
  const calls: any[] = [];
  const runtime = {
    imageTool: async (id: string, args: unknown) => {
      calls.push({ id, args });
      return { content: [{ type: "text", text: "ok" }] };
    },
  } as unknown as Runtime;
  const bridge = new ImageBridge(runtime, process.execPath, "image-mcp.cjs");
  await bridge.start();
  try {
    const { env } = bridge.config("task-a");
    expect(
      (await send(env.CODEBIT_TOOL_URL, "invalid", { prompt: "teste" })).status,
    ).toBe(403);
    expect(
      (
        await send(env.CODEBIT_TOOL_URL, env.CODEBIT_TOOL_TOKEN, {
          prompt: "teste",
        })
      ).status,
    ).toBe(200);
    expect(calls).toEqual([{ id: "task-a", args: { prompt: "teste" } }]);
    // Format, background, references and copy are checked before the call.
    const full = {
      prompt: "teste",
      images: ["a.png", "b.png"],
      aspect: "portrait",
      background: "transparent",
      saveAs: "arte/a.png",
    };
    expect(
      (await send(env.CODEBIT_TOOL_URL, env.CODEBIT_TOOL_TOKEN, full)).status,
    ).toBe(200);
    for (const wrong of [
      { aspect: "panorama" },
      { outputFormat: "mp4" },
      { frameCount: 17 },
      { frameCount: "9" },
      { frameDurationMs: 25 },
      { background: "verde" },
      { images: "a.png" },
      { images: Array(11).fill("a.png") },
    ])
      expect(
        (
          await send(env.CODEBIT_TOOL_URL, env.CODEBIT_TOOL_TOKEN, {
            ...full,
            ...wrong,
          })
        ).status,
      ).toBe(400);
    expect(calls).toHaveLength(2);
    calls.pop();
    bridge.revoke("task-a");
    expect(
      (
        await send(env.CODEBIT_TOOL_URL, env.CODEBIT_TOOL_TOKEN, {
          prompt: "teste",
        })
      ).status,
    ).toBe(403);
    expect(calls).toHaveLength(1);
  } finally {
    bridge.close();
  }
});
it("não concede credenciais à ferramenta de delegação removida", () => {
  const bridge = new ImageBridge({} as Runtime, process.execPath, "image-mcp.cjs");
  expect(() => bridge.config("task", "agents" as any)).toThrow("Ferramenta removida");
});
