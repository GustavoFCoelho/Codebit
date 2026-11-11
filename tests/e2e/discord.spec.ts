import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Entry, type Task } from "../../src/shared/types";
test("Discord: conectar o bot do projeto e confirmar uma ação destrutiva", async () => {
  const root = resolve(".codebit-test", "discord-" + randomUUID());
  const project = join(root, "forja");
  await mkdir(project, { recursive: true });
  // A fake Discord that knows one bot token.
  const discord = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== "Bot token-e2e")
      return reply(401, { message: "401: Unauthorized", code: 0 });
    const path = req.url!.split("?")[0];
    if (path === "/api/v10/users/@me")
      return reply(200, { id: "900", username: "forja-bot", bot: true });
    if (path === "/api/v10/applications/@me")
      return reply(200, { id: "901", flags: 1 << 14 });
    if (path === "/api/v10/users/@me/guilds")
      return reply(200, [
        {
          id: "100000000000000001",
          name: "Forja Comunidade",
          approximate_member_count: 42,
          permissions: "8",
        },
      ]);
    reply(404, { message: "Unknown", code: 10004 });
  });
  await new Promise<void>((r) => discord.listen(0, "127.0.0.1", () => r()));
  const store = new Store(join(root, "data"));
  const now = new Date().toISOString();
  store.put("project", {
    id: "project-e2e",
    name: "Forja",
    path: project,
    git: false,
    trusted: true,
  });
  const task: Task = {
    id: randomUUID(),
    projectId: "project-e2e",
    title: "Moderar o servidor",
    agent: "claude",
    model: "",
    cwd: project,
    worktree: false,
    mode: "bypass",
    status: "idle",
    archived: false,
    createdAt: now,
    updatedAt: now,
    images: defaultImages,
  };
  store.put("task", task);
  store.put<Entry>("entry", {
    id: randomUUID(),
    taskId: task.id,
    kind: "request",
    text: "Discord · Banir membro",
    createdAt: now,
    request: {
      id: "approval-1",
      kind: "approval",
      title: "Discord · Banir membro",
      detail:
        "Servidor: Forja Comunidade (100000000000000001)\nMembro: spammer (@spammer, 400000000000000001)\nMotivo: spam",
      choices: ["decline", "accept"],
      discord: true,
    },
  });
  store.close();
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    ),
    CODEBIT_DATA_DIR: join(root, "data"),
    CODEBIT_TEST_MODE: "1",
    CODEBIT_DISCORD_API: `http://127.0.0.1:${(discord.address() as any).port}/api/v10`,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: process.env.CODEBIT_EXECUTABLE ? [] : ["."],
    executablePath: process.env.CODEBIT_EXECUTABLE,
    env,
  });
  try {
    const page = await app.firstWindow();
    // The approval names what will happen and warns before it does.
    await page.getByRole("button", { name: "Moderar o servidor" }).click();
    const card = page.locator(".request-card");
    await expect(card).toContainText("Discord · Banir membro");
    await expect(card.locator("pre")).toContainText("spammer");
    await expect(card).toContainText("pode não ter volta");
    await expect(
      card.getByRole("button", { name: "Confirmar no Discord" }),
    ).toBeVisible();
    await expect(card.getByRole("button", { name: "Cancelar" })).toBeVisible();
    // Connect the project's bot in Settings.
    await page
      .getByRole("button", { name: "Configurações", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Redes sociais", exact: true })
      .click();
    await page.getByLabel("Token do bot do Discord").fill("token-errado");
    await page.getByRole("button", { name: "Conectar Discord" }).click();
    await expect(page.locator(".toast")).toContainText("recusou o token");
    await page.getByRole("button", { name: "Fechar aviso" }).click();
    await page.getByLabel("Token do bot do Discord").fill("token-e2e");
    await page.getByRole("button", { name: "Conectar Discord" }).click();
    const social = page.locator(".social-settings");
    await expect(social).toContainText("forja-bot");
    await expect(social).toContainText("Forja Comunidade");
    await expect(social).toContainText("42 membros · Administrador");
    await expect(
      page.getByRole("button", { name: "Adicionar a um servidor" }),
    ).toBeVisible();
    await social
      .locator(".settings-card", { hasText: "forja-bot" })
      .screenshot({ path: join(root, "discord-card.png") });
    // Only the encrypted token is kept, and it never reaches the interface.
    const saved = await page.evaluate(() =>
      window.codebit.call<any>("discord.state", { projectId: "project-e2e" }),
    );
    expect(saved.bot).toMatchObject({
      botName: "forja-bot",
      membersIntent: true,
      contentIntent: false,
    });
    expect(JSON.stringify(saved)).not.toContain("token-e2e");
    await page.getByRole("button", { name: "MCP", exact: true }).click();
    await expect(
      page.getByText("codebit_discord", { exact: true }),
    ).toBeVisible();
    // Disconnecting asks once more.
    await page
      .getByRole("button", { name: "Redes sociais", exact: true })
      .click();
    await page.getByRole("button", { name: "Desconectar" }).click();
    await page.getByRole("button", { name: "Confirmar: desconectar" }).click();
    await expect(page.getByLabel("Token do bot do Discord")).toBeVisible();
  } finally {
    await app.close();
    discord.closeAllConnections();
    discord.close();
  }
});
