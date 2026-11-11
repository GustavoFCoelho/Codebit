import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Task } from "../../src/shared/types";

test("Priorizar API persiste por agente e conversa", async () => {
  const root = resolve(".codebit-test", "api-priority-" + randomUUID());
  const data = join(root, "data");
  await mkdir(root, { recursive: true });
  const store = new Store(data);
  store.saveSettings({
    ...store.settings(),
    cliPaths: { codex: process.execPath, claude: process.execPath },
  });
  const now = new Date().toISOString();
  for (const id of ["api-a", "api-b"])
    store.put<Task>("task", {
      id,
      title: id,
      projectId: "",
      cwd: root,
      agent: "codex",
      model: "",
      mode: "execute",
      status: "idle",
      worktree: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
      images: defaultImages,
    });
  store.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => typeof e[1] === "string",
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: ["."],
    env: { ...env, CODEBIT_DATA_DIR: data, CODEBIT_TEST_MODE: "1" },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "api-a", exact: true }).click();
    await page
      .getByRole("button", { name: "Agente e modelo", exact: true })
      .click();
    const checkbox = page.getByRole("checkbox", { name: "Priorizar API" });
    await expect(checkbox).not.toBeChecked();
    await checkbox.click();
    await expect(checkbox).toBeChecked();
    await expect(
      page.getByText(
        "Cadastre a chave deste agente em Configurações → Agentes para usar a API.",
      ),
    ).toBeVisible();
    await page.getByLabel("Agente", { exact: true }).selectOption("claude");
    await expect(checkbox).not.toBeChecked();
    await checkbox.click();
    await expect(checkbox).toBeChecked();
    await page.getByLabel("Agente", { exact: true }).selectOption("codex");
    await expect(checkbox).toBeChecked();
    await checkbox.click();
    await expect(checkbox).not.toBeChecked();
    await page.getByLabel("Agente", { exact: true }).selectOption("claude");
    await expect(checkbox).toBeChecked();
    await page.getByRole("button", { name: "api-b", exact: true }).click();
    // Switching tasks closes the popover.
    if (!(await checkbox.isVisible()))
      await page
        .getByRole("button", { name: "Agente e modelo", exact: true })
        .click();
    await expect(checkbox).not.toBeChecked();
  } finally {
    await app.close();
  }
  const saved = new Store(data);
  try {
    expect(saved.get<Task>("task", "api-a").apiPriority).toEqual({
      codex: false,
      claude: true,
    });
    expect(saved.get<Task>("task", "api-b").apiPriority).toBeUndefined();
  } finally {
    saved.close();
  }
});
