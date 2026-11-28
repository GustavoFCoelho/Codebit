import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  AppEvent,
  BrowserHumanPrompt,
  BrowserState,
  BrowserTabInfo,
} from "../shared/types";
import { validateBrowserUrl } from "./browser-tools";

export interface BrowserInteractiveElement {
  index: number;
  tag: string;
  role?: string;
  text: string;
  placeholder?: string;
  href?: string;
  selector: string;
}

export interface BrowserInputPayload {
  kind: "click" | "dblclick" | "move" | "wheel" | "type" | "press";
  x?: number;
  y?: number;
  button?: "left" | "right" | "middle";
  deltaX?: number;
  deltaY?: number;
  text?: string;
  key?: string;
}

export interface BrowserFrame {
  data: string;
  width: number;
  height: number;
}

export interface BrowserDriver {
  start(opts: {
    profileDir: string;
    viewport: { width: number; height: number };
    mode?: "local" | "remote";
    onStateChange: () => void;
    onFrame: (frame: BrowserFrame) => void;
  }): Promise<void>;
  stop(): Promise<void>;
  isRunning(): boolean;
  tabs(): Promise<BrowserTabInfo[]>;
  activeTabId(): string;
  newTab(url?: string): Promise<string>;
  selectTab(tabId: string): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  goto(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  click(opts: {
    selector?: string;
    text?: string;
    x?: number;
    y?: number;
  }): Promise<string>;
  type(opts: {
    selector?: string;
    text: string;
    clear?: boolean;
    submit?: boolean;
  }): Promise<void>;
  press(key: string): Promise<void>;
  scroll(deltaX: number, deltaY: number): Promise<void>;
  readText(opts?: { selector?: string; maxChars?: number }): Promise<string>;
  snapshotElements(maxElements?: number): Promise<BrowserInteractiveElement[]>;
  screenshot(fullPage?: boolean): Promise<BrowserFrame>;
  input(payload: BrowserInputPayload): Promise<void>;
  setStreaming(active: boolean): Promise<void>;
}

const DEFAULT_VIEWPORT = { width: 1280, height: 720 };

function findSystemBrowserExecutable(): string | undefined {
  const envExe = process.env.CODEBIT_BROWSER_EXECUTABLE?.trim();
  if (envExe && existsSync(envExe)) return envExe;
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          join(
            process.env.LOCALAPPDATA || "",
            "Google\\Chrome\\Application\\chrome.exe",
          ),
        ]
      : [
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/snap/bin/chromium",
        ];
  return candidates.find((p) => p && existsSync(p));
}

async function loadPlaywright(): Promise<any> {
  try {
    // Dynamic require/import so esbuild keeps playwright external.
    const modName = "playwright-core";
    return await import(/* @vite-ignore */ modName);
  } catch {
    try {
      const modName = "playwright";
      return await import(/* @vite-ignore */ modName);
    } catch {
      throw new Error(
        "Playwright/Chromium não encontrado neste ambiente. Instale playwright-core ou execute setup-toolchain.sh na VM.",
      );
    }
  }
}

export class PlaywrightBrowserDriver implements BrowserDriver {
  private context: any;
  private pages = new Map<string, any>();
  private loading = new Set<string>();
  private activeId = "";
  private viewport = { ...DEFAULT_VIEWPORT };
  private mode: "local" | "remote" = "local";
  private onStateChange: () => void = () => {};
  private onFrame: (frame: BrowserFrame) => void = () => {};
  private streaming = false;
  private cdp: any;
  private pollTimer?: NodeJS.Timeout;
  private ackTimer?: NodeJS.Timeout;
  private lastFrameSentAt = 0;
  private lastFrameSig = "";
  private capturing = false;

  isRunning() {
    return !!this.context;
  }

