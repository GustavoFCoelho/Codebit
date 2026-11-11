import { test, expect, _electron as electron } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Entry, type Task } from "../../src/shared/types";

// Opening a conversation, or switching to another one, starts at its end,
// even when the history is long and mixes short and tall messages.
test("conversa: abrir ou trocar de sessão começa no fim do chat", async () => {
  test.setTimeout(120_000);
  const root = resolve(".codebit-test", "scroll-switch-" + randomUUID());
  const data = join(root, "data");
  await mkdir(data, { recursive: true });
  const store = new Store(data);
  const now = new Date().toISOString();
  const reply = Array.from(
    { length: 12 },
    (_, i) => `Parágrafo ${i} da resposta, longo o bastante para quebrar linha.`,
  ).join("\n\n");
  const titles = ["Sessão A", "Sessão B", "Sessão C"];
  const counts = [450, 1230, 60];
  store.db.exec("BEGIN");
  titles.forEach((title, t) => {
    const task: Task = {
      id: randomUUID(),
      projectId: "",
      title,
      agent: "codex",
      model: "",
      cwd: root,
      worktree: false,
      mode: "execute",
      status: "idle",
      archived: false,
      createdAt: now,
      updatedAt: now,
      images: defaultImages,
    };
    store.put("task", task);
    for (let i = 0; i < counts[t]; i++) {
      const kind: Entry["kind"] =
        i % 6 < 3 ? "activity" : i % 6 < 5 ? "assistant" : "user";
      store.put<Entry>("entry", {
        id: randomUUID(),
        taskId: task.id,
        kind,
        text:
          kind === "activity"
            ? `Terminal · npm test -- ${i}`
            : kind === "assistant"
              ? reply
              : `${title} · mensagem ${i}`,
        createdAt: now,
      });
    }
    store.put<Entry>("entry", {
      id: randomUUID(),
      taskId: task.id,
      kind: "user",
      text: `Última mensagem de ${title}`,
      createdAt: now,
    });
  });
  store.db.exec("COMMIT");
  store.close();
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    ),
    CODEBIT_DATA_DIR: data,
    CODEBIT_TEST_MODE: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: process.env.CODEBIT_EXECUTABLE ? [] : ["."],
    executablePath: process.env.CODEBIT_EXECUTABLE,
    env,
  });
  try {
    const page = await app.firstWindow();
    // Painted like a window on screen, not a hidden test one.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.webContents.setBackgroundThrottling(false);
      win.showInactive();
    });
    const gap = () =>
      page.evaluate(() => {
        const el = document.querySelector(".messages")!;
        return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight);
      });
    for (const title of [...titles, "Sessão A", "Sessão B", "Sessão C"]) {
      await page.locator(".sidebar").getByRole("button", { name: title }).click();
      await expect(page.locator("h1")).toHaveText(title);
      const last = page.getByText(`Última mensagem de ${title}`);
      await expect(last).toBeInViewport();
      // And it stays there once the batches around it are drawn.
      await page.waitForTimeout(400);
      await expect(last).toBeInViewport();
      expect(await gap()).toBeLessThan(40);
    }
  } finally {
    await app.close();
  }
});
