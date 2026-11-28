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
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyFile, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { z } from "zod";
import { Store } from "./store";
import { VoiceController } from "./voice";
import { VoskVoiceEngine } from "./voice-vosk";
import { Runtime } from "./runtime";
import { reviewerOptionsSchema } from "./reviewer";
import { ImageBridge } from "./bridge";
import { files, fileContent, changes } from "./workspace";
import { skills, nativeMcp } from "./extensions";
import { validateWorkflow } from "./images";
import { Updater, waitForExit } from "./updater";
import { buildProject, SourceMode } from "./source";
import { SocialService } from "./social";
import { DiscordService, discordInviteUrl } from "./discord";
import { mentionedPath, resolveMention } from "./mentions";
import {
  isMarkdownFile,
  markdownArg,
  markdownAssociationStatus,
  readMarkdownFile,
  registerMarkdownAssociation,
  unregisterMarkdownAssociation,
} from "./markdown";
import {
  imageArg,
  imageAssociationStatus,
  isImageFile,
  readImageDocument,
  registerImageAssociation,
  unregisterImageAssociation,
} from "./image-viewer";
import { imagePreview, prepareInstagramImage } from "./jpeg";
import { SecretVault } from "./secrets";
import { Patreon } from "./patreon";
import { findCloudflared, hostFiles } from "./tunnel";
import { capture } from "./process";
import { appVersion } from "../shared/types";
import { translate } from "../shared/i18n";
import type {
  Artifact,
  AppEvent,
  Project,
  Settings,
  SocialPost,
  Task,
} from "../shared/types";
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
let patreon: Patreon;
let shuttingDown = false;
let pendingMarkdown = markdownArg(process.argv, app.isPackaged);
let pendingImage = imageArg(process.argv, app.isPackaged);
const terminals = new Map<string, import("node-pty").IPty>();
// Shown notifications, kept so a click still reaches its handler.
const notices = new Set<Notification>();
const appId = "local.codebit.desktop";
const terminalBuffers = new Map<string, string>();
const id = z.string().min(1).max(500);
const agent = z.enum([
  "codex",
  "claude",
  "devin",
  "antigravity",
  "deepseek",
  "venice",
  "local",
]);
const imageProvider = z.enum([
  "codex",
  "openai",
  "google",
  "comfyui",
  "venice",
]);
const imageOptions = z.object({
  outputFormat: z.enum(["png", "gif"]).optional(),
  frameCount: z.number().int().min(2).max(16).optional(),
  frameDurationMs: z.number().int().min(20).max(2000).multipleOf(10).optional(),
  provider: imageProvider,
  // Empty while the user has not picked a model yet; generate() rejects it.
  model: z.string().max(500),
  quality: z.enum(["auto", "low", "medium", "high"]),
  size: z.enum(["auto", "1024x1024", "1536x1024", "1024x1536", "2048x1152"]),
  workflow: z.string().max(200),
  seed: z
    .number()
    .int()
    .min(0)
    .max(2 ** 32 - 1),
  inputImage: z.string().max(2000).optional(),
  background: z.enum(["auto", "transparent", "opaque"]).optional(),
});
const voiceOptionsSchema = z.object({
  wakePhrase: z.string().trim().min(3).max(80),
  recognizerId: z.string().max(500),
  announcements: z.boolean(),
});
const settingsSchema = z.object({
  voice: voiceOptionsSchema.optional(),
  cliPaths: z.object({
    codex: z.string().optional(),
    claude: z.string().optional(),
    devin: z.string().optional(),
    antigravity: z.string().optional(),
    deepseek: z.string().optional(),
    venice: z.string().optional(),
    local: z.string().optional(),
  }),
  comfyUrl: z.url().refine((v) => /^https?:\/\//.test(v), "Use HTTP ou HTTPS."),
  comfyPath: z.string().max(1000).optional(),
  veniceSafeMode: z.boolean().optional(),
  defaultModels: z.object({
    codex: z.string(),
    claude: z.string(),
    devin: z.string().default(""),
    antigravity: z.string().default(""),
    deepseek: z.string().default("deepseek-flash"),
    venice: z.string().default(""),
    local: z.string().default(""),
  }),
  mcp: z.array(
    z.object({
      id,
      name: z.string().min(1).max(100),
      agent: z.enum([
        "codex",
        "claude",
        "devin",
        "antigravity",
        "deepseek",
        "venice",
        "local",
        "both",
      ]),
      enabled: z.boolean(),
      transport: z.enum(["stdio", "http"]),
      command: z.string().optional(),
      args: z.array(z.string()).optional(),
      url: z.string().optional(),
      env: z.record(z.string(), z.string()).optional(),
    }),
  ),
  workflows: z.array(z.any()),
  guidelines: z.string().max(20000).optional(),
  notifications: z.boolean().optional(),
  language: z.enum(["pt-BR", "en"]).optional(),
  defaultMode: z.enum(["plan", "execute", "bypass"]).optional(),
  updateFolder: z.string().max(1000).optional(),
  defaultReviewer: reviewerOptionsSchema.optional(),
  deleteGuard: z.object({ enabled: z.boolean() }).optional(),
  gamingBenchPrompts: z.array(z.object({
    id: z.string().min(1).max(100),
    category: z.enum(["frontier", "mid", "economic"]),
    name: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(20000),
  })).max(200).optional(),
});
// Menus drawn here follow the interface language of the settings.
const tr = (text: string) => translate(store.settings().language, text);
function emit(event: AppEvent) {
  if (event.type === "task-signal") voice?.signal(event.signal);
  if (win && !win.isDestroyed()) win.webContents.send("codebit:event", event);
}
// Only while the window is in the background; a click opens the task.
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
// The key saved for images, else an OPENAI_API_KEY among the secrets or in
// the environment.
function key() {
  const encrypted = store.secret("openai-image");
  if (encrypted) {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("O armazenamento seguro do Windows não está disponível.");
    return safeStorage.decryptString(Buffer.from(encrypted, "base64"));
  }
  return runtime.secrets?.value("OPENAI_API_KEY") || process.env.OPENAI_API_KEY;
}
function snapshot() {
  return {
    ...store.snapshot(),
    agents: runtime.agents,
    skills: runtime.skills.list(),
    skillTests: runtime.skillTests(),
    update: updater?.state,
    source: source && { ...source.state, root: source.root },
    settings: {
      ...store.settings(),
      hasOpenAIKey: !!(
        store.secret("openai-image") ||
        runtime.secrets?.value("OPENAI_API_KEY") ||
        process.env.OPENAI_API_KEY
      ),
    },
  };
}
// A path the chat mentions: absolute, file://, ~/… or relative to the task
// folder (or, for a saved prompt run, the folder it ran in).
const pathBase = (args: any) =>
  args.id
    ? runtime.task(id.parse(args.id)).cwd
    : args.cwd
      ? z.string().min(1).max(1000).parse(args.cwd)
      : process.cwd();
// Where a mentioned file is, searched when it is not where the text says.
async function locate(base: string, raw: string) {
  const found = await resolveMention(base, raw);
  if (!found)
    throw new Error(
      `Arquivo não encontrado: ${raw}. Ele pode ter sido movido, apagado ou ainda não ter sido criado.`,
    );
  return found;
}
// Only images are served to the window, so chat text cannot expose files.
async function mentionedImage(taskId: string, raw: string, baseDir?: string) {
  if (!isImageFile(raw))
    throw new Error("Só imagens podem ser abertas por aqui.");
  if (taskId === "_abs") {
    const direct = mentionedPath(process.cwd(), raw);
    if (!existsSync(direct)) throw new Error("Imagem não encontrada.");
    return direct;
  }
  const base =
    taskId === "_dir" && baseDir ? baseDir : runtime.task(taskId).cwd;
  const found = await resolveMention(base, raw);
  return found?.path ?? mentionedPath(base, raw);
}
// Opening these from a link an agent wrote would run a program: executables,
// scripts, shortcuts, installers and Office files with macros.
const runnable =
  /\.(exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|py|pyw|pyz|rb|pl|sh|bash|msi|msp|msix|appx|appxbundle|scr|pif|lnk|url|website|hta|cpl|reg|jar|appref-ms|application|gadget|msc|inf|scf|chm|hlp|settingcontent-ms|library-ms|search-ms|theme|themepack|diagcab|docm|dotm|xlsm|xltm|xlam|pptm|potm|ppam)$/i;
async function openMentioned(path: string) {
  if (runnable.test(path))
    throw new Error(
      "Por segurança, programas e scripts não abrem pelo chat. Clique com o botão direito no link e use Mostrar na pasta.",
    );
  if (!existsSync(path)) throw new Error(`Arquivo não encontrado: ${path}`);
  const error = await shell.openPath(path);
  if (error) throw new Error(error);
}
function inactive(taskId: string) {
  const task = runtime.task(taskId);
  // A session kept open for background work must keep its settings.
  if (["running", "queued", "waiting"].includes(task.status) || task.background)
    throw new Error("Encerre a execução antes de alterar esta tarefa.");
  return task;
}
async function handle(method: string, args: any = {}) {
  switch (method) {
    case "voice.state":
      return voice.state;
    case "voice.probe":
      return voice.probe();
    case "voice.configure": {
      const a = z
        .object({ taskId: z.string().max(500), options: voiceOptionsSchema })
        .parse(args);
      voice.configure(a.taskId, a.options);
      store.saveSettings({ ...store.settings(), voice: a.options });
      runtime.refresh();
      return voice.state;
    }
    case "voice.enable":
      return voice.enable();
    case "voice.pause":
      return voice.pause();
    case "voice.stop":
      return voice.stop();
    case "voice.discard":
      return voice.discard();
    case "voice.confirm": {
      const a = z
        .object({ draftId: id, text: z.string().trim().min(1).max(8000) })
        .parse(args);
      return voice.confirm(a.draftId, a.text);
    }
    case "snapshot":
      return snapshot();
    case "detect":
      return runtime.detect();
    case "auth":
      return runtime.auth(agent.parse(args.agent));
    case "agent.quota": {
      const a = z
        .object({ agent, refresh: z.boolean().optional() })
        .parse(args);
      return runtime.quota(a.agent, a.refresh);
    }
    case "project.add": {
      const selected = await dialog.showOpenDialog(win, {
        properties: ["openDirectory"],
        title: "Abrir projeto",
      });
      return selected.canceled ? null : runtime.project(selected.filePaths[0]);
    }
    case "project.trust": {
      const p = store.get<Project>("project", id.parse(args.id));
      p.trusted = z.boolean().parse(args.trusted);
      store.put("project", p);
      runtime.refresh();
      return p;
    }
    case "project.hide": {
      const a = z.object({ id, hidden: z.boolean() }).parse(args);
      const p = store.get<Project>("project", a.id);
      p.hidden = a.hidden;
      store.put("project", p);
      runtime.refresh();
      return p;
    }
    // Forgets a project in Codebit; its folder on disk stays as it is.
    case "project.delete": {
      const a = z.object({ id, worktrees: z.boolean().optional() }).parse(args);
      for (const t of store.snapshot().tasks)
        if (t.projectId === a.id) {
          terminals.get(t.id)?.kill();
          terminals.delete(t.id);
        }
      await runtime.deleteProject(a.id, !!a.worktrees);
      return;
    }
    // Right click on a project in the sidebar; the renderer acts on it.
    case "project.menu": {
      store.get<Project>("project", id.parse(args.id));
      return await new Promise<string | undefined>((resolve) => {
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
          // A click comes before or right after the menu closes.
          callback: () => setTimeout(() => resolve(undefined), 100),
        });
      });
    }
    case "project.folder":
      return shell.openPath(
        store.get<Project>("project", id.parse(args.id)).path,
      );
    case "task.create":
      return runtime.createTask(
        z
          .object({
            // Empty for a conversation without a project.
            projectId: z.string().max(500),
            title: z.string().max(150),
            agent,
            worktree: z.boolean().optional(),
            gamingBenchBatch: z.object({
              id: z.string().min(1).max(100),
              title: z.string().min(1).max(200),
              category: z.string().min(1).max(120),
              createdAt: z.string().datetime(),
            }).optional(),
            skillIds: z.array(z.string().min(1).max(120)).max(200).optional(),
            orchestrator: z.boolean().optional(),
          })
          // Members get their status from Codebit.
          .parse(args) as Parameters<typeof runtime.createTask>[0],
      );
    case "task.update": {
      const input = z
        .object({
          id,
          patch: z.object({
            title: z.string().min(1).max(150).optional(),
            model: z.string().max(200).optional(),
            effort: z.string().max(50).optional(),
            mode: z.enum(["plan", "execute", "bypass"]).optional(),
            agent: agent.optional(),
            apiPriority: z
              .object({
                codex: z.boolean().optional(),
                claude: z.boolean().optional(),
                antigravity: z.boolean().optional(),
              })
              .optional(),
            archived: z.boolean().optional(),
            images: imageOptions.optional(),
            reviewer: reviewerOptionsSchema.optional(),
            nativeSubagents: z.boolean().optional(),
            orchestrator: z.boolean().optional(),
            skillIds: z
              .array(z.string().min(1).max(120))
              .max(200)
              .nullable()
              .optional(),
          }),
        })
        .parse(args);
      inactive(input.id);
      return runtime.updateTask(input.id, input.patch as Partial<Task>);
    }
    case "task.read": {
      // since/boot: what the interface already has. It then gets only the
      // entries that changed, not the whole conversation on every update.
      const a = z
        .object({
          id,
          since: z.number().int().nonnegative().optional(),
          boot: z.string().max(100).optional(),
        })
        .parse(args);
      const task = runtime.task(a.id);
      const revision = store.revision;
      const changed =
        a.since !== undefined && a.boot === store.boot
          ? store.entriesSince(task.id, a.since)
          : undefined;
      return {
        task,
        entries: changed ?? store.entries(task.id),
        partial: !!changed,
        revision,
        boot: store.boot,
        artifacts: store.artifacts(task.id),
      };
    }
    case "review.list":
      return runtime.reviewHistory(id.parse(args.id));
    case "review.start":
      return runtime.review(id.parse(args.id));
    case "task.send": {
      const a = z
        .object({
          id,
          text: z.string().max(100000),
          attachments: z.array(z.string()).max(10).default([]),
        })
        .parse(args);
      return runtime.send(a.id, a.text, a.attachments);
    }
    case "task.interrupt":
      return runtime.interrupt(id.parse(args.id));
    case "task.approvePlan": {
      const a = z.object({ id, revision: z.string().min(1).max(100) }).parse(args);
      return runtime.approvePlan(a.id, a.revision);
    }
    case "prompt.save":
      return runtime.savePrompt(
        z
          .object({
            id: id.optional(),
            name: z.string().trim().min(1).max(100),
            text: z.string().trim().min(1).max(20000),
            projectId: z.string().max(500),
            mode: z.enum(["plan", "execute", "bypass"]),
          })
          .parse(args),
      );
    case "prompt.delete":
      return runtime.deletePrompt(id.parse(args.id));
    case "quick.start":
      return runtime.startQuick(
        id.parse(args.promptId),
        args.taskId ? id.parse(args.taskId) : undefined,
      );
    case "quick.list":
      return runtime.quickRuns();
    case "quick.respond":
      return runtime.respondQuick(
        id.parse(args.id),
        z
          .object({
            decision: z.enum(["accept", "decline"]).optional(),
            answers: z
              .record(z.string(), z.union([z.string(), z.array(z.string())]))
              .optional(),
          })
          .parse(args.value),
      );
    case "quick.stop":
      return runtime.stopQuick(id.parse(args.id));
    case "quick.dismiss":
      return runtime.dismissQuick(id.parse(args.id));
    case "quick.keep":
      return runtime.keepQuick(id.parse(args.id));
    case "quick.chat":
      return runtime.startQuickChat(
        z
          .object({
            text: z.string().trim().min(1).max(20000),
            agent,
            mode: z.enum(["plan", "execute", "bypass"]),
            projectId: z.string().max(500).optional(),
            after: id.optional(),
          })
          .parse(args),
      );
    case "quick.keepChat":
      return runtime.keepQuickChat(
        id.parse(args.id),
        z
          .array(
            z.object({
              user: z.string().max(20000),
              assistant: z.string().max(400000),
            }),
          )
          .min(1)
          .max(200)
          .parse(args.turns),
      );
    case "task.respond": {
      const a = z
        .object({
          id,
          entryId: id,
          value: z.object({
            decision: z.enum(["accept", "decline"]).optional(),
            answers: z
              .record(z.string(), z.union([z.string(), z.array(z.string())]))
              .optional(),
          }),
        })
        .parse(args);
      return runtime.respond(a.id, a.entryId, a.value);
    }
    case "board.read":
      return runtime.board();
    case "board.start": {
      const a = z
        .object({
          // Empty for a conversation without a project.
          projectId: z.string().max(500),
          agent,
          worktree: z.boolean().optional(),
          text: z.string().min(1).max(100000),
        })
        .parse(args);
      return runtime.startOnBoard(a);
    }
    case "task.board": {
      const a = z.object({ id, on: z.boolean() }).parse(args);
      return runtime.setBoard(a.id, a.on);
    }
    case "task.enqueue": {
      const a = z
        .object({
          id,
          text: z.string().max(100000),
          attachments: z.array(z.string()).max(10).default([]),
        })
        .parse(args);
      return runtime.enqueue(a.id, a.text, a.attachments);
    }
    case "task.queue": {
      const a = z
        .object({
          id,
          items: z
            .array(z.object({ id, text: z.string().max(100000) }))
            .max(100),
        })
        .parse(args);
      return runtime.setQueue(a.id, a.items);
    }
    case "task.sendQueued": {
      const a = z.object({ id, itemId: id }).parse(args);
      return runtime.sendQueued(a.id, a.itemId);
    }
    case "task.commands": {
      const a = z.object({ id, refresh: z.boolean().optional() }).parse(args);
      return runtime.commands(a.id, a.refresh);
    }
    case "task.delete": {
      const a = z.object({ id, folder: z.boolean().optional() }).parse(args);
      inactive(a.id);
      terminals.get(a.id)?.kill();
      terminals.delete(a.id);
      await runtime.deleteTask(a.id, !!a.folder);
      return;
    }
    // Right click on a task in the sidebar; the renderer acts on the choice.
    case "task.menu": {
      const task = runtime.task(id.parse(args.id));
      const busy =
        ["running", "waiting", "queued"].includes(task.status) ||
        !!task.background;
      return await new Promise<string | undefined>((resolve) => {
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
          // A click comes before or right after the menu closes.
          callback: () => setTimeout(() => resolve(undefined), 100),
        });
      });
    }
    case "social.state": {
      const projectId = id.parse(args.projectId);
      return {
        accounts: social.accounts(projectId),
        posts: social.posts(projectId),
        cloudflared: await findCloudflared(),
      };
    }
    case "social.instagram": {
      const a = z
        .object({ projectId: id, token: z.string().min(1).max(4000) })
        .parse(args);
      store.get<Project>("project", a.projectId);
      const account = await social.connectInstagram(a.projectId, a.token);
      runtime.refresh();
      return account;
    }
    case "social.linkedin": {
      const a = z
        .object({ projectId: id, token: z.string().min(1).max(4000) })
        .parse(args);
      store.get<Project>("project", a.projectId);
      const account = await social.connectLinkedIn(a.projectId, a.token);
      runtime.refresh();
      return account;
    }
    case "social.patreon": {
      const projectId = id.parse(args.projectId);
      store.get<Project>("project", projectId);
      const account = await social.connectPatreon(projectId);
      runtime.refresh();
      return account;
    }
    // Fills a test post in the Patreon editor without publishing it.
    case "social.patreonTest": {
      const projectId = id.parse(args.projectId);
      if (!social.account(projectId, "patreon"))
        throw new Error("Entre no Patreon antes de testar.");
      await patreon.publish(
        projectId,
        {
          title: "Teste do Codebit (não publicar)",
          text: "Rascunho criado pelo teste de automação do Codebit.\n\nPode descartar.",
          images: [join(__dirname, "../icon.png")],
          audience: "public",
        },
        { dryRun: true },
      );
      return;
    }
    case "social.renew":
      return social.renew(id.parse(args.id));
    case "social.remove":
      await social.remove(id.parse(args.id));
      runtime.refresh();
      return;
    case "social.deletePost":
      return social.deletePost(id.parse(args.id));
    case "social.openPost": {
      const post = store.get<SocialPost>("post", id.parse(args.id));
      if (
        post.url &&
        (/^https:[/][/](www[.])?(instagram|patreon)[.]com[/]/.test(post.url) ||
          /^https:[/][/](www[.])?linkedin[.]com[/]/.test(post.url))
      )
        await shell.openExternal(post.url);
      return;
    }
    // The project's Discord bot; the servers come from Discord, best effort.
    case "discord.state": {
      const projectId = id.parse(args.projectId);
      const bot = discord.connection(projectId);
      if (!bot) return {};
      try {
        return {
          bot,
          invite: discordInviteUrl(bot.applicationId),
          servers: await discord.servers(bot),
        };
      } catch (e) {
        return {
          bot,
          invite: discordInviteUrl(bot.applicationId),
          error: (e as Error).message,
        };
      }
    }
    case "discord.connect": {
      const a = z
        .object({ projectId: id, token: z.string().min(1).max(500) })
        .parse(args);
      store.get<Project>("project", a.projectId);
      const bot = await discord.connect(a.projectId, a.token);
      runtime.refresh();
      return bot;
    }
    case "discord.check":
      return discord.check(id.parse(args.id));
    case "discord.remove":
      discord.remove(id.parse(args.id));
      runtime.refresh();
      return;
    case "social.installTunnel": {
      const r = await capture(
        "winget",
        [
          "install",
          "--id",
          "Cloudflare.cloudflared",
          "--silent",
          "--accept-source-agreements",
          "--accept-package-agreements",
        ],
        undefined,
        600_000,
      );
      const found = await findCloudflared();
      if (!found)
        throw new Error(
          `O cloudflared não foi instalado: ${(r.stderr || r.stdout).slice(-300)}`,
        );
      return found;
    }
    case "task.handoffSummary":
      return runtime.handoffSummary(id.parse(args.id));
    case "task.cancelHandoff":
      return runtime.cancelHandoff(id.parse(args.id));
    case "task.handoff": {
      const a = z
        .object({ id, agent, summary: z.string().trim().min(1).max(30000) })
        .parse(args);
      return runtime.handoff(a.id, a.agent, a.summary);
    }
    case "attachments.add": {
      const taskId = id.parse(args.id);
      runtime.task(taskId);
      const result = await dialog.showOpenDialog(win, {
        properties: ["openFile", "multiSelections"],
        title: "Anexar arquivos",
      });
      return result.canceled ? [] : runtime.attach(taskId, result.filePaths);
    }
    case "attachments.paste": {
      const a = z
        .object({
          id,
          name: z.string().regex(/^[\w-]{1,80}\.(png|jpe?g|webp|gif)$/i),
          data: z.base64().max(27_000_000),
        })
        .parse(args);
      return runtime.attachData(a.id, a.name, Buffer.from(a.data, "base64"));
    }
    case "local.state": return runtime.local.state();
    case "local.configure": {
      const config = z.object({ context: z.number().int().min(4096).max(131072), gpuLayers: z.number().int().min(0).max(999) }).parse(args);
      runtime.local.configure(config);
      await runtime.auth("local");
      return runtime.local.state();
    }
    case "local.enginePath": {
      const chosen = await dialog.showOpenDialog(win, { properties: ["openFile"], title: "Selecionar llama-server.exe", filters: [{ name: "llama-server", extensions: ["exe"] }] });
      if (!chosen.canceled) runtime.local.configure({ ...runtime.local.state(), enginePath: chosen.filePaths[0] });
      await runtime.auth("local");
      return runtime.local.state();
    }
    case "local.install":
      await runtime.local.installEngine(z.enum(["cpu", "vulkan"]).parse(args.backend));
      await runtime.auth("local");
      return runtime.local.state();
    case "local.import": {
      const chosen = await dialog.showOpenDialog(win, { properties: ["openFile"], title: "Importar modelo GGUF", filters: [{ name: "GGUF", extensions: ["gguf"] }] });
      if (!chosen.canceled) await runtime.local.importModel(chosen.filePaths[0]);
      await runtime.auth("local");
      return runtime.local.state();
    }
    case "local.download": {
      const input = z.object({ url: z.url().max(4000), sha256: z.string().regex(/^[a-f\d]{64}$/i) }).parse(args);
      await runtime.local.downloadModel(input.url, input.sha256);
      await runtime.auth("local");
      return runtime.local.state();
    }
    case "local.remove":
      runtime.local.remove(id.parse(args.id));
      await runtime.auth("local");
      return runtime.local.state();
    case "local.stop": runtime.local.stop(); return runtime.local.state();
    case "local.cancel": runtime.local.cancelDownload(); return runtime.local.state();
    case "settings.save": {
      const settings = settingsSchema.parse(args) as Settings;
      for (const w of settings.workflows) validateWorkflow(w);
      for (const m of settings.mcp)
        if (
          m.transport === "stdio"
            ? !m.command
            : !m.url || !/^https?:\/\//.test(m.url)
        )
          throw new Error("Configure o comando ou URL do servidor MCP.");
      store.saveSettings(settings);
      runtime.refresh();
      return snapshot().settings;
    }
    case "settings.cliPath": {
      const a = agent.parse(args.agent);
      const r = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        title: "Selecionar executável do CLI",
        filters: [{ name: "Executáveis", extensions: ["exe", "cmd", "ps1"] }],
      });
      if (r.canceled) return;
      const s = store.settings();
      s.cliPaths[a] = r.filePaths[0];
      store.saveSettings(s);
      return runtime.detect();
    }
    case "secrets.save": {
      const previous = runtime.secrets!.list().find((s) => s.id === args.id);
      const secret = runtime.secrets!.save(
        z
          .object({
            id: id.optional(),
            name: z.string().trim().min(1).max(100),
            value: z.string().max(32000).optional(),
            description: z.string().max(500).optional(),
          })
          .parse(args),
      );
      if (
        secret.name === "DEEPSEEK_API_KEY" ||
        previous?.name === "DEEPSEEK_API_KEY"
      )
        runtime.deepseekKeyChanged();
      for (const [name, agent] of [
        ["CODEX_API_KEY", "codex"],
        ["CLAUDE_API_KEY", "claude"],
        ["ANTIGRAVITY_API_KEY", "antigravity"],
        ["VENICE_API_KEY", "venice"],
      ] as const)
        if (secret.name === name || previous?.name === name)
          runtime.agentKeyChanged(agent);
      runtime.refresh();
      return secret;
    }
    case "secrets.delete": {
      const previous = runtime.secrets!.list().find((s) => s.id === args.id);
      runtime.secrets!.delete(id.parse(args.id));
      if (previous?.name === "DEEPSEEK_API_KEY") runtime.deepseekKeyChanged();
      if (previous?.name === "CODEX_API_KEY") runtime.agentKeyChanged("codex");
      if (previous?.name === "CLAUDE_API_KEY") runtime.agentKeyChanged("claude");
      if (previous?.name === "ANTIGRAVITY_API_KEY")
        runtime.agentKeyChanged("antigravity");
      if (previous?.name === "VENICE_API_KEY") runtime.agentKeyChanged("venice");
      runtime.refresh();
      return;
    }
    case "settings.key": {
      const value = z.string().max(1000).parse(args.key).trim();
      if (value && !safeStorage.isEncryptionAvailable())
        throw new Error("Armazenamento seguro indisponível.");
      store.setSecret(
        "openai-image",
        value ? safeStorage.encryptString(value).toString("base64") : "",
      );
      runtime.refresh();
      return { saved: !!value };
    }
    case "images.models":
      return runtime.images.models(imageProvider.parse(args.provider), {
        fresh: args.fresh === true,
      });
    case "images.generate": {
      const a = z
        .object({
          id,
          prompt: z.string().min(1).max(32000),
          options: imageOptions.optional(),
        })
        .parse(args);
      return runtime.generate(a.id, a.prompt, a.options);
    }
    case "images.cancel":
      return runtime.images.cancel(id.parse(args.id));
    case "images.export": {
      const a = store.get<Artifact>("artifact", id.parse(args.id));
      const format = a.path.toLowerCase().endsWith(".gif") ? "gif" : "png";
      const r = await dialog.showSaveDialog(win, {
        defaultPath: "imagem-" + a.id.slice(0, 8) + "." + format,
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });
      if (!r.canceled && r.filePath) {
        await copyFile(a.path, r.filePath);
        return r.filePath;
      }
      return null;
    }
    case "workflow.import": {
      const r = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        filters: [{ name: "Workflow API JSON", extensions: ["json"] }],
      });
      if (r.canceled) return null;
      const text = await readFile(r.filePaths[0], "utf8");
      if (text.length > 2000000) throw new Error("Workflow excede 2 MB.");
      const json = JSON.parse(text);
      return {
        id: randomUUID(),
        name: "Meu workflow",
        kind: "generate",
        graph: json.prompt || json,
        bindings: {
          prompt: "6.inputs.text",
          model: "4.inputs.ckpt_name",
          seed: "3.inputs.seed",
          width: "5.inputs.width",
          height: "5.inputs.height",
        },
      };
    }
    case "extensions": {
      const cwd = args.taskId
        ? runtime.task(id.parse(args.taskId)).cwd
        : undefined;
      const [list, native] = await Promise.all([skills(cwd), nativeMcp(cwd)]);
      return { skills: list, nativeMcp: native };
    }
    case "extensions.importClaudeToAgy": {
      const cwd = args.taskId
        ? runtime.task(id.parse(args.taskId)).cwd
        : undefined;
      return runtime.importClaudeToAntigravity(cwd);
    }
    case "skills.list":
      return runtime.skills.list();
    case "skills.sync": {
      const list = runtime.skills.sync();
      runtime.refresh();
      return list;
    }
    case "skills.read":
      return runtime.skills.read(id.parse(args.id));
    case "skills.create": {
      const a = z
        .object({
          name: z.string().trim().min(1).max(120),
          description: z.string().max(1000).optional(),
          group: z.string().max(80).optional(),
          status: z.enum(["library", "testing", "archived"]).optional(),
          body: z.string().max(200000).optional(),
          content: z.string().max(200000).optional(),
          origin: z.string().max(500).optional(),
          note: z.string().max(1000).optional(),
        })
        .parse(args);
      const created = await runtime.skills.create(a);
      runtime.refresh();
      return created;
    }
    case "skills.update": {
      const a = z
        .object({
          id,
          patch: z.object({
            group: z.string().max(80).optional(),
            status: z.enum(["library", "testing", "archived"]).optional(),
            global: z.boolean().optional(),
            projectIds: z.array(z.string().max(500)).max(200).optional(),
            note: z.string().max(1000).optional(),
            content: z.string().max(200000).optional(),
          }),
        })
        .parse(args);
      const updated = await runtime.skills.update(a.id, a.patch);
      runtime.refresh();
      return updated;
    }
    case "skills.delete": {
      await runtime.skills.remove(id.parse(args.id));
      runtime.refresh();
      return;
    }
    case "skills.groupScope": {
      const a = z
        .object({
          group: z.string().trim().min(1).max(80),
          projectId: z.string().max(500).optional(),
          global: z.boolean().optional(),
          enabled: z.boolean(),
        })
        .parse(args);
      const list = runtime.skills.setGroupScope(a.group, a);
      runtime.refresh();
      return list;
    }
    case "skills.importFolder": {
      const selected = await dialog.showOpenDialog(win, {
        properties: ["openDirectory"],
        title: tr("Importar pasta de skill"),
      });
      if (selected.canceled) return [];
      const a = z
        .object({
          group: z.string().max(80).optional(),
          status: z.enum(["library", "testing", "archived"]).optional(),
        })
        .parse(args ?? {});
      const imported = await runtime.skills.importFromPath(
        selected.filePaths[0],
        { ...a, origin: selected.filePaths[0] },
      );
      runtime.refresh();
      return imported;
    }
    case "skills.importPath": {
      const a = z
        .object({
          path: z.string().min(1).max(2000),
          group: z.string().max(80).optional(),
          status: z.enum(["library", "testing", "archived"]).optional(),
        })
        .parse(args);
      const imported = await runtime.skills.importFromPath(a.path, {
        group: a.group,
        status: a.status ?? "library",
        origin: a.path,
      });
      runtime.refresh();
      return imported;
    }
    case "skills.openFolder":
      return shell.openPath(runtime.skills.root);
    case "skillTest.propose": {
      const a = z
        .object({
          skillId: id,
          proposerAgent: agent,
          proposerModel: z.string().max(200).optional(),
          proposerEffort: z.string().max(50).optional(),
          projectId: z.string().max(500).optional(),
        })
        .parse(args);
      return runtime.proposeSkillTest(a);
    }
    case "skillTest.start": {
      const a = z
        .object({
          skillId: id,
          prompt: z.string().trim().min(1).max(40000),
          scenarioKind: z.enum(["main", "edge", "custom"]).optional(),
          agent,
          model: z.string().max(200).optional(),
          effort: z.string().max(50).optional(),
          mode: z.enum(["plan", "execute", "bypass"]).optional(),
          projectId: z.string().max(500).optional(),
        })
        .parse(args);
      return runtime.startSkillTest(a);
    }
    case "skillTest.read":
      return runtime.readSkillTest(id.parse(args.id));
    case "skillTest.extract": {
      const a = z
        .object({
          testId: id,
          focus: z.string().trim().min(1).max(4000),
          proposerAgent: agent,
          proposerModel: z.string().max(200).optional(),
          proposerEffort: z.string().max(50).optional(),
        })
        .parse(args);
      return runtime.extractSkillDraft(a);
    }
    case "skillTest.decide": {
      const a = z
        .object({
          id,
          outcome: z.enum(["approved", "extracted", "rejected"]),
          note: z.string().max(1000).optional(),
          archiveOriginal: z.boolean().optional(),
          extracted: z
            .object({
              name: z.string().trim().min(1).max(120),
              description: z.string().max(1000).optional(),
              group: z.string().max(80).optional(),
              content: z.string().min(1).max(200000),
            })
            .optional(),
        })
        .parse(args);
      return runtime.decideSkillTest(a);
    }
    case "skillTest.delete":
      return runtime.deleteSkillTest(id.parse(args.id));
    case "workspace.files":
      return files(
        runtime.task(id.parse(args.id)).cwd,
        z
          .string()
          .max(2000)
          .parse(args.path || ""),
      );
    case "workspace.read":
      return fileContent(
        runtime.task(id.parse(args.id)).cwd,
        z.string().max(2000).parse(args.path),
      );
    case "workspace.changes":
      return changes(runtime.task(id.parse(args.id)).cwd);
    case "terminal.open": {
      const taskId = id.parse(args.id);
      const t = runtime.task(taskId);
      if (!runtime.trusted(t))
        throw new Error("Confie no projeto antes de abrir o terminal.");
      if (terminals.has(taskId))
        return { buffer: terminalBuffers.get(taskId) || "" };
      const pty = await import("node-pty");
      const command =
        process.platform === "win32"
          ? join(
              process.env.SystemRoot || "C:\\Windows",
              "System32",
              "WindowsPowerShell",
              "v1.0",
              "powershell.exe",
            )
          : process.env.SHELL || "/bin/bash";
      const term = pty.spawn(command, [], {
        name: "xterm-256color",
        cols: 100,
        rows: 24,
        cwd: t.cwd,
        // The user's secrets are there too, as in the agents' sessions.
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              (p): p is [string, string] => typeof p[1] === "string",
            ),
          ),
          ...runtime.secrets?.env(),
        },
      });
      terminals.set(taskId, term);
      terminalBuffers.set(taskId, "");
      term.onData((data) => {
        terminalBuffers.set(
          taskId,
          ((terminalBuffers.get(taskId) || "") + data).slice(-1000000),
        );
        emit({ type: "terminal", taskId, data });
      });
      term.onExit(() => {
        terminals.delete(taskId);
        emit({
          type: "terminal",
          taskId,
          data: "\r\n[Terminal encerrado]\r\n",
        });
      });
      return { buffer: "" };
    }
    case "terminal.write": {
      const a = z.object({ id, data: z.string().max(64000) }).parse(args);
      terminals.get(a.id)?.write(a.data);
      return;
    }
    case "terminal.resize": {
      const a = z
        .object({
          id,
          cols: z.number().int().min(2).max(500),
          rows: z.number().int().min(2).max(300),
        })
        .parse(args);
      terminals.get(a.id)?.resize(a.cols, a.rows);
      return;
    }
    case "terminal.close":
      terminals.get(id.parse(args.id))?.kill();
      return;
    case "external.open": {
      const url = z.url().parse(args.url);
      if (!/^https?:\/\//.test(url)) throw new Error("Link não permitido.");
      return shell.openExternal(url);
    }
    case "source.reload":
      return source?.reloadInterface();
    case "source.restart":
      return source?.restart();
    case "source.cancel":
      return source?.cancel();
    case "source.build":
      return source?.build();
    case "update.check":
      return updater.check();
    case "update.apply":
      return updater.apply();
    case "update.cancel":
      return updater.cancel();
    case "settings.updateFolder": {
      const r = await dialog.showOpenDialog(win, {
        properties: ["openDirectory"],
        title: "Pasta com as versões do Codebit",
      });
      if (r.canceled) return updater.state;
      store.saveSettings({ ...store.settings(), updateFolder: r.filePaths[0] });
      return updater.check();
    }
    case "folder.open":
      return shell.openPath(runtime.task(id.parse(args.id)).cwd);
    // Where a chat link leads: null when nothing matches (quiet checks of
    // names in inline code), or the file with its kind.
    case "file.resolve": {
      const raw = z.string().min(1).max(4000).parse(args.path);
      const found = await resolveMention(pathBase(args), raw);
      if (!found && !args.quiet) await locate(pathBase(args), raw);
      return found ?? null;
    }
    case "file.open": {
      const found = await locate(
        pathBase(args),
        z.string().max(4000).parse(args.path),
      );
      return openMentioned(found.path);
    }
    case "file.reveal": {
      const found = await locate(
        pathBase(args),
        z.string().max(4000).parse(args.path),
      );
      return shell.showItemInFolder(found.path);
    }
    case "markdown.read": {
      const raw = z.string().min(1).max(4000).parse(args.path);
      const base = args.id || args.cwd ? pathBase(args) : undefined;
      return readMarkdownFile(raw, base);
    }
    case "markdown.pending": {
      const next = pendingMarkdown ?? null;
      pendingMarkdown = undefined;
      return next;
    }
    case "markdown.pick": {
      const selected = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        title: tr("Abrir arquivo Markdown"),
        filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdx"] }],
      });
      return selected.canceled ? null : selected.filePaths[0];
    }
    case "markdown.association":
      return markdownAssociationStatus();
    case "markdown.associate": {
      const iconPath = join(app.getAppPath(), "build", "icon.ico");
      return registerMarkdownAssociation({
        execPath: process.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
        portableExe: process.env.PORTABLE_EXECUTABLE_FILE,
        iconPath: existsSync(iconPath) ? iconPath : undefined,
      });
    }
    case "markdown.unassociate":
      return unregisterMarkdownAssociation();
    case "image.read": {
      const raw = z.string().min(1).max(4000).parse(args.path);
      const base = args.id || args.cwd ? pathBase(args) : undefined;
      return readImageDocument(raw, base);
    }
    case "image.pending": {
      const next = pendingImage ?? null;
      pendingImage = undefined;
      return next;
    }
    case "image.pick": {
      const selected = await dialog.showOpenDialog(win, {
        properties: ["openFile"],
        title: tr("Abrir imagem"),
        filters: [
          {
            name: tr("Imagens"),
            extensions: [
              "png",
              "jpg",
              "jpeg",
              "webp",
              "gif",
              "bmp",
              "svg",
              "ico",
              "avif",
            ],
          },
        ],
      });
      return selected.canceled ? null : selected.filePaths[0];
    }
    case "image.copy": {
      const raw = z.string().min(1).max(4000).parse(args.path);
      const doc = await readImageDocument(raw);
      const img = nativeImage.createFromPath(doc.path);
      if (img.isEmpty())
        throw new Error(
          "Este formato não pôde ser copiado como imagem; use Copiar caminho.",
        );
      const png = img.toPNG();
      await clipboard.write([
        new ElectronClipboardItem({
          "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }),
        }),
      ]);
      return true;
    }
    case "image.association":
      return imageAssociationStatus();
    case "image.associate": {
      const iconPath = join(app.getAppPath(), "build", "icon.ico");
      return registerImageAssociation({
        execPath: process.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
        portableExe: process.env.PORTABLE_EXECUTABLE_FILE,
        iconPath: existsSync(iconPath) ? iconPath : undefined,
      });
    }
    case "image.unassociate":
      return unregisterImageAssociation();
    // Right click on a chat link: a native menu, since links have no address
    // the window could show or copy.
    case "link.menu": {
      const target = z.string().min(1).max(4000).parse(args.target);
      const found = args.local
        ? await resolveMention(pathBase(args), target)
        : undefined;
      const fail = (e: Error) =>
        dialog.showErrorBox(tr("Não foi possível abrir"), e.message);
      const missing = args.local && !found;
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
                      click: () => emit({ type: "open-markdown", path }),
                    },
                  ]
                : found?.kind === "file" && isImageFile(path)
                  ? [
                      {
                        label: tr("Abrir no Codebit"),
                        click: () => emit({ type: "open-image", path }),
                      },
                    ]
                  : []),
              {
                label:
                  found?.kind === "dir"
                    ? tr("Abrir a pasta")
                    : tr("Abrir no app padrão"),
                enabled: !runnable.test(path),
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
      return;
    }
    case "window.minimize":
      win.minimize();
      return;
    case "window.maximize":
      win.isMaximized() ? win.unmaximize() : win.maximize();
      return;
    case "window.close":
      win.close();
      return;
    default:
      throw new Error("Operação desconhecida.");
  }
}
// A build started by the updater waits for the old one to close first, or
// the single-instance lock would send it straight back.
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
    runtime.secrets = new SecretVault(store, {
      encrypt: (value) => {
        if (!safeStorage.isEncryptionAvailable())
          throw new Error(
            "O armazenamento seguro do Windows não está disponível.",
          );
        return safeStorage.encryptString(value).toString("base64");
      },
      decrypt: (value) =>
        safeStorage.decryptString(Buffer.from(value, "base64")),
    });
    social = new SocialService({
      store,
      encrypt: (value) => {
        if (!safeStorage.isEncryptionAvailable())
          throw new Error(
            "O armazenamento seguro do Windows não está disponível.",
          );
        return safeStorage.encryptString(value).toString("base64");
      },
      decrypt: (value) =>
        safeStorage.decryptString(Buffer.from(value, "base64")),
      prepareImage: prepareInstagramImage,
      host: async (paths) => {
        // Tests serve the files locally, to a fake Instagram.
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
      encrypt: (value) => {
        if (!safeStorage.isEncryptionAvailable())
          throw new Error(
            "O armazenamento seguro do Windows não está disponível.",
          );
        return safeStorage.encryptString(value).toString("base64");
      },
      decrypt: (value) =>
        safeStorage.decryptString(Buffer.from(value, "base64")),
    });
    runtime.discord = discord;
    // Instagram tokens are renewed weekly, well before their 60 days.
    const renew = () =>
      void social
        .renewDue()
        .then((changed) => changed && runtime.refresh())
        .catch(() => {});
    renew();
    setInterval(renew, 6 * 3600 * 1000).unref();
    updater = new Updater(appVersion, {
      // The portable build knows the folder it was opened from.
      folder: () =>
        store.settings().updateFolder || process.env.PORTABLE_EXECUTABLE_DIR,
      busy: () => runtime.busy(),
      launch: (path, args) =>
        spawn(path, args, { detached: true, stdio: "ignore" }).unref(),
      quit: () => app.quit(),
      changed: () => emit({ type: "refresh" }),
    });
    if (process.platform === "win32") {
      app.setAppUserModelId(appId);
      // Windows drops notifications from apps it does not know; the portable
      // build has no installer, so it registers its own name and icon for the
      // user. The icon is copied out of the build, whose folder is temporary.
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
              await mentionedImage(
                decodeURIComponent(url.pathname.slice(1)),
                url.searchParams.get("path") ?? "",
                url.searchParams.get("base") ?? undefined,
              ),
            ).toString(),
          );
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
      return handle(z.string().parse(method), args);
    });
    // A reload or crashed renderer must never leave an invisible microphone.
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
    // A CLI updated in a terminal, or a new Codebit build, is picked up when
    // the user comes back.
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
    // Opened from the project folder (npm start or the desktop shortcut):
    // builds itself when src changes. Tests opt in with CODEBIT_SOURCE_ROOT.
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
  for (const t of terminals.values()) t.kill();
  voice?.stop();
  runtime?.close();
  bridge?.close();
  store?.close();
});