  async start(opts: {
    profileDir: string;
    viewport: { width: number; height: number };
    mode?: "local" | "remote";
    onStateChange: () => void;
    onFrame: (frame: BrowserFrame) => void;
  }) {
    if (this.context) return;
    this.viewport = { ...opts.viewport };
    this.mode = opts.mode ?? "local";
    this.onStateChange = opts.onStateChange;
    this.onFrame = opts.onFrame;
    mkdirSync(opts.profileDir, { recursive: true });

    const pw = await loadPlaywright();
    const chromium = pw.chromium ?? pw.default?.chromium;
    if (!chromium) throw new Error("Motor Chromium do Playwright indisponível.");

    const launchArgs = [
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-extensions",
      "--disable-default-apps",
      "--no-first-run",
      "--mute-audio",
      ...(process.platform !== "win32"
        ? ["--no-sandbox", "--disable-setuid-sandbox"]
        : []),
    ];

    const baseOpts: Record<string, any> = {
      headless: true,
      viewport: this.viewport,
      args: launchArgs,
      ignoreHTTPSErrors: false,
    };

    try {
      this.context = await chromium.launchPersistentContext(
        opts.profileDir,
        baseOpts,
      );
    } catch (firstErr) {
      const systemExe = findSystemBrowserExecutable();
      if (!systemExe) {
        throw new Error(
          `Não foi possível iniciar o Chromium do Navegador interno: ${(firstErr as Error).message}`,
        );
      }
      this.context = await chromium.launchPersistentContext(opts.profileDir, {
        ...baseOpts,
        executablePath: systemExe,
      });
    }

    this.context.on("page", (page: any) => {
      this.registerPage(page, true);
    });
    this.context.on("close", () => {
      this.cleanupLocal();
      this.onStateChange();
    });

    const existing = this.context.pages();
    if (existing.length) {
      for (const p of existing) this.registerPage(p, false);
      this.activeId = [...this.pages.keys()][0] ?? "";
    } else {
      const p = await this.context.newPage();
      this.registerPage(p, true);
    }
    this.onStateChange();
  }

  private registerPage(page: any, activate: boolean) {
    for (const [id, existing] of this.pages) {
      if (existing === page) {
        if (activate) this.activeId = id;
        return id;
      }
    }
    const id = "tab-" + randomUUID().slice(0, 8);
    this.pages.set(id, page);
    if (activate || !this.activeId) this.activeId = id;
    page.on("framenavigated", (frame: any) => {
      if (frame === page.mainFrame()) this.onStateChange();
    });
    page.on("load", () => {
      this.loading.delete(id);
      this.onStateChange();
      if (this.streaming && this.activeId === id) void this.pushSingleFrame();
    });
    page.on("domcontentloaded", () => {
      this.onStateChange();
      if (this.streaming && this.activeId === id) void this.pushSingleFrame();
    });
    page.on("close", () => {
      this.pages.delete(id);
      this.loading.delete(id);
      if (this.activeId === id) {
        this.activeId = [...this.pages.keys()][0] ?? "";
        if (this.streaming) void this.restartStreamForActive();
      }
      this.onStateChange();
    });
    if (activate && this.streaming) void this.restartStreamForActive();
    this.onStateChange();
    return id;
  }

  private activePage() {
    if (!this.context) throw new Error("Navegador interno não iniciado.");
    let page = this.pages.get(this.activeId);
    if (!page || page.isClosed?.()) {
      for (const [id, p] of this.pages) {
        if (!p.isClosed?.()) {
          this.activeId = id;
          page = p;
          break;
        }
      }
    }
    if (!page) throw new Error("Nenhuma aba aberta no navegador.");
    return page;
  }

  private cleanupLocal() {
    this.stopStreamLoop();
    this.pages.clear();
    this.loading.clear();
    this.activeId = "";
    this.context = undefined;
  }

  async stop() {
    const ctx = this.context;
    this.cleanupLocal();
    if (ctx) {
      await ctx.close().catch(() => {});
    }
  }

  activeTabId() {
    return this.activeId;
  }

  async tabs(): Promise<BrowserTabInfo[]> {
    const out: BrowserTabInfo[] = [];
    for (const [id, page] of this.pages) {
      if (page.isClosed?.()) continue;
      let title = "";
      try {
        title = (await page.title()) || "";
      } catch {
        title = "";
      }
      const url = (() => {
        try {
          return page.url() || "about:blank";
        } catch {
          return "about:blank";
        }
      })();
      out.push({
        id,
        title: title || url,
        url,
        loading: this.loading.has(id),
      });
    }
    return out;
  }

