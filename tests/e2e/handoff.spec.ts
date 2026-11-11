import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Task } from "../../src/shared/types";

test("transferência: gera na origem, permite cancelar e revisar antes de criar a tarefa", async ({}, testInfo) => {
  const root = resolve(".codebit-test", "handoff-" + randomUUID());
  const bin = join(root, "bin");
  const scripts = join(bin, "node_modules", "@openai", "codex", "bin");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(bin, "codex.cmd"), "@rem isolated fixture\r\n");
  await writeFile(
    join(scripts, "codex.js"),
    `process.argv.splice(2, 0, "codex"); import(${JSON.stringify(pathToFileURL(resolve("tests/fixtures/agent.mjs")).href)});`,
  );
  const data = join(root, "data");
  const store = new Store(data);
  store.saveSettings({
    ...store.settings(),
    cliPaths: { codex: join(bin, "codex.cmd") },
  });
  const at = new Date().toISOString();
  const task: Task = {
    id: randomUUID(),
    projectId: "",
    title: "HOLD transferência",
    cwd: root,
    agent: "codex",
    nativeId: "handoff-source-thread",
    model: "",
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
      CODEBIT_NODE_PATH: process.execPath,
      CODEBIT_FIXTURE_VERSION: "0.0.1",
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
          ).agents.find((agent: any) => agent.id === "codex")?.selected?.path,
        { timeout: 20000 },
      )
      .toBe(join(bin, "codex.cmd"));
    const start = page.getByRole("button", {
      name: "Continuar com outro agente",
      exact: true,
    });
    const modal = page.locator(".modal");
    const prompt = modal.getByLabel("Prompt de transferência");
    const create = modal.getByRole("button", {
      name: "Criar tarefa vinculada",
    });
    await start.click();
    await expect(modal.getByRole("status")).toContainText(
      "Revisando a conversa",
    );
    await expect(prompt).toBeDisabled();
    await expect(create).toBeDisabled();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.codebit.call<any>("task.read", { id }),
              task.id,
            )
          ).task.status,
      )
      .toBe("running");
    await modal.getByRole("button", { name: "Cancelar", exact: true }).click();
    await expect(modal).toBeHidden();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.codebit.call<any>("task.read", { id }),
              task.id,
            )
          ).task.status,
      )
      .toBe("interrupted");
    await page.evaluate(
      (id) =>
        window.codebit.call("task.update", {
          id,
          patch: { title: "SLOW transferência" },
        }),
      task.id,
    );
    await start.click();
    await expect(prompt).toHaveValue(/Prompt preparado pelo agente codex/);
    await expect(create).toBeEnabled();
    const before = await page.evaluate(() =>
      window.codebit.call<any>("snapshot"),
    );
    expect(before.tasks).toHaveLength(1);
    const original = await page.evaluate(
      (id) => window.codebit.call<any>("task.read", { id }),
      task.id,
    );
    expect(original.task.nativeId).toBe("handoff-source-thread");
    expect(
      original.entries.some(
        (entry: any) =>
          entry.kind === "activity" &&
          entry.text.includes("Preparando o prompt de transferência"),
      ),
    ).toBe(true);
    const edited =
      "Continue pelas decisões revisadas. Primeiro, execute os testes pendentes.";
    await prompt.fill(edited);
    await modal.getByLabel("Novo agente").selectOption("claude");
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
    await writeFile(
      testInfo.outputPath("handoff-review.png"),
      Buffer.from(png, "base64"),
    );
    await create.click();
    await expect(modal).toBeHidden();
    await expect(page.locator(".composer textarea")).toHaveValue(edited);
    const after = await page.evaluate(() =>
      window.codebit.call<any>("snapshot"),
    );
    const linked = after.tasks.find(
      (entry: Task) => entry.parentId === task.id,
    );
    expect(linked).toMatchObject({
      agent: "claude",
      cwd: task.cwd,
      status: "idle",
    });
    expect(after.tasks).toHaveLength(2);
    const destination = await page.evaluate(
      (id) => window.codebit.call<any>("task.read", { id }),
      linked.id,
    );
    expect(
      destination.entries.some((entry: any) => entry.kind === "user"),
    ).toBe(false);
  } finally {
    await app.close();
  }
});
