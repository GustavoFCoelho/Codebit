import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Task } from "../../src/shared/types";

test("Revisor opcional substitui os controles antigos e publica um parecer sem ciclos", async ({}, info) => {
  const root = resolve(".codebit-test", "reviewer-" + randomUUID());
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
  const now = new Date().toISOString();
  const task: Task = {
    id: randomUUID(),
    projectId: "",
    title: "Testar Revisor",
    cwd: root,
    agent: "codex",
    model: "",
    worktree: false,
    mode: "bypass",
    status: "idle",
    archived: false,
    createdAt: now,
    updatedAt: now,
    images: defaultImages,
  };
  store.put("task", task);
  store.close();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => typeof e[1] === "string",
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: ["."],
    env: {
      ...env,
      CODEBIT_TEST_MODE: "1",
      CODEBIT_DATA_DIR: data,
      CODEBIT_NODE_PATH: process.execPath,
      CODEBIT_FIXTURE_VERSION: "0.0.1",
    },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: task.title, exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Configurar sub-agentes" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Configurar execução coordenada" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Configurar Revisor" }).click();
    await page
      .getByRole("switch", { name: "Revisar ao concluir a execução" })
      .click();
    await expect(
      page.getByRole("switch", { name: "Revisar ao concluir a execução" }),
    ).toBeChecked();
    await page.getByRole("button", { name: "Ver pareceres" }).click();
    await page
      .getByLabel("Mensagem", { exact: true })
      .fill("REVIEW_FIXTURE grave 42 e confira o resultado");
    await page
      .getByRole("button", { name: "Enviar mensagem", exact: true })
      .click();
    await expect(
      page.locator(".reviewer-panel").getByRole("status"),
    ).toHaveText("Parecer concluído", { timeout: 20000 });
    await expect(page.locator(".reviewer-report")).toContainText(
      "Resultado: aprovado",
    );
    const history = await page.evaluate(
      (id) => window.codebit.call<any[]>("review.list", { id }),
      task.id,
    );
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("completed");
    expect(await readFile(join(root, "review-result.txt"), "utf8")).toBe("42");
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.webContents.setBackgroundThrottling(false);
      await win.webContents.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
      );
      return (
        await win.webContents.capturePage(undefined, {
          stayHidden: true,
          stayAwake: true,
        })
      )
        .toPNG()
        .toString("base64");
    });
    await writeFile(
      info.outputPath("reviewer.png"),
      Buffer.from(png, "base64"),
    );
    await page.screenshot({
      path: info.outputPath("reviewer-page.png"),
      animations: "disabled",
    });
    await page
      .getByRole("button", { name: "Revisar entrega", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.codebit.call<any[]>("review.list", { id }),
              task.id,
            )
          ).length,
      )
      .toBe(2);
    await expect(
      page.locator(".reviewer-panel").getByRole("status"),
    ).toHaveText("Parecer concluído");
  } finally {
    await app.close();
  }
});