  async newTab(url?: string): Promise<string> {
    if (!this.context) throw new Error("Navegador interno não iniciado.");
    const page = await this.context.newPage();
    const id = this.registerPage(page, true);
    if (url) await this.goto(url);
    return id;
  }

  async selectTab(tabId: string) {
    const page = this.pages.get(tabId);
    if (!page || page.isClosed?.()) throw new Error("Aba não encontrada.");
    this.activeId = tabId;
    await page.bringToFront?.().catch(() => {});
    if (this.streaming) await this.restartStreamForActive();
    this.onStateChange();
  }

  async closeTab(tabId: string) {
    const page = this.pages.get(tabId);
    if (!page) return;
    if (this.pages.size <= 1 && this.context) {
      const replacement = await this.context.newPage();
      this.registerPage(replacement, true);
    }
    await page.close().catch(() => {});
  }

  async goto(url: string) {
    const safeUrl = validateBrowserUrl(url);
    const page = this.activePage();
    this.loading.add(this.activeId);
    this.onStateChange();
    try {
      await page.goto(safeUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } finally {
      this.loading.delete(this.activeId);
      this.onStateChange();
      if (this.streaming) void this.pushSingleFrame();
    }
  }

  async back() {
    const page = this.activePage();
    await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
    this.onStateChange();
    if (this.streaming) void this.pushSingleFrame();
  }

  async forward() {
    const page = this.activePage();
    await page.goForward({ waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
    this.onStateChange();
    if (this.streaming) void this.pushSingleFrame();
  }

  async reload() {
    const page = this.activePage();
    this.loading.add(this.activeId);
    this.onStateChange();
    try {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 25_000 });
    } finally {
      this.loading.delete(this.activeId);
      this.onStateChange();
      if (this.streaming) void this.pushSingleFrame();
    }
  }

  async click(opts: {
    selector?: string;
    text?: string;
    x?: number;
    y?: number;
  }): Promise<string> {
    const page = this.activePage();
    if (opts.selector) {
      await page.locator(opts.selector).first().click({ timeout: 10_000 });
      if (this.streaming) void this.pushSingleFrame();
      return `Clique em seletor "${opts.selector}"`;
    }
    if (opts.text) {
      await page.getByText(opts.text, { exact: false }).first().click({ timeout: 10_000 });
      if (this.streaming) void this.pushSingleFrame();
      return `Clique em texto "${opts.text}"`;
    }
    if (typeof opts.x === "number" && typeof opts.y === "number") {
      await page.mouse.click(opts.x, opts.y);
      if (this.streaming) void this.pushSingleFrame();
      return `Clique em (${Math.round(opts.x)}, ${Math.round(opts.y)})`;
    }
    throw new Error("Informe selector, text ou coordenadas (x, y).");
  }

  async type(opts: {
    selector?: string;
    text: string;
    clear?: boolean;
    submit?: boolean;
  }) {
    const page = this.activePage();
    if (opts.selector) {
      const loc = page.locator(opts.selector).first();
      if (opts.clear) {
        await loc.fill(opts.text, { timeout: 10_000 });
      } else {
        await loc.click({ timeout: 10_000 });
        await page.keyboard.type(opts.text);
      }
    } else {
      if (opts.clear) {
        await page.keyboard.press("Control+A").catch(() => {});
        await page.keyboard.press("Backspace").catch(() => {});
      }
      await page.keyboard.type(opts.text);
    }
    if (opts.submit) await page.keyboard.press("Enter");
    if (this.streaming) void this.pushSingleFrame();
  }

  async press(key: string) {
    const page = this.activePage();
    await page.keyboard.press(key);
    if (this.streaming) void this.pushSingleFrame();
  }

  async scroll(deltaX: number, deltaY: number) {
    const page = this.activePage();
    await page.mouse.wheel(deltaX, deltaY);
    if (this.streaming) void this.pushSingleFrame();
  }

  async readText(opts?: { selector?: string; maxChars?: number }): Promise<string> {
    const page = this.activePage();
    const maxChars = opts?.maxChars ?? 12_000;
    const raw = await page.evaluate((sel: string | undefined) => {
      const root = sel ? document.querySelector(sel) : document.body;
      return (root as HTMLElement | null)?.innerText ?? "";
    }, opts?.selector);
    return String(raw || "").trim().slice(0, maxChars);
  }

  async snapshotElements(maxElements = 50): Promise<BrowserInteractiveElement[]> {
    const page = this.activePage();
    return page.evaluate((limit: number) => {
      const nodes = Array.from(
        document.querySelectorAll(
          "a[href], button, input, textarea, select, [role='button'], [role='link'], [role='tab']",
        ),
      );
      const out: BrowserInteractiveElement[] = [];
      for (const el of nodes) {
        if (out.length >= limit) break;
        const html = el as HTMLElement;
        const rect = html.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const style = window.getComputedStyle(html);
        if (style.visibility === "hidden" || style.display === "none") continue;
        const tag = html.tagName.toLowerCase();
        const role = html.getAttribute("role") || undefined;
        const text = (
          html.innerText ||
          html.getAttribute("aria-label") ||
          html.getAttribute("title") ||
          (html as HTMLInputElement).value ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120);
        const placeholder = html.getAttribute("placeholder") || undefined;
        const href = html.getAttribute("href") || undefined;
        const id = html.id;
        const name = html.getAttribute("name");
        const aria = html.getAttribute("aria-label");
        const selector = id
          ? `#${CSS.escape(id)}`
          : name
            ? `${tag}[name="${name.replace(/"/g, '\\"')}"]`
            : aria
              ? `${tag}[aria-label="${aria.replace(/"/g, '\\"')}"]`
              : tag;
        out.push({
          index: out.length + 1,
          tag,
          role,
          text,
          placeholder,
          href: href?.slice(0, 200),
          selector,
        });
      }
      return out;
    }, maxElements);
  }

  async screenshot(fullPage = false): Promise<BrowserFrame> {
    const page = this.activePage();
    const buf: Buffer = await page.screenshot({
      type: "jpeg",
      quality: 75,
      fullPage,
    });
    return {
      data: buf.toString("base64"),
      width: this.viewport.width,
      height: this.viewport.height,
    };
  }

  async input(payload: BrowserInputPayload) {
    const page = this.activePage();
    switch (payload.kind) {
      case "click":
        if (typeof payload.x === "number" && typeof payload.y === "number") {
          await page.mouse.click(payload.x, payload.y, {
            button: payload.button ?? "left",
          });
        }
        break;
      case "dblclick":
        if (typeof payload.x === "number" && typeof payload.y === "number") {
          await page.mouse.dblclick(payload.x, payload.y, {
            button: payload.button ?? "left",
          });
        }
        break;
      case "move":
        if (typeof payload.x === "number" && typeof payload.y === "number") {
          await page.mouse.move(payload.x, payload.y);
        }
        break;
      case "wheel":
        await page.mouse.wheel(payload.deltaX ?? 0, payload.deltaY ?? 0);
        break;
      case "type":
        if (payload.text) await page.keyboard.insertText(payload.text);
        break;
      case "press":
        if (payload.key) await page.keyboard.press(payload.key);
        break;
    }
    // When CDP screencast is active, Chromium pushes the painted frame directly without blocking on page.screenshot().
    if (this.streaming && !this.cdp) void this.pushSingleFrame();
  }

  async setStreaming(active: boolean) {
    if (this.streaming === active) return;
    this.streaming = active;
    if (!active) {
      this.stopStreamLoop();
      return;
    }
    if (this.context) await this.restartStreamForActive();
  }

  private stopStreamLoop() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = undefined;
    }
    this.lastFrameSig = "";
    if (this.cdp) {
      const c = this.cdp;
      this.cdp = undefined;
      void c.send("Page.stopScreencast").catch(() => {});
      void c.detach().catch(() => {});
    }
  }

  private async restartStreamForActive() {
    this.stopStreamLoop();
    if (!this.streaming || !this.context) return;
    let page: any;
    try {
      page = this.activePage();
    } catch {
      return;
    }
    const isRemote = this.mode === "remote";
    const minIntervalMs = isRemote ? 110 : 50;
    try {
      const cdp = await this.context.newCDPSession(page);
      this.cdp = cdp;
      cdp.on("Page.screencastFrame", (ev: any) => {
        const data: string = ev?.data || "";
        const now = Date.now();
        const sig = data
          ? `${data.length}:${data.slice(0, 48)}:${data.slice(-48)}`
          : "";
        if (this.streaming && data && sig !== this.lastFrameSig) {
          this.lastFrameSig = sig;
          this.lastFrameSentAt = now;
          this.onFrame({
            data,
            width: this.viewport.width,
            height: this.viewport.height,
          });
        }
        const elapsed = Date.now() - this.lastFrameSentAt;
        const waitMs = Math.max(0, minIntervalMs - elapsed);
        const sendAck = () => {
          this.ackTimer = undefined;
          if (this.cdp !== cdp) return;
          void cdp
            .send("Page.screencastFrameAck", { sessionId: ev.sessionId })
            .catch(() => {});
        };
        if (waitMs === 0) {
          sendAck();
        } else {
          if (this.ackTimer) clearTimeout(this.ackTimer);
          this.ackTimer = setTimeout(sendAck, waitMs);
          this.ackTimer.unref?.();
        }
      });
      await cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality: isRemote ? 48 : 65,
        maxWidth: isRemote ? 960 : this.viewport.width,
        maxHeight: isRemote ? 540 : this.viewport.height,
        everyNthFrame: isRemote ? 2 : 1,
      });
      void this.pushSingleFrame();
    } catch {
      // Fallback to throttled JPEG snapshots if CDP screencast isn't available.
      void this.pushSingleFrame();
      this.pollTimer = setInterval(() => {
        void this.pushSingleFrame();
      }, isRemote ? 750 : 500);
      this.pollTimer.unref?.();
    }
  }

  private async pushSingleFrame() {
    if (!this.streaming || !this.context || this.capturing) return;
    this.capturing = true;
    try {
      const frame = await this.screenshot(false);
      this.onFrame(frame);
    } catch {
      /* Page may be mid-navigation. */
    } finally {
      this.capturing = false;
    }
  }
}

