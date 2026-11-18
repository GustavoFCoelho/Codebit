import { test, expect, _electron as electron } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Task } from "../../src/shared/types";

// Native integration: only catalogs and /compact on an empty conversation.
// No model generation and no changes to the user's real Codebit database.
test("Claude nativo: reconhece fable ao abrir e /compact não prende a interface", async ({}, testInfo) => {
  const cli = join(
    process.env.USERPROFILE || "",
    ".local",
    "bin",
    "claude.exe",
  );
  test.skip(
    process.env.CODEBIT_TEST_NATIVE_CLAUDE !== "1" ||
      process.platform !== "win32" ||
      !existsSync(cli),
    "Ative CODEBIT_TEST_NATIVE_CLAUDE=1 com Claude Code nativo instalado.",
  );
  const root = resolve(".codebit-test", "fable-native-" + randomUUID());
  const data = join(root, "data");
  await mkdir(root, { recursive: true });
  const store = new Store(data);
  store.saveSettings({ ...store.settings(), cliPaths: { claude: cli } });
  const at = new Date().toISOString();
  const task: Task = {
    id: randomUUID(),
    projectId: "",
    title: "Fable ao abrir",
    cwd: root,
    agent: "claude",
    model: "fable",
    effort: "xhigh",
    mode: "bypass",
    status: "idle",
    worktree: false,
    archived: false,
    createdAt: at,
    updatedAt: at,
    images: defaultImages,
  };
  store.put("task", task);
  store.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: ["."],
    env: {
      ...env,
      CODEBIT_DATA_DIR: data,
      CODEBIT_TEST_MODE: "1",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: task.title, exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() => window.codebit.call<any>("snapshot"))
          ).agents.find((a: any) => a.id === "claude")?.catalogStatus,
        { timeout: 30000 },
      )
      .toBe("ready");
    await page
      .getByRole("button", { name: "Agente e modelo", exact: true })
      .click();
    const models = page.getByRole("combobox", { name: "Modelo do agente" });
    await expect(models).toHaveValue("fable");
    await expect(models.locator("option:checked")).toContainText("Fable");
    await expect(models.locator("option:checked")).not.toContainText("manual");
    const effort = page.getByRole("combobox", { name: "Esforço do agente" });
    await expect(effort).toBeEnabled();
    await expect(effort).toHaveValue("xhigh");
    await expect(effort.locator("option:checked")).not.toContainText(
      "indisponível",
    );
    // Pin the actual catalog ID, refresh, then switch away and back. None of
    // these operations may replace Fable 5.2 with the older Fable row.
    await models.selectOption("claude-fable-5-2");
    await expect(models).toHaveValue("claude-fable-5-2");
    await page.getByRole("button", { name: "Atualizar modelos do agente", exact: true }).click();
    await expect(models).toHaveValue("claude-fable-5-2");
    await expect(page.getByRole("button", { name: "Atualizar modelos do agente", exact: true })).toBeEnabled({ timeout: 30000 });
    await page.evaluate(async (id) => {
      await window.codebit.call("task.update", { id, patch: { agent: "codex" } });
      await window.codebit.call("task.update", { id, patch: { agent: "claude" } });
    }, task.id);
    await expect(models).toHaveValue("claude-fable-5-2");
    await expect(effort).toHaveValue("xhigh");
    await page
      .getByRole("button", { name: "Agente e modelo", exact: true })
      .click();
    const message = page.getByLabel("Mensagem", { exact: true });
    await message.fill("/compact");
    await message.press("Enter");
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.codebit.call<any>("task.read", { id }),
              task.id,
            )
          ).task.status,
        { timeout: 20000 },
      )
      .toBe("failed");
    await expect(page.locator(".error-card").last()).toContainText(
      /No messages to compact/,
    );
    await message.fill("A interface continua respondendo.");
    await expect(message).toHaveValue("A interface continua respondendo.");
    expect((await page.evaluate((id) => window.codebit.call<any>("task.read", { id }), task.id)).task.model).toBe("claude-fable-5-2");
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.webContents.setBackgroundThrottling(false);
      const capture = () =>
        win.webContents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true,
        });
      win.webContents.invalidate();
      await capture();
      await new Promise((done) => setTimeout(done, 250));
      return (await capture()).toPNG().toString("base64");
    });
    await testInfo.attach("compact-interface.png", {
      body: Buffer.from(png, "base64"),
      contentType: "image/png",
    });
  } finally {
    await app.close();
  }
});
