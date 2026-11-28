import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  validateBrowserCall,
  validateBrowserUrl,
} from "../src/main/browser-tools";
import {
  BrowserService,
  type BrowserDriver,
  type BrowserFrame,
  type BrowserInputPayload,
} from "../src/main/browser";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { ImageBridge } from "../src/main/bridge";
import type { AppEvent, BrowserTabInfo } from "../src/shared/types";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempDir(prefix = "codebit-browser-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

class FakeBrowserDriver implements BrowserDriver {
  private running = false;
  private tabList: BrowserTabInfo[] = [];
  private activeId = "";
  private onStateChange: () => void = () => {};
  private onFrame: (frame: BrowserFrame) => void = () => {};
  public inputs: BrowserInputPayload[] = [];
  public streaming = false;
  public pageText = "Bem-vindo ao Higgsfield Studio";
  public tabsCalls = 0;
  public startedMode?: "local" | "remote";

  isRunning() {
    return this.running;
  }

  async start(opts: {
    profileDir: string;
    viewport: { width: number; height: number };
    mode?: "local" | "remote";
    onStateChange: () => void;
    onFrame: (frame: BrowserFrame) => void;
  }) {
    this.running = true;
    this.startedMode = opts.mode;
    this.onStateChange = opts.onStateChange;
    this.onFrame = opts.onFrame;
    this.tabList = [
      { id: "tab-1", title: "Nova aba", url: "about:blank", loading: false },
    ];
    this.activeId = "tab-1";
    this.onStateChange();
  }

  async stop() {
    this.running = false;
    this.streaming = false;
    this.tabList = [];
    this.activeId = "";
  }

  async tabs() {
    this.tabsCalls++;
    return this.tabList.map((t) => ({ ...t }));
  }

  activeTabId() {
    return this.activeId;
  }

  async newTab(url?: string) {
    const id = `tab-${this.tabList.length + 1}`;
    this.tabList.push({
      id,
      title: url ? `Página ${url}` : "Nova aba",
      url: url || "about:blank",
      loading: false,
    });
    this.activeId = id;
    this.onStateChange();
    return id;
  }

  async selectTab(tabId: string) {
    if (!this.tabList.some((t) => t.id === tabId))
      throw new Error("Aba não encontrada.");
    this.activeId = tabId;
    this.onStateChange();
  }

  async closeTab(tabId: string) {
    this.tabList = this.tabList.filter((t) => t.id !== tabId);
    if (!this.tabList.length) {
      this.tabList.push({
        id: "tab-replacement",
        title: "Nova aba",
        url: "about:blank",
        loading: false,
      });
    }
    this.activeId = this.tabList[0].id;
    this.onStateChange();
  }

  async goto(url: string) {
    const tab = this.tabList.find((t) => t.id === this.activeId);
    if (tab) {
      tab.url = url;
      tab.title = `Título · ${new URL(url).hostname}`;
    }
    this.onStateChange();
    if (this.streaming) {
      this.onFrame({ data: "RkFLRV9KUEVH", width: 1280, height: 720 });
    }
  }

  async back() {}
  async forward() {}
  async reload() {}

  async click(opts: {
    selector?: string;
    text?: string;
    x?: number;
    y?: number;
  }) {
    return `Clique em ${opts.selector || opts.text || `${opts.x},${opts.y}`}`;
  }

  async type() {}
  async press() {}
  async scroll() {}

  async readText() {
    return this.pageText;
  }

  async snapshotElements() {
    return [
      {
        index: 1,
        tag: "button",
        text: "Entrar",
        selector: "#login-btn",
      },
    ];
  }

  async screenshot(): Promise<BrowserFrame> {
    return { data: "RkFLRV9KUEVH", width: 1280, height: 720 };
  }

  async input(payload: BrowserInputPayload) {
    this.inputs.push(payload);
  }

  async setStreaming(active: boolean) {
    this.streaming = active;
    if (active) {
      this.onFrame({ data: "RkFLRV9KUEVH", width: 1280, height: 720 });
    }
  }
}

describe("Navegador Interno e MCP codebit_browser", () => {
  it("valida URLs e bloqueia protocolos perigosos", () => {
    expect(validateBrowserUrl("https://higgsfield.ai/studio")).toBe(
      "https://higgsfield.ai/studio",
    );
    expect(validateBrowserUrl("studio.youtube.com")).toBe(
      "https://studio.youtube.com/",
    );
    expect(() => validateBrowserUrl("file:///C:/Windows/win.ini")).toThrow(
      /Protocolo bloqueado/i,
    );
    expect(() => validateBrowserUrl("javascript:alert(1)")).toThrow(
      /Protocolo bloqueado/i,
    );
    expect(() => validateBrowserUrl("chrome://settings")).toThrow(
      /Protocolo bloqueado/i,
    );
  });

  it("valida argumentos das ferramentas MCP codebit_browser", () => {
    expect(() =>
      validateBrowserCall({
        tool: "browser_open",
        args: { url: "https://example.com" },
      }),
    ).not.toThrow();
    expect(() =>
      validateBrowserCall({ tool: "browser_click", args: {} }),
    ).toThrow(/selector|coordenadas/i);
    expect(() =>
      validateBrowserCall({
        tool: "browser_request_human",
        args: { reason: "Faça login OAuth", url: "https://higgsfield.ai/" },
      }),
    ).not.toThrow();
    expect(() =>
      validateBrowserCall({ tool: "browser_eval_js", args: {} }),
    ).toThrow(/inválida/i);
  });

  it("gerencia abas, streaming, Modo Manual e ferramentas via driver hermético", async () => {
    const dir = await tempDir();
    const events: AppEvent[] = [];
    const driver = new FakeBrowserDriver();
    const browser = new BrowserService({
      dataDir: dir,
      mode: "remote",
      emit: (e) => events.push(e),
      driver,
    });

    const started = await browser.start("https://higgsfield.ai/");
    expect(started.running).toBe(true);
    expect(started.mode).toBe("remote");
    expect(started.url).toBe("https://higgsfield.ai/");
    expect(started.tabs).toHaveLength(1);

    await browser.setStreaming(true);
    expect(events.some((e) => e.type === "browser-frame")).toBe(true);

    const withSecondTab = await browser.newTab("https://studio.youtube.com/");
    expect(withSecondTab.tabs).toHaveLength(2);
    expect(withSecondTab.url).toBe("https://studio.youtube.com/");

    // User interaction enables Manual Mode and forwards input without polling tabs() on every keystroke/click.
    expect(driver.startedMode).toBe("remote");
    const tabsBeforeInput = driver.tabsCalls;
    await browser.input({ kind: "click", x: 320, y: 240, button: "left" });
    await browser.input({ kind: "type", text: "hello" });
    await browser.input({ kind: "wheel", deltaX: 0, deltaY: 120 });
    expect(driver.inputs).toHaveLength(3);
    expect(driver.tabsCalls).toBe(tabsBeforeInput);
    expect((await browser.state()).manualControl).toBe(true);

    // Agent click is blocked while Manual Mode is active.
    await expect(
      browser.runAgentTool("task-1", "browser_click", { selector: "#btn" }),
    ).rejects.toThrow(/Modo Manual/i);

    await browser.setManualControl(false);
    const clicked = await browser.runAgentTool("task-1", "browser_click", {
      selector: "#login-btn",
    });
    expect(clicked.data.ok).toBe(true);

    const shot = await browser.runAgentTool("task-1", "browser_screenshot", {});
    expect(shot.image?.mimeType).toBe("image/jpeg");
    expect(shot.image?.data).toBe("RkFLRV9KUEVH");

    const stopped = await browser.stop();
    expect(stopped.running).toBe(false);
  });

  it("integra codebit_browser no ImageBridge e pausa para o humano em browser_request_human", async () => {
    const dir = await tempDir();
    const events: AppEvent[] = [];
    const store = new Store(dir);
    cleanups.push(() => store.close());

    const runtime = new Runtime(store, (e) => events.push(e), () => undefined);
    cleanups.push(() => runtime.close());

    const driver = new FakeBrowserDriver();
    const browser = new BrowserService({
      dataDir: dir,
      mode: "local",
      emit: (e) => events.push(e),
      driver,
    });
    runtime.browser = browser;

    const bridge = new ImageBridge(runtime, process.execPath, "noop");
    await bridge.start();
    cleanups.push(() => bridge.close());

    const task = await runtime.createTask({
      title: "Login Higgsfield",
      agent: "claude",
      mode: "bypass",
    });
    const cfg = bridge.config(task.id, "browser");
    const post = async (payload: any) => {
      const res = await fetch(cfg.env.CODEBIT_TOOL_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.env.CODEBIT_TOOL_TOKEN}`,
        },
        body: JSON.stringify(payload),
      });
      return { status: res.status, body: await res.json() };
    };

    // 1. Open page and capture screenshot through the HTTP bridge.
    const opened = await post({
      tool: "browser_open",
      args: { url: "https://higgsfield.ai/" },
    });
    expect(opened.status).toBe(200);
    expect(opened.body.content[0].text).toContain("https://higgsfield.ai/");

    const shot = await post({ tool: "browser_screenshot", args: {} });
    expect(shot.status).toBe(200);
    expect(shot.body.content).toHaveLength(2);
    expect(shot.body.content[1].type).toBe("image");

    // 2. Human-in-the-loop pause: sets manualControl, creates chat approval card, resumes on accept.
    const humanPromise = post({
      tool: "browser_request_human",
      args: {
        reason: "Faça login na sua conta Google no Higgsfield.",
        url: "https://higgsfield.ai/login",
      },
    });

    // Wait until the approval entry appears in the task.
    let requestEntry: any;
    for (let i = 0; i < 30; i++) {
      requestEntry = store
        .entries(task.id)
        .find((e) => e.kind === "request" && e.request?.browser);
      if (requestEntry) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(requestEntry).toBeDefined();
    expect(requestEntry.request.browser.reason).toContain("Higgsfield");
    expect((await browser.state()).manualControl).toBe(true);
    expect((await browser.state()).humanPrompt?.taskId).toBe(task.id);

    runtime.respond(task.id, requestEntry.id, { decision: "accept" });
    const resumed = await humanPromise;
    expect(resumed.status).toBe(200);
    expect(JSON.parse(resumed.body.content[0].text).resumed).toBe(true);
    expect((await browser.state()).humanPrompt).toBeUndefined();

    // 3. Plan mode blocks mutating browser clicks.
    runtime.updateTask(task.id, { mode: "plan" });
    const blocked = await post({
      tool: "browser_click",
      args: { selector: "#submit" },
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toMatch(/Planejar/i);
  });
});