export class BrowserService {
  private manualControl = false;
  private streaming = false;
  private controlledByTaskId?: string;
  private humanPrompt?: BrowserHumanPrompt;
  private lastError?: string;
  private lastAction?: string;
  private viewport = { ...DEFAULT_VIEWPORT };
  private cachedState: BrowserState;
  private starting?: Promise<BrowserState>;

  constructor(
    private options: {
      dataDir: string;
      mode: "local" | "remote";
      emit: (event: AppEvent) => void;
      driver?: BrowserDriver;
    },
  ) {
    this.cachedState = {
      running: false,
      mode: options.mode,
      manualControl: false,
      activeTabId: "",
      tabs: [],
      url: "",
      title: "",
      loading: false,
      viewport: { ...this.viewport },
      streaming: false,
    };
  }

  private get driver(): BrowserDriver {
    if (!this.options.driver) {
      this.options.driver = new PlaywrightBrowserDriver();
    }
    return this.options.driver;
  }

  private async syncState(emitEvent = true): Promise<BrowserState> {
    const running = this.driver.isRunning();
    const tabs = running ? await this.driver.tabs().catch(() => []) : [];
    const activeTabId = running ? this.driver.activeTabId() : "";
    const active = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    this.cachedState = {
      running,
      mode: this.options.mode,
      manualControl: this.manualControl,
      activeTabId: active?.id ?? "",
      tabs,
      url: active?.url ?? "",
      title: active?.title ?? "",
      loading: active?.loading ?? false,
      viewport: { ...this.viewport },
      streaming: this.streaming && running,
      controlledByTaskId: this.controlledByTaskId,
      humanPrompt: this.humanPrompt,
      lastError: this.lastError,
      lastAction: this.lastAction,
    };
    if (emitEvent) {
      this.options.emit({ type: "browser", state: this.cachedState });
    }
    return this.cachedState;
  }

