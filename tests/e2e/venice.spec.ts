import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
test("Venice: a chave libera o agente e as imagens, sem voltar para a tela", async () => {
  const root = resolve(".codebit-test", "venice-" + randomUUID());
  await mkdir(root, { recursive: true });
  // A fake Venice with one text model and one image model of each kind.
  const models: Record<string, unknown[]> = {
    text: [
      {
        id: "deepseek-v4-pro-0813",
        model_spec: {
          name: "DeepSeek V4 Pro",
          traits: ["default_code"],
          capabilities: { supportsFunctionCalling: true },
        },
      },
      {
        id: "openai-gpt-6-luna",
        model_spec: {
          name: "GPT-6 Luna",
          capabilities: {
            supportsFunctionCalling: true,
            supportsReasoningEffort: true,
          },
        },
      },
    ],
    image: [
      {
        id: "qwen-image-2-1-turbo",
        type: "image",
        model_spec: {
          name: "Qwen Image 2.1 Turbo",
          uncensored: true,
          constraints: { aspectRatios: ["1:1"] },
        },
      },
    ],
    inpaint: [
      {
        id: "qwen-image-2-1-turbo-edit",
        type: "inpaint",
        model_spec: {
          name: "Qwen Image 2.1 Turbo",
          constraints: { aspectRatios: ["auto"] },
        },
      },
    ],
  };
  const venice = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/v1/models")
      return reply(200, {
        data: models[url.searchParams.get("type") ?? "text"],
      });
    if (req.headers.authorization !== "Bearer venice-e2e")
      return reply(401, { error: "Authentication failed" });
    if (url.pathname === "/api/v1/api_keys/rate_limits")
      return reply(200, { data: { balances: { USD: 9.5 } } });
    reply(404, { error: "not found" });
  });
  await new Promise<void>((r) => venice.listen(0, "127.0.0.1", () => r()));
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    ),
    CODEBIT_DATA_DIR: join(root, "data"),
    CODEBIT_TEST_MODE: "1",
    CODEBIT_VENICE_API: `http://127.0.0.1:${(venice.address() as any).port}/api/v1`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: process.env.CODEBIT_EXECUTABLE ? [] : ["."],
    executablePath: process.env.CODEBIT_EXECUTABLE,
    env,
  });
  try {
    const page = await app.firstWindow();
    await page
      .getByRole("button", { name: "Configurações", exact: true })
      .click();
    await page.getByRole("button", { name: "Agentes", exact: true }).click();
    const card = page.locator(".provider-card", {
      hasText: "Venice · Codex CLI",
    });
    await expect(card).toBeVisible();
    await card.getByLabel("Chave de API da Venice").fill("venice-e2e");
    await card
      .getByRole("button", { name: "Salvar chave e consultar modelos" })
      .click();
    await expect(card).toContainText("Chave validada pela API da Venice");
    await expect(card).toContainText("2 disponíveis");
    await card.screenshot({ path: join(root, "venice-agente.png") });
    // The key is a secret: only its name comes back to the interface.
    const state = await page.evaluate(() =>
      window.codebit.call<any>("snapshot"),
    );
    expect(JSON.stringify(state)).not.toContain("venice-e2e");
    expect(state.secrets.map((s: any) => s.name)).toContain("VENICE_API_KEY");
    const agent = state.agents.find((a: any) => a.id === "venice");
    expect(agent.models.map((m: any) => m.id)).toEqual([
      "deepseek-v4-pro-0813",
      "openai-gpt-6-luna",
    ]);
    // The same key serves the Venice images.
    await page.getByRole("button", { name: "Imagens", exact: true }).click();
    const images = page.locator(".settings-card", {
      has: page.getByRole("heading", { name: "Venice", exact: true }),
    });
    await expect(images).toContainText("Chave configurada");
    await images
      .getByRole("button", { name: "Consultar modelos", exact: true })
      .click();
    await expect(page.locator(".settings-inspector")).toContainText(
      "Qwen Image 2.1 Turbo · sem censura",
    );
    await expect(page.locator(".settings-inspector")).toContainText(
      "Qwen Image 2.1 Turbo · edição",
    );
    await images.screenshot({ path: join(root, "venice-imagens.png") });
  } finally {
    await app.close();
    venice.closeAllConnections();
    venice.close();
  }
});
