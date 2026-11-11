import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import {
  defaultImages,
  type Task,
  type Artifact,
} from "../../src/shared/types";
import { animatedGif } from "../fixtures/animated-gif";

test("GIF: controles, exibição e exportação preservam animação", async () => {
  const root = resolve(".codebit-test", "gif-" + randomUUID());
  const data = join(root, "data");
  await mkdir(root, { recursive: true });
  const path = join(root, "luz.gif");
  await writeFile(path, animatedGif);
  const store = new Store(data);
  const now = new Date().toISOString();
  const task: Task = {
    id: randomUUID(),
    title: "Teste GIF",
    projectId: "",
    cwd: root,
    agent: "codex",
    model: "",
    mode: "execute",
    status: "idle",
    archived: false,
    worktree: false,
    createdAt: now,
    updatedAt: now,
    images: {
      ...defaultImages,
      provider: "openai",
      model: "gpt-image-2.6-flare",
    },
  };
  store.put("task", task);
  store.put<Artifact>("artifact", {
    id: randomUUID(),
    taskId: task.id,
    path,
    prompt: "Luz em loop",
    provider: "openai",
    model: task.images.model,
    options: { ...task.images, outputFormat: "gif" },
    createdAt: now,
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
    await page.getByRole("button", { name: "Teste GIF", exact: true }).click();
    await page
      .locator(".inspector")
      .getByRole("button", { name: "Imagens", exact: true })
      .click();
    await page.getByLabel("Formato de saída").selectOption("gif");
    await expect(page.getByLabel("Quadros do GIF")).toHaveValue("9");
    await page.getByLabel("Quadros do GIF").selectOption("2");
    await page.getByLabel("Duração por quadro (ms)").selectOption("100");
    const img = page.locator(".inspector-image");
    await expect
      .poll(() =>
        img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth),
      )
      .toBe(1);
    const exported = join(root, "exportado.gif");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = (async (_window: unknown, options: any) => {
        if (
          !options.defaultPath.endsWith(".gif") ||
          options.filters[0].extensions[0] !== "gif"
        )
          throw new Error("Formato de exportação incorreto");
        return { canceled: false, filePath };
      }) as any;
    }, exported);
    await page.getByRole("button", { name: "Exportar arquivo" }).click();
    await expect
      .poll(async () =>
        (await readFile(exported).catch(() => Buffer.alloc(0))).equals(
          animatedGif,
        ),
      )
      .toBe(true);
    await page.getByLabel("Formato de saída").selectOption("png");
    await expect(page.getByLabel("Quadros do GIF")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