  async state(): Promise<BrowserState> {
    return this.syncState(false);
  }

  async start(initialUrl?: string): Promise<BrowserState> {
    if (this.driver.isRunning()) {
      if (initialUrl) await this.goto(initialUrl);
      return this.syncState(true);
    }
    if (this.starting) return this.starting;
    this.starting = (async () => {
      try {
        this.lastError = undefined;
        await this.driver.start({
          profileDir: join(this.options.dataDir, "browser-profile"),
          viewport: this.viewport,
          mode: this.options.mode,
          onStateChange: () => {
            void this.syncState(true);
          },
          onFrame: (frame) => {
            this.options.emit({
              type: "browser-frame",
              data: frame.data,
              width: frame.width,
              height: frame.height,
              at: Date.now(),
            });
          },
        });
        if (this.streaming) {
          await this.driver.setStreaming(true);
        }
        if (initialUrl) {
          await this.driver.goto(validateBrowserUrl(initialUrl));
        }
        this.lastAction = initialUrl ? `Aberto ${initialUrl}` : "Navegador iniciado";
        return await this.syncState(true);
      } catch (e) {
        this.lastError = (e as Error).message;
        await this.syncState(true);
        throw e;
      } finally {
        this.starting = undefined;
      }
    })();
    return this.starting;
  }

