import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem as ElectronClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  Notification,
  protocol,
  safeStorage,
  shell,
  type MenuItemConstructorOptions,
} from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { z } from "zod";
import { Store } from "./store";
import { VoiceController } from "./voice";
import { VoskVoiceEngine } from "./voice-vosk";
import { Runtime } from "./runtime";
import { ImageBridge } from "./bridge";
import { Updater, waitForExit } from "./updater";
import { buildProject, SourceMode } from "./source";
import { SocialService } from "./social";
import { DiscordService } from "./discord";
import { BrowserService } from "./browser";
import { StudioService } from "./studio";
import { ColabService } from "./colab";
import { MobileBridge } from "./mobile-bridge";
import {
  isMarkdownFile,
  markdownArg,
  registerMarkdownAssociation,
  unregisterMarkdownAssociation,
} from "./markdown";
import {
  imageArg,
  isImageFile,
  registerImageAssociation,
  unregisterImageAssociation,
} from "./image-viewer";
import { imagePreview, prepareInstagramImage } from "./jpeg";
import { SecretVault } from "./secrets";
import { Patreon } from "./patreon";
import { findCloudflared, hostFiles } from "./tunnel";
import { createRpcHandler, runnablePattern } from "./rpc";
import type { CryptoBox } from "./platform";
import { appVersion } from "../shared/types";
import type { Artifact, AppEvent } from "../shared/types";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "codebit",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);
if (process.env.CODEBIT_DATA_DIR)
  app.setPath("userData", process.env.CODEBIT_DATA_DIR);

let win: BrowserWindow;
let store: Store;
let runtime: Runtime;
let voice: VoiceController;
let bridge: ImageBridge;
let updater: Updater;
let source: SourceMode | undefined;
let social: SocialService;
let discord: DiscordService;
let browser: BrowserService;
let studio: StudioService;
let colab: ColabService;
let mobileBridge: MobileBridge;
let patreon: Patreon;
let rpc: ReturnType<typeof createRpcHandler>;
let shuttingDown = false;
let pendingMarkdown = markdownArg(process.argv, app.isPackaged);
let pendingImage = imageArg(process.argv, app.isPackaged);
const startedAt = Date.now();
const notices = new Set<Notification>();
const appId = "local.codebit.desktop";

const electronCrypto: CryptoBox = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (value: string) => {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("O armazenamento seguro do Windows não está disponível.");
    return safeStorage.encryptString(value).toString("base64");
  },
  decrypt: (value: string) =>
    safeStorage.decryptString(Buffer.from(value, "base64")),
};

function emit(event: AppEvent) {
  if (event.type === "task-signal") voice?.signal(event.signal);
  if (win && !win.isDestroyed()) win.webContents.send("codebit:event", event);
  mobileBridge?.emit(event);
}

function notify(notice: { title: string; body: string; taskId?: string }) {
  if (
    store.settings().notifications === false ||
    !win ||
    win.isDestroyed() ||
    win.isFocused() ||
    !Notification.isSupported()
  )
    return;
  const n = new Notification({ title: notice.title, body: notice.body });
  notices.add(n);
  n.on("click", () => {
    notices.delete(n);
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (notice.taskId) emit({ type: "open-task", taskId: notice.taskId });
  });
  n.on("close", () => notices.delete(n));
  n.show();
}

function key() {
  const encrypted = store.secret("openai-image");
  if (encrypted) return electronCrypto.decrypt(encrypted);
  return runtime.secrets?.value("OPENAI_API_KEY") || process.env.OPENAI_API_KEY;
}

