import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
} from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/main/store";
import { defaultImages, type Task } from "../../src/shared/types";
async function screenshot(app: ElectronApplication, name: string) {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    // A hidden window paints on demand: the first capture returns the frame
    // before the last change.
    const capture = () =>
      win.webContents.capturePage(undefined, {
        stayHidden: true,
        stayAwake: true,
      });
    win.webContents.invalidate();
    await capture();
    await new Promise((done) => setTimeout(done, 300));
    return (await capture()).toPNG().toString("base64");
  });
  await writeFile(resolve("test-results", name), Buffer.from(png, "base64"));
}
test("idioma: troca os menus para inglês e mantém ao reabrir", async () => {
  const root = resolve(".codebit-test", "language-" + randomUUID());
  await mkdir(root, { recursive: true });
  const store = new Store(join(root, "data"));
  const now = new Date().toISOString();
  const id = randomUUID();
  const cwd = join(root, "data", "scratch", id);
  await mkdir(cwd, { recursive: true });
  store.put<Task>("task", {
    id,
    projectId: "",
    title: "Conversa de teste",
    agent: "codex",
    model: "",
    cwd,
    worktree: false,
    mode: "bypass",
    status: "idle",
    archived: false,
    createdAt: now,
    updatedAt: now,
    images: defaultImages,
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
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () =>
    electron.launch({
      args: process.env.CODEBIT_EXECUTABLE ? [] : ["."],
      executablePath: process.env.CODEBIT_EXECUTABLE,
      env,
    });
  const row = (page: any) =>
    page.locator(".sidebar .task-row", { hasText: "Conversa de teste" });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole("button", { name: "Nova tarefa", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Configurações", exact: true })
      .click();
    await page.getByRole("button", { name: "Aplicativo", exact: true }).click();
    await page.getByLabel("Idioma").selectOption("en");
    // Everything on screen switches at once, without reloading.
    await expect(
      page.getByRole("button", { name: "New task", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".sidebar")).toContainText("CHATS");
    await expect(page.locator(".voice-toolbar")).toContainText("Voice · Off");
    await expect(page.locator(".settings-nav")).toContainText("Agents");
    await expect(
      page.getByRole("heading", { name: "App", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await screenshot(app, "language-en-settings.png");
    expect(
      await page.evaluate(
        async () =>
          (await window.codebit.call<any>("snapshot")).settings.language,
      ),
    ).toBe("en");
    // The native right-click menu follows the language too.
    await app.evaluate(({ Menu }) => {
      Menu.buildFromTemplate = ((items: any[]) => {
        (globalThis as any).menuLabels = items
          .map((i) => i.label)
          .filter(Boolean);
        return { popup: (options: any) => options?.callback?.() };
      }) as any;
    });
    await row(page).click({ button: "right" });
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).menuLabels))
      .toEqual(["Open", "Rename", "Archive", "Delete…"]);
    // The open chat: title bar, composer, status bar and side panel.
    await row(page).click();
    await expect(page.locator(".mode-toggle")).toContainText(
      "PlanExecuteBypass",
    );
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".panel-tabs")).toContainText("Changes");
    await expect(page.locator(".statusbar")).toContainText("Ready");
    await expect(
      page.getByRole("button", { name: "Hide context" }),
    ).toBeVisible();
    await screenshot(app, "language-en-chat.png");
  } finally {
    await app.close();
  }
  // Reopened, the first screen already comes in English.
  app = await launch();
  try {
    const page = await app.firstWindow();
    await expect(
      page.getByRole("button", { name: "New task", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "App", exact: true }).click();
    await page.getByLabel("Language").selectOption("pt-BR");
    await expect(
      page.getByRole("button", { name: "Nova tarefa", exact: true }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  } finally {
    await app.close();
  }
});