  async stop(): Promise<BrowserState> {
    this.streaming = false;
    this.controlledByTaskId = undefined;
    this.humanPrompt = undefined;
    this.lastAction = "Navegador encerrado";
    await this.driver.stop().catch(() => {});
    return this.syncState(true);
  }

  async setStreaming(active: boolean): Promise<BrowserState> {
    this.streaming = active;
    if (this.driver.isRunning()) {
      await this.driver.setStreaming(active);
    }
    return this.syncState(true);
  }

  async setManualControl(enabled: boolean): Promise<BrowserState> {
    this.manualControl = enabled;
    this.lastAction = enabled
      ? "Modo Manual ativado pelo usuário"
      : "Controle liberado para a IA";
    return this.syncState(true);
  }

  async setHumanPrompt(prompt?: BrowserHumanPrompt): Promise<BrowserState> {
    this.humanPrompt = prompt;
    if (prompt) {
      this.manualControl = true;
      this.controlledByTaskId = prompt.taskId;
      this.lastAction = `Aguardando usuário: ${prompt.reason}`;
    } else {
      this.manualControl = false;
    }
    return this.syncState(true);
  }

  async goto(url: string, taskId?: string): Promise<BrowserState> {
    const safeUrl = validateBrowserUrl(url);
    if (!this.driver.isRunning()) await this.start();
    this.controlledByTaskId = taskId;
    this.lastError = undefined;
    this.lastAction = `Navegando para ${safeUrl}`;
    await this.driver.goto(safeUrl);
    return this.syncState(true);
  }

  async newTab(url?: string, taskId?: string): Promise<BrowserState> {
    const safeUrl = url ? validateBrowserUrl(url) : undefined;
    if (!this.driver.isRunning()) await this.start();
    this.controlledByTaskId = taskId;
    this.lastAction = safeUrl ? `Nova aba: ${safeUrl}` : "Nova aba";
    await this.driver.newTab(safeUrl);
    return this.syncState(true);
  }

  async selectTab(tabId: string): Promise<BrowserState> {
    if (!this.driver.isRunning()) return this.syncState(false);
    await this.driver.selectTab(tabId);
    return this.syncState(true);
  }

  async closeTab(tabId: string): Promise<BrowserState> {
    if (!this.driver.isRunning()) return this.syncState(false);
    await this.driver.closeTab(tabId);
    return this.syncState(true);
  }

  async back(): Promise<BrowserState> {
    if (!this.driver.isRunning()) return this.syncState(false);
    await this.driver.back();
    return this.syncState(true);
  }

  async forward(): Promise<BrowserState> {
    if (!this.driver.isRunning()) return this.syncState(false);
    await this.driver.forward();
    return this.syncState(true);
  }

  async reload(): Promise<BrowserState> {
    if (!this.driver.isRunning()) return this.syncState(false);
    await this.driver.reload();
    return this.syncState(true);
  }

  async input(payload: BrowserInputPayload): Promise<BrowserState> {
    if (!this.driver.isRunning()) {
      throw new Error("Inicie o navegador antes de interagir com a página.");
    }
    const flippedManual = !this.manualControl;
    this.manualControl = true;
    await this.driver.input(payload);
    if (flippedManual) {
      this.cachedState = { ...this.cachedState, manualControl: true };
      this.options.emit({ type: "browser", state: this.cachedState });
    }
    return this.cachedState;
  }