const previous = Number(
  process.argv.find((a) => a.startsWith("--after-update="))?.split("=")[1],
);
void (previous ? waitForExit(previous) : Promise.resolve()).then(() => {
  if (!app.requestSingleInstanceLock()) return app.quit();
  app.on("second-instance", (_event, commandLine, workingDirectory) => {
    const cwd = workingDirectory || process.cwd();
    const md = markdownArg(commandLine, app.isPackaged, cwd);
    if (md) {
      pendingMarkdown = md;
      emit({ type: "open-markdown", path: md });
    }
    const img = imageArg(commandLine, app.isPackaged, cwd);
    if (img) {
      pendingImage = img;
      emit({ type: "open-image", path: img });
    }
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
  return app.whenReady().then(async () => {
    store = new Store(app.getPath("userData"));
    runtime = new Runtime(store, emit, key);
    voice = new VoiceController(
      new VoskVoiceEngine(
        process.env.CODEBIT_VOICE_HOME || join(app.getAppPath(), ".voice"),
        join(__dirname, "voice-vosk.py"),
      ),
      runtime,
      (state) => emit({ type: "voice", state }),
      store.settings().voice,
    );
    bridge = new ImageBridge(
      runtime,
      process.execPath,
      join(__dirname, "image-mcp.cjs"),
    );
    await bridge.start();
    runtime.bridgeConfig = (id, kind, env) => bridge.config(id, kind, env);
    runtime.revokeBridge = (id) => bridge.revoke(id);
    runtime.attention = notify;
    runtime.imagePreview = imagePreview;
    runtime.secrets = new SecretVault(store, electronCrypto);
    social = new SocialService({
      store,
      encrypt: electronCrypto.encrypt,
      decrypt: electronCrypto.decrypt,
      prepareImage: prepareInstagramImage,
      host: async (paths) => {
        if (process.env.CODEBIT_SOCIAL_HOST === "local")
          return hostFiles(paths, undefined);
        const cloudflared = await findCloudflared();
        if (!cloudflared)
          throw new Error(
            "Instale o cloudflared em Configurações → Redes sociais para publicar no Instagram.",
          );
        return hostFiles(paths, cloudflared.path);
      },
      patreon: (patreon = new Patreon(
        () => win,
        join(app.getPath("userData"), "social"),
      )),
    });
    runtime.social = social;
    discord = new DiscordService({
      store,
      encrypt: electronCrypto.encrypt,
      decrypt: electronCrypto.decrypt,
    });
    runtime.discord = discord;
    browser = new BrowserService({
      dataDir: app.getPath("userData"),
      mode: "local",
      emit,
    });
    runtime.browser = browser;
    studio = new StudioService(store, runtime, emit, {
      crypto: electronCrypto,
    });
    colab = new ColabService({
      store,
      crypto: electronCrypto,
      emit,
      dataDir: app.getPath("userData"),
      openExternal: (url) => void shell.openExternal(url),
      secretFallback: (name) =>
        runtime.secrets?.value(name) || process.env[name],
    });
    void colab.detect().catch(() => {});
    const renew = () =>
      void social
        .renewDue()
        .then((changed) => changed && runtime.refresh())
        .catch(() => {});
    renew();
    setInterval(renew, 6 * 3600 * 1000).unref();
    updater = new Updater(appVersion, {
      folder: () =>
        store.settings().updateFolder || process.env.PORTABLE_EXECUTABLE_DIR,
      busy: () => runtime.busy(),
      launch: (path, args) =>
        spawn(path, args, { detached: true, stdio: "ignore" }).unref(),
      quit: () => app.quit(),
      changed: () => emit({ type: "refresh" }),
    });

    rpc = createRpcHandler({
      mode: "desktop",
      startedAt,
      store,
      runtime,
      social,
      discord,
      browser,
      studio,
      colab,
      mobileBridge: () => mobileBridge,
      patreon,
      voice,
      updater,
      source: () => source,
      crypto: electronCrypto,
      iconPath: join(__dirname, "../icon.png"),
      emit,
      desktop: {
        async pickDirectory(title) {
          const r = await dialog.showOpenDialog(win, {
            properties: ["openDirectory"],
            title,
          });
          return r.canceled ? null : r.filePaths[0] ?? null;
        },
        async pickFiles(title, opts) {
          const r = await dialog.showOpenDialog(win, {
            properties: opts?.multi
              ? ["openFile", "multiSelections"]
              : ["openFile"],
            title,
            filters: opts?.filters,
          });
          return r.canceled ? [] : r.filePaths;
        },
        async saveFile(defaultPath, filters) {
          const r = await dialog.showSaveDialog(win, { defaultPath, filters });
          return r.canceled ? null : r.filePath ?? null;
        },
        openPath: (p) => shell.openPath(p),
        showItemInFolder: (p) => shell.showItemInFolder(p),
        openExternal: (url) => shell.openExternal(url),
        projectMenu: (tr) =>
          new Promise<string | undefined>((resolve) => {
            const item = (label: string, action: string) => ({
              label,
              click: () => resolve(action),
            });
            Menu.buildFromTemplate([
              item(tr("Nova tarefa"), "new"),
              item(tr("Abrir a pasta"), "folder"),
              { type: "separator" },
              item(tr("Remover do Codebit…"), "delete"),
            ]).popup({
              window: win,
              callback: () => setTimeout(() => resolve(undefined), 100),
            });
          }),
        taskMenu: (task, busy, tr) =>
          new Promise<string | undefined>((resolve) => {
            const item = (
              label: string,
              action: string,
              enabled = true,
            ): MenuItemConstructorOptions => ({
              label,
              enabled,
              click: () => resolve(action),
            });
            Menu.buildFromTemplate([
              item(tr("Abrir"), "open"),
              item(tr("Renomear"), "rename", !busy),
              item(
                task.archived ? tr("Restaurar") : tr("Arquivar"),
                "archive",
                !busy,
              ),
              { type: "separator" },
              item(tr("Excluir…"), "delete", !busy),
            ]).popup({
              window: win,
              callback: () => setTimeout(() => resolve(undefined), 100),
            });
          }),
        async linkMenu({ target, local, found, tr, openMentioned, emit: send }) {
          const fail = (e: Error) =>
            dialog.showErrorBox(tr("Não foi possível abrir"), e.message);
          const missing = !!local && !found;
          const path = found?.path ?? "";
          const items: MenuItemConstructorOptions[] = missing
            ? [
                { label: tr("Arquivo não encontrado"), enabled: false },
                { type: "separator" },
                {
                  label: tr("Copiar caminho"),
                  click: () => void clipboard.writeText(target),
                },
              ]
            : path
              ? [
                  ...(found?.kind === "file" && isMarkdownFile(path)
                    ? [
                        {
                          label: tr("Abrir no Codebit"),
                          click: () => send({ type: "open-markdown", path }),
                        },
                      ]
                    : found?.kind === "file" && isImageFile(path)
                      ? [
                          {
                            label: tr("Abrir no Codebit"),
                            click: () => send({ type: "open-image", path }),
                          },
                        ]
                      : []),
                  {
                    label:
                      found?.kind === "dir"
                        ? tr("Abrir a pasta")
                        : tr("Abrir no app padrão"),
                    enabled: !runnablePattern.test(path),
                    click: () => void openMentioned(path).catch(fail),
                  },
                  {
                    label: tr("Mostrar na pasta"),
                    click: () => shell.showItemInFolder(path),
                  },
                  { type: "separator" },
                  {
                    label: tr("Copiar caminho"),
                    click: () => void clipboard.writeText(path),
                  },
                ]
              : [
                  {
                    label: tr("Abrir no navegador"),
                    enabled: /^https?:\/\//i.test(target),
                    click: () => void shell.openExternal(target),
                  },
                  {
                    label: tr("Copiar endereço"),
                    click: () => void clipboard.writeText(target),
                  },
                ];
          Menu.buildFromTemplate(items).popup({ window: win });
        },
        async copyImage(docPath) {
          const img = nativeImage.createFromPath(docPath);
          if (img.isEmpty())
            throw new Error(
              "Este formato não pôde ser copiado como imagem; use Copiar caminho.",
            );
          const png = img.toPNG();
          await clipboard.write([
            new ElectronClipboardItem({
              "image/png": new Blob([new Uint8Array(png)], {
                type: "image/png",
              }),
            }),
          ]);
          return true;
        },
        pendingMarkdown() {
          const next = pendingMarkdown ?? null;
          pendingMarkdown = undefined;
          return next;
        },
        pendingImage() {
          const next = pendingImage ?? null;
          pendingImage = undefined;
          return next;
        },
        associateMarkdown() {
          const iconPath = join(app.getAppPath(), "build", "icon.ico");
          return registerMarkdownAssociation({
            execPath: process.execPath,
            appPath: app.getAppPath(),
            isPackaged: app.isPackaged,
            portableExe: process.env.PORTABLE_EXECUTABLE_FILE,
            iconPath: existsSync(iconPath) ? iconPath : undefined,
          });
        },
        unassociateMarkdown: () => unregisterMarkdownAssociation(),
        associateImage() {
          const iconPath = join(app.getAppPath(), "build", "icon.ico");
          return registerImageAssociation({
            execPath: process.execPath,
            appPath: app.getAppPath(),
            isPackaged: app.isPackaged,
            portableExe: process.env.PORTABLE_EXECUTABLE_FILE,
            iconPath: existsSync(iconPath) ? iconPath : undefined,
          });
        },
        unassociateImage: () => unregisterImageAssociation(),
        windowMinimize: () => win.minimize(),
        windowMaximize: () =>
          win.isMaximized() ? win.unmaximize() : win.maximize(),
        windowClose: () => win.close(),
      },
    });
    mobileBridge = new MobileBridge({
      dataDir: app.getPath("userData"),
      rendererDir: join(__dirname, "../renderer"),
      store,
      studio,
      handleRpc: (method, args) => rpc.handle(method, args),
      mentionedImage: (taskId, raw, baseDir) =>
        rpc.mentionedImage(taskId, raw, baseDir),
      mediaAsset: (raw, baseDir) => rpc.mediaAsset(raw, baseDir),
    });
    void mobileBridge.restoreIfEnabled().catch(() => {});

    if (process.platform === "win32") {
      app.setAppUserModelId(appId);
      const icon = join(app.getPath("userData"), "icon.png");
      await copyFile(join(__dirname, "../icon.png"), icon).catch(() => {});
      for (const [name, value] of [
        ["DisplayName", "Codebit"],
        ["IconUri", icon],
      ])
        execFile(
          "reg",
          [
            "add",
            "HKCU\\Software\\Classes\\AppUserModelId\\" + appId,
            "/v",
            name,
            "/t",
            "REG_SZ",
            "/d",
            value,
            "/f",
          ],
          { windowsHide: true },
          () => {},
        );
    }
    protocol.handle("codebit", async (request) => {
      try {
        const url = new URL(request.url);
        if (url.hostname === "file")
          return net.fetch(
            pathToFileURL(
              await rpc.mentionedImage(
                decodeURIComponent(url.pathname.slice(1)),
                url.searchParams.get("path") ?? "",
                url.searchParams.get("base") ?? undefined,
              ),
            ).toString(),
          );
        if (url.hostname === "media") {
          const resolved = await rpc.mediaAsset(
            url.searchParams.get("path") ?? "",
            url.searchParams.get("base") ?? undefined,
          );
          return net.fetch(pathToFileURL(resolved).toString(), {
            headers: request.headers,
          });
        }
        if (url.hostname === "studio-media") {
          const epId = decodeURIComponent(url.pathname.slice(1));
          const file = url.searchParams.get("file") ?? "";
          return net.fetch(
            pathToFileURL(studio.resolveMediaFile(epId, file)).toString(),
          );
        }
        if (url.hostname === "studio-series") {
          const seriesId = decodeURIComponent(url.pathname.slice(1));
          const file = url.searchParams.get("file") ?? "";
          return net.fetch(
            pathToFileURL(studio.resolveSeriesMediaFile(seriesId, file)).toString(),
          );
        }
        if (url.hostname !== "artifact")
          return new Response("", { status: 404 });
        const artifact = store.get<Artifact>(
          "artifact",
          decodeURIComponent(url.pathname.slice(1)),
        );
        return net.fetch(pathToFileURL(artifact.path).toString());
      } catch {
        return new Response("", { status: 404 });
      }
    });
    win = new BrowserWindow({
      icon: join(__dirname, "../icon.png"),
      width: 1536,
      height: 1000,
      minWidth: 1000,
      minHeight: 700,
      backgroundColor: "#111518",
      frame: false,
      show: false,
      webPreferences: {
        preload: join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    ipcMain.handle("codebit:call", async (event, method, args) => {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame
      )
        throw new Error("Origem não permitida.");
      return rpc.handle(z.string().parse(method), args);
    });
    win.webContents.on("did-start-loading", () => voice.stop());
    win.webContents.on("render-process-gone", () => voice.stop());
    win.on("closed", () => voice.stop());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      if (url !== win.webContents.getURL()) event.preventDefault();
    });
    win.once("ready-to-show", () => {
      if (process.env.CODEBIT_TEST_MODE !== "1") win.show();
    });
    win.on("focus", () => {
      void runtime.checkVersions().catch(() => {});
      void updater.check();
    });
    if (process.env.CODEBIT_DEV_URL)
      await win.loadURL(process.env.CODEBIT_DEV_URL);
    else await win.loadFile(join(__dirname, "../renderer/index.html"));
    void runtime.detect().catch((e) => {
      console.error("Falha na descoberta:", e.message);
    });
    updater.start();
    const sourceRoot =
      process.env.CODEBIT_SOURCE_ROOT ||
      (!app.isPackaged && process.env.CODEBIT_TEST_MODE !== "1"
        ? app.getAppPath()
        : "");
    if (sourceRoot) {
      source = new SourceMode(sourceRoot, {
        build: () => buildProject(sourceRoot),
        busy: () => runtime.busy(),
        reload: () => win.webContents.reload(),
        restart: () => {
          app.relaunch({
            args: [
              ...process.argv
                .slice(1)
                .filter((a) => !a.startsWith("--after-update=")),
              `--after-update=${process.pid}`,
            ],
          });
          app.quit();
        },
        changed: () => emit({ type: "refresh" }),
      });
      await source.start().catch((e) => {
        console.error("Modo código indisponível:", e.message);
        source = undefined;
      });
    }
  });
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (shuttingDown) return;
  shuttingDown = true;
  updater?.stop();
  source?.stop();
  rpc?.closeTerminals();
  voice?.stop();
  colab?.cancelAuth();
  void mobileBridge?.stop();
  void browser?.stop();
  runtime?.close();
  bridge?.close();
  store?.close();
});