  async screenshot(fullPage = false): Promise<BrowserFrame> {
    if (!this.driver.isRunning()) await this.start();
    return this.driver.screenshot(fullPage);
  }

  async runAgentTool(
    taskId: string,
    tool: string,
    args: any,
  ): Promise<{
    summary: string;
    data: any;
    image?: { mimeType: string; data: string };
  }> {
    this.controlledByTaskId = taskId;
    if (tool === "browser_open") {
      const safeUrl = validateBrowserUrl(args.url);
      const st = args.newTab
        ? await this.newTab(safeUrl, taskId)
        : await this.goto(safeUrl, taskId);
      return {
        summary: `abriu ${st.url}`,
        data: {
          url: st.url,
          title: st.title,
          tabs: st.tabs,
          activeTabId: st.activeTabId,
        },
      };
    }

    if (!this.driver.isRunning()) {
      await this.start();
    }

    if (tool === "browser_state") {
      const st = await this.syncState(false);
      const elements = await this.driver
        .snapshotElements(args?.maxElements ?? 50)
        .catch(() => []);
      return {
        summary: `inspecionou ${st.url || "página vazia"}`,
        data: {
          running: st.running,
          url: st.url,
          title: st.title,
          manualControl: st.manualControl,
          tabs: st.tabs,
          activeTabId: st.activeTabId,
          elements,
        },
      };
    }

    if (tool === "browser_read") {
      const text = await this.driver.readText({
        selector: args?.selector,
        maxChars: args?.maxChars ?? 12_000,
      });
      const st = await this.syncState(false);
      return {
        summary: `leu texto de ${st.url || "página"}`,
        data: { url: st.url, title: st.title, text },
      };
    }

    if (tool === "browser_click") {
      if (this.manualControl) {
        throw new Error(
          "O Navegador está em Modo Manual sob controle do usuário. Peça para liberar o controle ou use browser_request_human.",
        );
      }
      const desc = await this.driver.click(args);
      this.lastAction = desc;
      const st = await this.syncState(true);
      return {
        summary: desc,
        data: { ok: true, action: desc, url: st.url, title: st.title },
      };
    }

    if (tool === "browser_type") {
      if (this.manualControl) {
        throw new Error(
          "O Navegador está em Modo Manual sob controle do usuário. Aguarde a liberação do controle.",
        );
      }
      await this.driver.type({
        selector: args.selector,
        text: args.text,
        clear: args.clear,
        submit: args.submit,
      });
      this.lastAction = `Digitou em ${args.selector || "campo ativo"}`;
      const st = await this.syncState(true);
      return {
        summary: this.lastAction,
        data: { ok: true, url: st.url, title: st.title },
      };
    }

    if (tool === "browser_press") {
      if (this.manualControl) {
        throw new Error(
          "O Navegador está em Modo Manual sob controle do usuário.",
        );
      }
      await this.driver.press(args.key);
      this.lastAction = `Tecla ${args.key}`;
      const st = await this.syncState(true);
      return {
        summary: `pressionou ${args.key}`,
        data: { ok: true, key: args.key, url: st.url, title: st.title },
      };
    }

    if (tool === "browser_scroll") {
      const dx = typeof args?.deltaX === "number" ? args.deltaX : 0;
      const dy = typeof args?.deltaY === "number" ? args.deltaY : 500;
      await this.driver.scroll(dx, dy);
      const st = await this.syncState(false);
      return {
        summary: `rolou (${dx}, ${dy})`,
        data: { ok: true, url: st.url, title: st.title },
      };
    }

    if (tool === "browser_screenshot") {
      const frame = await this.driver.screenshot(Boolean(args?.fullPage));
      const st = await this.syncState(false);
      return {
        summary: `capturou tela de ${st.url || "página"}`,
        data: {
          url: st.url,
          title: st.title,
          width: frame.width,
          height: frame.height,
        },
        image: { mimeType: "image/jpeg", data: frame.data },
      };
    }

    throw new Error(`Ferramenta do navegador desconhecida: ${tool}`);
  }
}
