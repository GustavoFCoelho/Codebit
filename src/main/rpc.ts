import { existsSync } from "node:fs";
import { copyFile, readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./store";
import type { Runtime } from "./runtime";
import type { SocialService } from "./social";
import type { DiscordService } from "./discord";
import { discordInviteUrl } from "./discord";
import type { BrowserService } from "./browser";
import type { StudioService } from "./studio";
import type { ColabService } from "./colab";
import type { MobileBridge } from "./mobile-bridge";
import { collectMachineTelemetry, readVmProtection } from "./telemetry";
import type { VoiceController } from "./voice";
import type { Updater } from "./updater";
import type { SourceMode } from "./source";
import type { Patreon } from "./patreon";
import { reviewerOptionsSchema } from "./reviewer";
import { files, fileContent, changes } from "./workspace";
import { skills, nativeMcp } from "./extensions";
import { validateWorkflow } from "./images";
import { mentionedPath, resolveMention } from "./mentions";
import {
  isMarkdownFile,
  markdownAssociationStatus,
  readMarkdownFile,
} from "./markdown";
import {
  imageAssociationStatus,
  isImageFile,
  readImageDocument,
} from "./image-viewer";
import {
  isMediaFile,
  listMediaDirectory,
  readMediaDocument,
  resolveMediaAssetPath,
} from "./media-viewer";
import { findCloudflared } from "./tunnel";
import { capture } from "./process";
import {
  browseDirectory,
  detectGpuSummary,
  type CryptoBox,
} from "./platform";
import { appVersion } from "../shared/types";
import { translate } from "../shared/i18n";
import type {
  AppEvent,
  Artifact,
  Project,
  RemoteServerInfo,
  Settings,
  SocialPost,
  Task,
} from "../shared/types";

export const rpcMethods = new Set([
  "local.state",
  "local.configure",
  "local.enginePath",
  "local.install",
  "local.import",
  "local.download",
  "local.remove",
  "local.stop",
  "local.cancel",
  "voice.state",
  "voice.probe",
  "voice.configure",
  "voice.enable",
  "voice.pause",
  "voice.stop",
  "voice.discard",
  "voice.confirm",
  "snapshot",
  "detect",
  "auth",
  "agent.quota",
  "server.info",
  "server.telemetry",
  "server.stopRemote",
  "server.prepareShutdown",
  "server.gitUpdate",
  "colab.state",
  "colab.refresh",
  "colab.config.save",
  "colab.auth.start",
  "colab.auth.complete",
  "colab.auth.cancel",
  "colab.startVm",
  "colab.restartService",
  "colab.attachVm",
  "colab.stopVm",
  "colab.exportMobileBundle",
  "colab.rclone.test",
  "colab.rclone.authorize",
  "colab.rclone.cancel",
  "colab.assets.paths",
  "colab.assets.push",
  "colab.assets.pull",
  "colab.assets.cancel",
  "mobile.info",
  "mobile.toggle",
  "workspace.browse",
  "project.add",
  "project.create",
  "project.deliveries",
  "project.trust",
  "project.hide",
  "project.delete",
  "project.menu",
  "project.folder",
  "task.create",
  "task.update",
  "task.delete",
  "task.cleanScratch",
  "social.state",
  "social.instagram",
  "social.linkedin",
  "social.patreon",
  "social.renew",
  "social.patreonTest",
  "social.remove",
  "social.deletePost",
  "social.openPost",
  "social.installTunnel",
  "discord.state",
  "discord.connect",
  "discord.check",
  "discord.remove",
  "task.menu",
  "task.read",
  "task.send",
  "task.interrupt",
  "task.respond",
  "task.approvePlan",
  "review.list",
  "review.start",
  "task.commands",
  "task.enqueue",
  "task.board",
  "board.read",
  "board.start",
  "prompt.save",
  "prompt.delete",
  "quick.start",
  "quick.list",
  "quick.respond",
  "quick.stop",
  "quick.dismiss",
  "quick.keep",
  "quick.chat",
  "quick.keepChat",
  "secrets.save",
  "secrets.delete",
  "task.queue",
  "task.sendQueued",
  "task.handoffSummary",
  "task.cancelHandoff",
  "task.handoff",
  "attachments.add",
  "attachments.paste",
  "settings.save",
  "settings.cliPath",
  "settings.key",
  "images.models",
  "images.generate",
  "images.cancel",
  "images.export",
  "workflow.import",
  "extensions",
  "extensions.importClaudeToAgy",
  "skills.list",
  "skills.sync",
  "skills.read",
  "skills.create",
  "skills.update",
  "skills.delete",
  "skills.groupScope",
  "skills.importFolder",
  "skills.importPath",
  "skills.openFolder",
  "skillTest.propose",
  "skillTest.start",
  "skillTest.read",
  "skillTest.extract",
  "skillTest.decide",
  "skillTest.delete",
  "workspace.files",
  "workspace.read",
  "workspace.changes",
  "terminal.open",
  "terminal.write",
  "terminal.resize",
  "terminal.close",
  "external.open",
  "folder.open",
  "source.reload",
  "source.restart",
  "source.cancel",
  "source.build",
  "update.check",
  "update.apply",
  "update.cancel",
  "settings.updateFolder",
  "file.open",
  "file.resolve",
  "file.reveal",
  "markdown.read",
  "markdown.pending",
  "markdown.pick",
  "markdown.association",
  "markdown.associate",
  "markdown.unassociate",
  "image.read",
  "image.pending",
  "image.pick",
  "image.copy",
  "image.association",
  "image.associate",
  "image.unassociate",
  "media.read",
  "media.list",
  "media.pick",
  "link.menu",
  "window.minimize",
  "window.maximize",
  "window.close",
  "browser.state",
  "browser.start",
  "browser.stop",
  "browser.goto",
  "browser.back",
  "browser.forward",
  "browser.reload",
  "browser.manual",
  "browser.input",
  "browser.screenshot",
  "browser.newTab",
  "browser.selectTab",
  "browser.closeTab",
  "browser.stream",
  "studio.state",
  "studio.importWorkspace",
  "studio.config.import",
  "studio.account.test",
  "studio.account.remove",
  "studio.channel.save",
  "studio.channel.delete",
  "studio.series.save",
  "studio.series.delete",
  "studio.bible.save",
  "studio.cast.approve",
  "studio.cast.remove",
  "studio.episode.create",
  "studio.episode.update",
  "studio.episode.delete",
  "studio.episode.files",
  "studio.episode.openChat",
  "studio.episode.startPilot",
  "studio.episode.stopPilot",
  "studio.episode.publish",
  "studio.radar.add",
  "studio.radar.update",
  "studio.radar.remove",
  "studio.radar.search",
  "studio.radar.convert",
]);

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
  gamingBenchPrompts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        category: z.enum(["frontier", "mid", "economic"]),
        name: z.string().trim().min(1).max(120),
        prompt: z.string().trim().min(1).max(20000),
      }),
    )
    .max(200)
    .optional(),
});

// Opening these from a link an agent wrote would run a program.
export const runnablePattern =
  /\.(exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|py|pyw|pyz|rb|pl|sh|bash|msi|msp|msix|appx|appxbundle|scr|pif|lnk|url|website|hta|cpl|reg|jar|appref-ms|application|gadget|msc|inf|scf|chm|hlp|settingcontent-ms|library-ms|search-ms|theme|themepack|diagcab|docm|dotm|xlsm|xltm|xlam|pptm|potm|ppam)$/i;

export interface DesktopHooks {
  pickDirectory(title: string): Promise<string | null>;
  pickFiles(
    title: string,
    opts?: {
      multi?: boolean;
      filters?: { name: string; extensions: string[] }[];
    },
  ): Promise<string[]>;
  saveFile(
    defaultPath: string,
    filters: { name: string; extensions: string[] }[],
  ): Promise<string | null>;
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
  openExternal(url: string): Promise<void>;
  projectMenu(tr: (s: string) => string): Promise<string | undefined>;
  taskMenu(
    task: Task,
    busy: boolean,
    tr: (s: string) => string,
  ): Promise<string | undefined>;
  linkMenu(args: {
    target: string;
    local?: boolean;
    found?: { path: string; kind: "file" | "dir" };
    tr: (s: string) => string;
    openMentioned: (path: string) => Promise<void>;
    emit: (event: AppEvent) => void;
  }): Promise<void>;
  copyImage(path: string): Promise<boolean>;
  pendingMarkdown(): string | null;
  pendingImage(): string | null;
  associateMarkdown(): Promise<any>;
  unassociateMarkdown(): Promise<any>;
  associateImage(): Promise<any>;
  unassociateImage(): Promise<any>;
  windowMinimize(): void;
  windowMaximize(): void;
  windowClose(): void;
}

export interface RpcContext {
  mode: "desktop" | "headless";
  startedAt: number;
  store: Store;
  runtime: Runtime;
  social?: SocialService;
  discord?: DiscordService;
  browser?: BrowserService;
  studio?: StudioService;
  colab?: ColabService;
  mobileBridge?: () => MobileBridge | undefined;
  patreon?: Patreon;
  voice?: VoiceController;
  updater?: Updater;
  source?: () => SourceMode | undefined;
  crypto: CryptoBox;
  iconPath?: string;
  emit: (event: AppEvent) => void;
  stopRemote?: () => Promise<{ stopping: boolean; message: string }>;
  desktop?: DesktopHooks;
}

const FIELD_LABELS: Record<string, string> = {
  id: "identificador",
  projectId: "projeto",
  taskId: "tarefa",
  seriesId: "série",
  channelId: "canal",
  episodeId: "episódio",
  title: "título",
  name: "nome",
  text: "mensagem",
  prompt: "prompt",
  agent: "agente",
  mode: "modo",
  model: "modelo",
  effort: "esforço",
  status: "status",
  path: "caminho",
  url: "URL",
  data: "arquivo",
  stage: "etapa",
  token: "token",
  value: "valor",
};

function formatZodError(err: z.ZodError): string {
  const issue = err.issues[0];
  if (!issue) return "Dados inválidos na solicitação.";
  const rawField = issue.path.map(String).filter((p) => p !== "patch").pop();
  const field = rawField ? (FIELD_LABELS[rawField] ?? rawField) : "";
  const atField = field ? ` em "${field}"` : "";
  // Preserve explicit pt-BR custom messages from schema refinements/regexes.
  if (
    issue.message &&
    !/^(Invalid|Too small|Too big|Required|Expected|Unrecognized)/i.test(
      issue.message,
    )
  ) {
    return issue.message;
  }
  switch (issue.code) {
    case "invalid_type":
      return field
        ? `Campo "${field}" obrigatório ou com tipo inválido.`
        : "Tipo de dado inválido na solicitação.";
    case "too_small":
      if ((issue as any).minimum === 1 && (issue as any).origin === "string") {
        return field
          ? `O campo "${field}" não pode ficar vazio.`
          : "Campo obrigatório vazio.";
      }
      return `Valor abaixo do mínimo permitido${atField}.`;
    case "too_big":
      return `Valor acima do limite permitido${atField}.`;
    case "invalid_value":
      return `Opção inválida${atField}.`;
    case "invalid_format":
      return `Formato inválido${atField}.`;
    default:
      return `Dados inválidos${atField}.`;
  }
}

export function createRpcHandler(ctx: RpcContext) {
  const { store, runtime, emit } = ctx;
  const terminals = new Map<string, import("node-pty").IPty>();
  const terminalBuffers = new Map<string, string>();
  const tr = (text: string) => translate(store.settings().language, text);

  function snapshot() {
    const src = ctx.source?.();
    return {
      ...store.snapshot(),
      agents: runtime.agents,
      skills: runtime.skills.list(),
      skillTests: runtime.skillTests(),
      update: ctx.updater?.state,
      source: src && { ...src.state, root: src.root },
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

  const pathBase = (args: any) =>
    args.id
      ? runtime.task(id.parse(args.id)).cwd
      : args.cwd
        ? z.string().min(1).max(1000).parse(args.cwd)
        : process.cwd();

  async function locate(base: string, raw: string) {
    const found = await resolveMention(base, raw);
    if (!found)
      throw new Error(
        `Arquivo não encontrado: ${raw}. Ele pode ter sido movido, apagado ou ainda não ter sido criado.`,
      );
    return found;
  }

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

  async function openMentioned(path: string) {
    if (runnablePattern.test(path))
      throw new Error(
        "Por segurança, programas e scripts não abrem pelo chat. Clique com o botão direito no link e use Mostrar na pasta.",
      );
    if (!existsSync(path)) throw new Error(`Arquivo não encontrado: ${path}`);
    if (!ctx.desktop)
      throw new Error(
        "Abrir arquivos no app padrão só está disponível no Codebit Desktop local.",
      );
    const error = await ctx.desktop.openPath(path);
    if (error) throw new Error(error);
  }

  function inactive(taskId: string) {
    const task = runtime.task(taskId);
    if (
      ["running", "queued", "waiting"].includes(task.status) ||
      task.background
    )
      throw new Error("Encerre a execução antes de alterar esta tarefa.");
    return task;
  }

  const emptyVoiceState = {
    phase: "off" as const,
    enabled: false,
    options: store.settings().voice ?? {
      wakePhrase: "codebit",
      recognizerId: "",
      announcements: true,
    },
  };

  // Last moment an agent was acting. Sampled so a turn that starts and ends
  // between two polls of the VM watchdog still pushes its idle clock.
  let lastWorkAt = ctx.startedAt;
  const sampleWork = () => {
    const activity = runtime.activity();
    if (activity.working > 0) lastWorkAt = Date.now();
    return activity;
  };
  const workTimer =
    ctx.mode === "headless"
      ? setInterval(() => {
          try {
            sampleWork();
          } catch {
            /* The next sample tries again. */
          }
        }, 5000)
      : undefined;
  workTimer?.unref();

  async function serverInfo(): Promise<RemoteServerInfo> {
    const tasks = store.snapshot().tasks;
    const activeTasks = tasks.filter(
      (t) => ["running", "waiting", "queued"].includes(t.status) || !!t.background,
    ).length;
    // A failure here fails the call: the VM watchdog reads "unknown", which
    // keeps the VM on, instead of a made-up "nobody is working".
    const activity = sampleWork();
    const workspaceDir =
      process.env.CODEBIT_WORKSPACE_DIR ||
      (existsSync("/content/workspace") ? "/content/workspace" : homedir());
    return {
      mode: ctx.mode,
      version: appVersion,
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      cwd: process.cwd(),
      home: homedir(),
      workspaceDir,
      projectsDir: runtime.projectsDir(),
      gpu: await detectGpuSummary(),
      uptimeSec: Math.max(0, Math.floor((Date.now() - ctx.startedAt) / 1000)),
      activeTasks,
      workingTasks: activity.working,
      waitingTasks: activity.waiting,
      lastWorkAt,
      vmProtection: readVmProtection(),
      canStopRemote: !!ctx.stopRemote,
    };
  }

  async function handle(method: string, args: any = {}): Promise<any> {
    try {
      return await dispatch(method, args);
    } catch (err) {
      if (err instanceof z.ZodError) {
        throw new Error(formatZodError(err));
      }
      throw err;
    }
  }

  async function dispatch(method: string, args: any = {}): Promise<any> {
    switch (method) {
      case "server.info":
        return serverInfo();
      case "server.telemetry": {
        const tasks = store.snapshot().tasks;
        const activeTasks = tasks.filter(
          (t) =>
            ["running", "waiting", "queued"].includes(t.status) ||
            !!t.background,
        ).length;
        return collectMachineTelemetry({
          startedAt: ctx.startedAt,
          activeTasks,
        });
      }
      case "server.prepareShutdown": {
        // Runs agents on their own: only the cloud server, never the Desktop.
        if (ctx.mode !== "headless")
          throw new Error("Disponível apenas no servidor da nuvem.");
        const a = z
          .object({
            maxSec: z.number().min(1).max(1800).optional(),
            agentSec: z.number().min(0.05).max(1200).optional(),
          })
          .parse(args ?? {});
        return {
          git: await runtime.saveGitWork({
            maxMs: a.maxSec === undefined ? undefined : a.maxSec * 1000,
            agentMs: a.agentSec === undefined ? undefined : a.agentSec * 1000,
          }),
        };
      }
      case "server.stopRemote":
        if (!ctx.stopRemote)
          throw new Error(
            "Desligamento remoto não está configurado neste servidor.",
          );
        return ctx.stopRemote();
      case "server.gitUpdate": {
        const appDir =
          process.env.CODEBIT_APP_DIR ||
          (existsSync("/content/codebit/.git") ? "/content/codebit" : process.cwd());
        if (!existsSync(join(appDir, ".git"))) {
          throw new Error(
            "Este servidor não está rodando a partir de um repositório Git.",
          );
        }
        const branch = (process.env.CODEBIT_BRANCH || "main").trim();
        const fetchRes = await capture(
          "git",
          ["-C", appDir, "fetch", "--depth", "1", "origin", branch],
          appDir,
          60_000,
        );
        if (fetchRes.code !== 0) {
          throw new Error(
            fetchRes.stderr.trim() || "Falha ao buscar atualizações no Git.",
          );
        }
        const resetRes = await capture(
          "git",
          ["-C", appDir, "reset", "--hard", `origin/${branch}`],
          appDir,
          30_000,
        );
        if (resetRes.code !== 0) {
          throw new Error(
            resetRes.stderr.trim() || "Falha ao aplicar atualização do Git.",
          );
        }
        const shaRes = await capture(
          "git",
          ["-C", appDir, "rev-parse", "--short=7", "HEAD"],
          appDir,
          10_000,
        );
        const buildRes = await capture(
          process.execPath,
          [join(appDir, "scripts", "build.mjs")],
          appDir,
          180_000,
        );
        if (buildRes.code !== 0) {
          throw new Error(
            buildRes.stderr.trim() ||
              buildRes.stdout.trim() ||
              "Código atualizado do Git, mas o build falhou.",
          );
        }
        return {
          updated: true,
          commit: shaRes.stdout.trim(),
          branch,
        };
      }
      case "colab.state":
        if (!ctx.colab) {
          return {
            cliInstalled: false,
            authenticated: false,
            booting: false,
            bootLog: [],
            sessions: [],
            config: {
              gpu: "G4",
              highMem: false,
              fallbackGpu: true,
              repo: "https://github.com/GustavoFCoelho/Codebit.git",
              branch: "main",
              tsHostname: "codebit-colab",
              idleMinutes: 60,
              hasVaultPassphrase: false,
              hasTsAuthKey: false,
              hasGithubToken: false,
              hasRcloneConf: false,
            },
          };
        }
        return ctx.colab.readyState();
      case "colab.refresh":
        if (!ctx.colab)
          throw new Error(
            "Controle direto da VM Colab só está disponível no host Desktop ou Ponte Mobile.",
          );
        return ctx.colab.refresh();
      case "colab.config.save": {
        if (!ctx.colab)
          throw new Error(
            "Controle direto da VM Colab só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z
          .object({
            gpu: z.enum(["G4", "L4", "A100", "T4", "H100", "CPU"]).optional(),
            highMem: z.boolean().optional(),
            fallbackGpu: z.boolean().optional(),
            repo: z.string().max(1000).optional(),
            branch: z.string().max(200).optional(),
            tsHostname: z.string().max(120).optional(),
            idleMinutes: z.number().int().min(0).max(240).optional(),
            vaultPassphrase: z.string().max(4000).optional(),
            tsAuthKey: z.string().max(4000).optional(),
            githubToken: z.string().max(4000).optional(),
            rcloneConf: z.string().max(30000).optional(),
            clearVaultPassphrase: z.boolean().optional(),
            clearTsAuthKey: z.boolean().optional(),
            clearGithubToken: z.boolean().optional(),
            clearRcloneConf: z.boolean().optional(),
          })
          .parse(args);
        return ctx.colab.saveConfig(a);
      }
      case "colab.auth.start": {
        if (!ctx.colab)
          throw new Error(
            "Autenticação do google-colab-cli só está disponível no host Desktop ou Ponte Mobile.",
          );
        const res = await ctx.colab.startAuth();
        if (res.url && ctx.desktop) {
          void ctx.desktop.openExternal(res.url).catch(() => {});
        }
        return res;
      }
      case "colab.auth.complete": {
        if (!ctx.colab)
          throw new Error(
            "Autenticação do google-colab-cli só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z.object({ code: z.string().trim().min(1).max(2000) }).parse(args);
        return ctx.colab.completeAuth(a.code);
      }
      case "colab.auth.cancel":
        if (!ctx.colab) return null;
        return ctx.colab.cancelAuth();
      case "colab.startVm": {
        if (!ctx.colab)
          throw new Error(
            "Ligar VM Colab direto do app só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z
          .object({
            gpu: z.enum(["G4", "L4", "A100", "T4", "H100", "CPU"]).optional(),
            highMem: z.boolean().optional(),
            fallbackGpu: z.boolean().optional(),
            sessionName: z.string().trim().min(1).max(64).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.startVm(a);
      }
      case "colab.restartService": {
        if (!ctx.colab)
          throw new Error(
            "Reiniciar serviço na VM Colab só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z
          .object({
            sessionName: z.string().trim().min(1).max(64).optional(),
            endpoint: z.string().trim().min(1).max(128).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.restartService(a.sessionName, a.endpoint);
      }
      case "colab.attachVm": {
        if (!ctx.colab)
          throw new Error(
            "Conectar a uma VM Colab ativa só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z
          .object({
            sessionName: z.string().trim().min(1).max(64).optional(),
            endpoint: z.string().trim().min(1).max(128).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.attachVm(a.sessionName, a.endpoint);
      }
      case "colab.stopVm": {
        if (!ctx.colab)
          throw new Error(
            "Encerrar VM Colab via CLI só está disponível no host Desktop ou Ponte Mobile.",
          );
        const a = z
          .object({
            sessionName: z.string().trim().min(1).max(64).optional(),
            endpoint: z.string().trim().min(1).max(128).optional(),
            selfStopping: z.boolean().optional(),
          })
          .parse(args ?? {});
        return ctx.colab.stopVm(a.sessionName, a.endpoint, {
          selfStopping: a.selfStopping,
        });
      }
      case "colab.exportMobileBundle": {
        if (!ctx.colab)
          throw new Error(
            "Exportação de QR autônomo só está disponível no Codebit Desktop.",
          );
        return ctx.colab.exportMobileBundle();
      }
      case "colab.rclone.test": {
        if (!ctx.colab)
          throw new Error(
            "Teste do Google Drive (rclone) só está disponível no Codebit Desktop.",
          );
        const a = z
          .object({ rcloneConf: z.string().max(16_384).optional() })
          .parse(args ?? {});
        return ctx.colab.testRclone(a.rcloneConf);
      }
      case "colab.rclone.authorize": {
        if (!ctx.colab)
          throw new Error(
            "Autorização do Google Drive (rclone) só está disponível no Codebit Desktop.",
          );
        const a = z
          .object({
            clientId: z.string().trim().max(256).optional(),
            clientSecret: z.string().trim().max(256).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.authorizeRclone(a);
      }
      case "colab.rclone.cancel": {
        ctx.colab?.cancelRcloneAuthorize();
        return { ok: true };
      }
      case "colab.assets.paths": {
        if (!ctx.colab)
          throw new Error(
            "Sincronização de assets com o Drive só está disponível no Codebit Desktop.",
          );
        return ctx.colab.detectLocalAssetPaths();
      }
      case "colab.assets.push": {
        if (!ctx.colab)
          throw new Error(
            "Sincronização de assets com o Drive só está disponível no Codebit Desktop.",
          );
        const a = z
          .object({
            includeSmithbox: z.boolean().optional(),
            includeQuadro: z.boolean().optional(),
            includeEldenRing: z.boolean().optional(),
            erGamePath: z.string().max(512).optional(),
            smithboxPath: z.string().max(512).optional(),
            videoWorksPath: z.string().max(512).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.pushAssetsToDrive(a);
      }
      case "colab.assets.pull": {
        if (!ctx.colab)
          throw new Error(
            "Sincronização de assets com o Drive só está disponível no Codebit Desktop.",
          );
        const a = z
          .object({
            videoWorksPath: z.string().max(512).optional(),
            generatedLocalPath: z.string().max(512).optional(),
          })
          .parse(args ?? {});
        return ctx.colab.pullAssetsFromDrive(a);
      }
      case "colab.assets.cancel": {
        if (!ctx.colab) return { ok: true };
        return ctx.colab.cancelAssetSync();
      }
      case "mobile.info": {
        const mb = ctx.mobileBridge?.();
        if (!mb) {
          return {
            enabled: false,
            running: false,
            port: 4790,
            urls: [],
          };
        }
        return mb.info();
      }
      case "mobile.toggle": {
        const mb = ctx.mobileBridge?.();
        if (!mb)
          throw new Error(
            "Ponte Mobile só está disponível no Codebit Desktop.",
          );
        const a = z
          .object({
            enabled: z.boolean(),
            port: z.number().int().min(1024).max(65535).optional(),
          })
          .parse(args);
        return mb.toggle(a.enabled, a.port);
      }
      case "workspace.browse": {
        const raw =
          typeof args?.path === "string"
            ? z.string().max(2000).parse(args.path)
            : undefined;
        return browseDirectory(raw);
      }
      case "voice.state":
        return ctx.voice ? ctx.voice.state : emptyVoiceState;
      case "voice.probe":
        return ctx.voice ? ctx.voice.probe() : emptyVoiceState;
      case "voice.configure": {
        const a = z
          .object({ taskId: z.string().max(500), options: voiceOptionsSchema })
          .parse(args);
        ctx.voice?.configure(a.taskId, a.options);
        store.saveSettings({ ...store.settings(), voice: a.options });
        runtime.refresh();
        return ctx.voice ? ctx.voice.state : emptyVoiceState;
      }
      case "voice.enable":
        return ctx.voice ? ctx.voice.enable() : emptyVoiceState;
      case "voice.pause":
        return ctx.voice ? ctx.voice.pause() : emptyVoiceState;
      case "voice.stop":
        return ctx.voice ? ctx.voice.stop() : emptyVoiceState;
      case "voice.discard":
        return ctx.voice ? ctx.voice.discard() : emptyVoiceState;
      case "voice.confirm": {
        const a = z
          .object({ draftId: id, text: z.string().trim().min(1).max(8000) })
          .parse(args);
        return ctx.voice ? ctx.voice.confirm(a.draftId, a.text) : emptyVoiceState;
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
        if (typeof args?.path === "string" && args.path.trim()) {
          const target = resolve(z.string().min(1).max(2000).parse(args.path.trim()));
          const info = await stat(target).catch(() => null);
          if (!info?.isDirectory())
            throw new Error(`Pasta não encontrada: ${target}`);
          return runtime.project(target);
        }
        if (!ctx.desktop)
          throw new Error(
            "Informe o caminho da pasta do projeto no servidor remoto.",
          );
        const picked = await ctx.desktop.pickDirectory("Abrir projeto");
        return picked ? runtime.project(picked) : null;
      }
      case "project.create":
        return runtime.createProject(
          z.object({ name: z.string().trim().min(1).max(200) }).parse(args).name,
        );
      case "project.deliveries":
        return runtime.projectDeliveries(id.parse(args.id));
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
      case "project.delete": {
        const a = z
          .object({ id, worktrees: z.boolean().optional() })
          .parse(args);
        for (const t of store.snapshot().tasks)
          if (t.projectId === a.id) {
            terminals.get(t.id)?.kill();
            terminals.delete(t.id);
          }
        await runtime.deleteProject(a.id, !!a.worktrees);
        return;
      }
      case "project.menu": {
        store.get<Project>("project", id.parse(args.id));
        return ctx.desktop ? ctx.desktop.projectMenu(tr) : undefined;
      }
      case "project.folder":
        if (!ctx.desktop)
          return store.get<Project>("project", id.parse(args.id)).path;
        return ctx.desktop.openPath(
          store.get<Project>("project", id.parse(args.id)).path,
        );
      case "task.create":
        return runtime.createTask(
          z
            .object({
              projectId: z.string().max(500),
              title: z.string().max(150),
              agent,
              worktree: z.boolean().optional(),
              gamingBenchBatch: z
                .object({
                  id: z.string().min(1).max(100),
                  title: z.string().min(1).max(200),
                  category: z.string().min(1).max(120),
                  createdAt: z.string().datetime(),
                })
                .optional(),
              skillIds: z.array(z.string().min(1).max(120)).max(200).optional(),
              orchestrator: z.boolean().optional(),
            })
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
        const patchKeys = Object.keys(input.patch).filter(
          (k) => (input.patch as Record<string, unknown>)[k] !== undefined,
        );
        if (patchKeys.some((k) => k !== "title")) inactive(input.id);
        return runtime.updateTask(input.id, input.patch as Partial<Task>);
      }
      case "task.read": {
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
        const a = z
          .object({ id, revision: z.string().min(1).max(100) })
          .parse(args);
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
        const a = z
          .object({ id, refresh: z.boolean().optional() })
          .parse(args);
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
      case "task.cleanScratch": {
        const taskId = id.parse(args.id);
        inactive(taskId);
        return runtime.cleanTaskScratch(taskId);
      }
      case "task.menu": {
        const task = runtime.task(id.parse(args.id));
        const busy =
          ["running", "waiting", "queued"].includes(task.status) ||
          !!task.background;
        return ctx.desktop ? ctx.desktop.taskMenu(task, busy, tr) : undefined;
      }
      case "social.state": {
        const projectId = id.parse(args.projectId);
        return {
          accounts: ctx.social ? ctx.social.accounts(projectId) : [],
          posts: ctx.social ? ctx.social.posts(projectId) : [],
          cloudflared: await findCloudflared(),
        };
      }
      case "social.instagram": {
        if (!ctx.social)
          throw new Error("Serviço de redes sociais indisponível neste modo.");
        const a = z
          .object({ projectId: id, token: z.string().min(1).max(4000) })
          .parse(args);
        store.get<Project>("project", a.projectId);
        const account = await ctx.social.connectInstagram(a.projectId, a.token);
        runtime.refresh();
        return account;
      }
      case "social.linkedin": {
        if (!ctx.social)
          throw new Error("Serviço de redes sociais indisponível neste modo.");
        const a = z
          .object({ projectId: id, token: z.string().min(1).max(4000) })
          .parse(args);
        store.get<Project>("project", a.projectId);
        const account = await ctx.social.connectLinkedIn(a.projectId, a.token);
        runtime.refresh();
        return account;
      }
      case "social.patreon": {
        if (!ctx.social)
          throw new Error("Serviço de redes sociais indisponível neste modo.");
        const projectId = id.parse(args.projectId);
        store.get<Project>("project", projectId);
        const account = await ctx.social.connectPatreon(projectId);
        runtime.refresh();
        return account;
      }
      case "social.patreonTest": {
        if (!ctx.social || !ctx.patreon)
          throw new Error(
            "Automação do Patreon só está disponível no Codebit Desktop.",
          );
        const projectId = id.parse(args.projectId);
        if (!ctx.social.account(projectId, "patreon"))
          throw new Error("Entre no Patreon antes de testar.");
        await ctx.patreon.publish(
          projectId,
          {
            title: "Teste do Codebit (não publicar)",
            text: "Rascunho criado pelo teste de automação do Codebit.\n\nPode descartar.",
            images: ctx.iconPath ? [ctx.iconPath] : [],
            audience: "public",
          },
          { dryRun: true },
        );
        return;
      }
      case "social.renew":
        if (!ctx.social)
          throw new Error("Serviço de redes sociais indisponível.");
        return ctx.social.renew(id.parse(args.id));
      case "social.remove":
        if (!ctx.social) return;
        await ctx.social.remove(id.parse(args.id));
        runtime.refresh();
        return;
      case "social.deletePost":
        if (!ctx.social)
          throw new Error("Serviço de redes sociais indisponível.");
        return ctx.social.deletePost(id.parse(args.id));
      case "social.openPost": {
        const post = store.get<SocialPost>("post", id.parse(args.id));
        if (
          ctx.desktop &&
          post.url &&
          (/^https:[/][/](www[.])?(instagram|patreon)[.]com[/]/.test(
            post.url,
          ) ||
            /^https:[/][/](www[.])?linkedin[.]com[/]/.test(post.url))
        )
          await ctx.desktop.openExternal(post.url);
        return post.url ?? null;
      }
      case "discord.state": {
        if (!ctx.discord) return {};
        const projectId = id.parse(args.projectId);
        const bot = ctx.discord.connection(projectId);
        if (!bot) return {};
        try {
          return {
            bot,
            invite: discordInviteUrl(bot.applicationId),
            servers: await ctx.discord.servers(bot),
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
        if (!ctx.discord) throw new Error("Serviço do Discord indisponível.");
        const a = z
          .object({ projectId: id, token: z.string().min(1).max(500) })
          .parse(args);
        store.get<Project>("project", a.projectId);
        const bot = await ctx.discord.connect(a.projectId, a.token);
        runtime.refresh();
        return bot;
      }
      case "discord.check":
        if (!ctx.discord) throw new Error("Serviço do Discord indisponível.");
        return ctx.discord.check(id.parse(args.id));
      case "discord.remove":
        if (!ctx.discord) return;
        ctx.discord.remove(id.parse(args.id));
        runtime.refresh();
        return;
      case "social.installTunnel": {
        if (process.platform !== "win32")
          throw new Error(
            "No Linux, instale o cloudflared pelo script bootstrap.sh ou apt.",
          );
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
        if (!ctx.desktop) return [];
        const paths = await ctx.desktop.pickFiles("Anexar arquivos", {
          multi: true,
        });
        return paths.length ? runtime.attach(taskId, paths) : [];
      }
      case "attachments.paste": {
        const a = z
          .object({
            id,
            name: z
              .string()
              .trim()
              .min(1, "Informe o nome da imagem.")
              .max(160, "Nome de imagem muito longo.")
              .refine(
                (v) =>
                  !/[\\/\0]/.test(v) &&
                  !v.includes("..") &&
                  /\.(png|jpe?g|webp|gif)$/i.test(v),
                "Nome de imagem inválido. Use um arquivo PNG, JPG, WebP ou GIF sem caminhos relativos.",
              ),
            data: z.base64().max(27_000_000),
          })
          .parse(args);
        return runtime.attachData(a.id, a.name, Buffer.from(a.data, "base64"));
      }
      case "local.state":
        return runtime.local.state();
      case "local.configure": {
        const config = z
          .object({
            context: z.number().int().min(4096).max(131072),
            gpuLayers: z.number().int().min(0).max(999),
          })
          .parse(args);
        runtime.local.configure(config);
        await runtime.auth("local");
        return runtime.local.state();
      }
      case "local.enginePath": {
        if (!ctx.desktop)
          throw new Error("Seleção de arquivo disponível apenas no Desktop.");
        const paths = await ctx.desktop.pickFiles("Selecionar llama-server", {
          filters: [{ name: "llama-server", extensions: ["exe"] }],
        });
        if (paths[0])
          runtime.local.configure({
            ...runtime.local.state(),
            enginePath: paths[0],
          });
        await runtime.auth("local");
        return runtime.local.state();
      }
      case "local.install":
        await runtime.local.installEngine(
          z.enum(["cpu", "vulkan"]).parse(args.backend),
        );
        await runtime.auth("local");
        return runtime.local.state();
      case "local.import": {
        if (!ctx.desktop)
          throw new Error("Importação de GGUF via diálogo só no Desktop.");
        const paths = await ctx.desktop.pickFiles("Importar modelo GGUF", {
          filters: [{ name: "GGUF", extensions: ["gguf"] }],
        });
        if (paths[0]) await runtime.local.importModel(paths[0]);
        await runtime.auth("local");
        return runtime.local.state();
      }
      case "local.download": {
        const input = z
          .object({
            url: z.url().max(4000),
            sha256: z.string().regex(/^[a-f\d]{64}$/i),
          })
          .parse(args);
        await runtime.local.downloadModel(input.url, input.sha256);
        await runtime.auth("local");
        return runtime.local.state();
      }
      case "local.remove":
        runtime.local.remove(id.parse(args.id));
        await runtime.auth("local");
        return runtime.local.state();
      case "local.stop":
        runtime.local.stop();
        return runtime.local.state();
      case "local.cancel":
        runtime.local.cancelDownload();
        return runtime.local.state();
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
        if (typeof args?.path === "string") {
          const s = store.settings();
          s.cliPaths[a] = args.path.trim() || undefined;
          store.saveSettings(s);
          return runtime.detect();
        }
        if (!ctx.desktop)
          throw new Error("Informe o caminho do CLI em modo remoto.");
        const paths = await ctx.desktop.pickFiles(
          "Selecionar executável do CLI",
          { filters: [{ name: "Executáveis", extensions: ["exe", "cmd", "ps1"] }] },
        );
        if (!paths[0]) return;
        const s = store.settings();
        s.cliPaths[a] = paths[0];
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
        for (const [name, ag] of [
          ["CODEX_API_KEY", "codex"],
          ["CLAUDE_API_KEY", "claude"],
          ["ANTIGRAVITY_API_KEY", "antigravity"],
          ["VENICE_API_KEY", "venice"],
        ] as const)
          if (secret.name === name || previous?.name === name)
            runtime.agentKeyChanged(ag);
        runtime.refresh();
        return secret;
      }
      case "secrets.delete": {
        const previous = runtime.secrets!.list().find((s) => s.id === args.id);
        runtime.secrets!.delete(id.parse(args.id));
        if (previous?.name === "DEEPSEEK_API_KEY") runtime.deepseekKeyChanged();
        if (previous?.name === "CODEX_API_KEY")
          runtime.agentKeyChanged("codex");
        if (previous?.name === "CLAUDE_API_KEY")
          runtime.agentKeyChanged("claude");
        if (previous?.name === "ANTIGRAVITY_API_KEY")
          runtime.agentKeyChanged("antigravity");
        if (previous?.name === "VENICE_API_KEY")
          runtime.agentKeyChanged("venice");
        runtime.refresh();
        return;
      }
      case "settings.key": {
        const value = z.string().max(1000).parse(args.key).trim();
        if (value && !ctx.crypto.isAvailable())
          throw new Error("Armazenamento seguro indisponível.");
        store.setSecret("openai-image", value ? ctx.crypto.encrypt(value) : "");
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
        if (!ctx.desktop) return null;
        const target = await ctx.desktop.saveFile(
          "imagem-" + a.id.slice(0, 8) + "." + format,
          [{ name: format.toUpperCase(), extensions: [format] }],
        );
        if (target) {
          await copyFile(a.path, target);
          return target;
        }
        return null;
      }
      case "workflow.import": {
        let text: string;
        if (typeof args?.text === "string") {
          text = args.text;
        } else {
          if (!ctx.desktop) return null;
          const paths = await ctx.desktop.pickFiles("Importar workflow", {
            filters: [{ name: "Workflow API JSON", extensions: ["json"] }],
          });
          if (!paths[0]) return null;
          text = await readFile(paths[0], "utf8");
        }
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
        if (!ctx.desktop) return [];
        const picked = await ctx.desktop.pickDirectory(
          tr("Importar pasta de skill"),
        );
        if (!picked) return [];
        const a = z
          .object({
            group: z.string().max(80).optional(),
            status: z.enum(["library", "testing", "archived"]).optional(),
          })
          .parse(args ?? {});
        const imported = await runtime.skills.importFromPath(picked, {
          ...a,
          origin: picked,
        });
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
        return ctx.desktop
          ? ctx.desktop.openPath(runtime.skills.root)
          : runtime.skills.root;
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
        if (t.cwd && !existsSync(t.cwd) && (!t.projectId || resolve(t.cwd).startsWith(resolve(store.root)))) {
          const { mkdirSync } = await import("node:fs");
          mkdirSync(t.cwd, { recursive: true });
        }
        if (terminals.has(taskId))
          return { buffer: terminalBuffers.get(taskId) || "" };
        let pty: typeof import("node-pty");
        try {
          pty = await import("node-pty");
        } catch {
          throw new Error(
            "Terminal interativo (node-pty) não está compilado neste ambiente.",
          );
        }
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
        if (ctx.desktop) return ctx.desktop.openExternal(url);
        return url;
      }
      case "source.reload":
        return ctx.source?.()?.reloadInterface();
      case "source.restart":
        return ctx.source?.()?.restart();
      case "source.cancel":
        return ctx.source?.()?.cancel();
      case "source.build":
        return ctx.source?.()?.build();
      case "update.check":
        return ctx.updater?.check();
      case "update.apply":
        return ctx.updater?.apply();
      case "update.cancel":
        return ctx.updater?.cancel();
      case "settings.updateFolder": {
        if (!ctx.desktop || !ctx.updater) return undefined;
        const picked = await ctx.desktop.pickDirectory(
          "Pasta com as versões do Codebit",
        );
        if (!picked) return ctx.updater.state;
        store.saveSettings({ ...store.settings(), updateFolder: picked });
        return ctx.updater.check();
      }
      case "folder.open":
        if (!ctx.desktop) return runtime.task(id.parse(args.id)).cwd;
        return ctx.desktop.openPath(runtime.task(id.parse(args.id)).cwd);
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
        if (ctx.desktop) ctx.desktop.showItemInFolder(found.path);
        return found.path;
      }
      case "markdown.read": {
        const raw = z.string().min(1).max(4000).parse(args.path);
        const base = args.id || args.cwd ? pathBase(args) : undefined;
        return readMarkdownFile(raw, base);
      }
      case "markdown.pending":
        return ctx.desktop ? ctx.desktop.pendingMarkdown() : null;
      case "markdown.pick": {
        if (!ctx.desktop) return null;
        const paths = await ctx.desktop.pickFiles(
          tr("Abrir arquivo Markdown"),
          { filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdx"] }] },
        );
        return paths[0] ?? null;
      }
      case "markdown.association":
        return markdownAssociationStatus();
      case "markdown.associate":
        if (!ctx.desktop) return { supported: false, associated: false };
        return ctx.desktop.associateMarkdown();
      case "markdown.unassociate":
        if (!ctx.desktop) return { supported: false, associated: false };
        return ctx.desktop.unassociateMarkdown();
      case "image.read": {
        const raw = z.string().min(1).max(4000).parse(args.path);
        const base = args.id || args.cwd ? pathBase(args) : undefined;
        return readImageDocument(raw, base);
      }
      case "image.pending":
        return ctx.desktop ? ctx.desktop.pendingImage() : null;
      case "image.pick": {
        if (!ctx.desktop) return null;
        const paths = await ctx.desktop.pickFiles(tr("Abrir imagem"), {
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
        return paths[0] ?? null;
      }
      case "image.copy": {
        const raw = z.string().min(1).max(4000).parse(args.path);
        const doc = await readImageDocument(raw);
        if (!ctx.desktop)
          throw new Error("Copiar imagem só está disponível no Desktop.");
        return ctx.desktop.copyImage(doc.path);
      }
      case "image.association":
        return imageAssociationStatus();
      case "image.associate":
        if (!ctx.desktop) return { supported: false, associated: false };
        return ctx.desktop.associateImage();
      case "image.unassociate":
        if (!ctx.desktop) return { supported: false, associated: false };
        return ctx.desktop.unassociateImage();
      case "media.read": {
        const raw = z.string().min(1).max(4000).parse(args.path);
        const base = args.id || args.cwd ? pathBase(args) : undefined;
        return readMediaDocument(raw, base);
      }
      case "media.list": {
        const dir =
          typeof args?.path === "string" && args.path.trim()
            ? z.string().max(4000).parse(args.path)
            : undefined;
        const taskCwd =
          typeof args?.taskId === "string" && args.taskId.trim()
            ? (() => {
                try {
                  return runtime.task(id.parse(args.taskId)).cwd;
                } catch {
                  return undefined;
                }
              })()
            : undefined;
        return listMediaDirectory(dir, taskCwd);
      }
      case "media.pick": {
        if (!ctx.desktop) return null;
        const paths = await ctx.desktop.pickFiles(tr("Abrir vídeo ou modelo 3D"), {
          filters: [
            {
              name: tr("Vídeos e 3D (.glb, .mp4…)"),
              extensions: [
                "glb",
                "gltf",
                "mp4",
                "webm",
                "mov",
                "m4v",
                "mkv",
                "ogg",
                "ogv",
              ],
            },
          ],
        });
        return paths[0] ?? null;
      }
      case "link.menu": {
        if (!ctx.desktop) return;
        const target = z.string().min(1).max(4000).parse(args.target);
        const found = args.local
          ? await resolveMention(pathBase(args), target)
          : undefined;
        await ctx.desktop.linkMenu({
          target,
          local: !!args.local,
          found,
          tr,
          openMentioned,
          emit,
        });
        return;
      }
      case "window.minimize":
        ctx.desktop?.windowMinimize();
        return;
      case "window.maximize":
        ctx.desktop?.windowMaximize();
        return;
      case "window.close":
        ctx.desktop?.windowClose();
        return;
      case "browser.state":
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.state();
      case "browser.start": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        const url =
          typeof args?.url === "string" && args.url.trim()
            ? z.string().max(4000).parse(args.url)
            : undefined;
        return ctx.browser.start(url);
      }
      case "browser.stop":
        if (!ctx.browser) return null;
        return ctx.browser.stop();
      case "browser.goto": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        const url = z.string().min(1).max(4000).parse(args.url);
        return ctx.browser.goto(url);
      }
      case "browser.back":
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.back();
      case "browser.forward":
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.forward();
      case "browser.reload":
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.reload();
      case "browser.manual": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        const enabled = z.boolean().parse(args.enabled);
        return ctx.browser.setManualControl(enabled);
      }
      case "browser.input": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        const payload = z
          .object({
            kind: z.enum(["click", "dblclick", "move", "wheel", "type", "press"]),
            x: z.number().min(0).max(10000).optional(),
            y: z.number().min(0).max(10000).optional(),
            button: z.enum(["left", "right", "middle"]).optional(),
            deltaX: z.number().min(-20000).max(20000).optional(),
            deltaY: z.number().min(-20000).max(20000).optional(),
            text: z.string().max(4000).optional(),
            key: z.string().max(64).optional(),
          })
          .parse(args);
        return ctx.browser.input(payload);
      }
      case "browser.screenshot": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.screenshot(Boolean(args?.fullPage));
      }
      case "browser.newTab": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        const url =
          typeof args?.url === "string" && args.url.trim()
            ? z.string().max(4000).parse(args.url)
            : undefined;
        return ctx.browser.newTab(url);
      }
      case "browser.selectTab": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.selectTab(id.parse(args.tabId));
      }
      case "browser.closeTab": {
        if (!ctx.browser)
          throw new Error("Navegador interno indisponível neste processo.");
        return ctx.browser.closeTab(id.parse(args.tabId));
      }
      case "browser.stream": {
        if (!ctx.browser) return null;
        const active = z.boolean().parse(args.active);
        return ctx.browser.setStreaming(active);
      }
      case "studio.state":
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        return ctx.studio.state();
      case "studio.importWorkspace": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        let target =
          typeof args?.path === "string" && args.path.trim()
            ? z.string().min(1).max(2000).parse(args.path.trim())
            : "";
        if (!target) {
          if (!ctx.desktop)
            throw new Error("Informe o caminho da pasta do workspace do Quadro.");
          target = (await ctx.desktop.pickDirectory("Importar workspace do Quadro")) ?? "";
          if (!target) return null;
        }
        return ctx.studio.importWorkspace(target);
      }
      case "studio.config.import": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        let rawJson = "";
        if (typeof args?.json === "string" && args.json.trim()) {
          rawJson = z
            .string()
            .min(2)
            .max(5 * 1024 * 1024)
            .parse(args.json);
        } else if (typeof args?.path === "string" && args.path.trim()) {
          const filePath = z.string().min(1).max(2000).parse(args.path.trim());
          rawJson = await readFile(filePath, "utf8");
        } else {
          throw new Error("Envie o conteúdo JSON da configuração do Quadro.");
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawJson.replace(/^\uFEFF/, ""));
        } catch {
          throw new Error("O arquivo selecionado não é um JSON válido.");
        }
        const optStr = (max = 2000) =>
          z
            .string()
            .max(max)
            .nullish()
            .transform((v) => v ?? undefined);
        const secretSchema = z.discriminatedUnion("platform", [
          z.object({
            platform: z.literal("youtube"),
            clientId: z.string().min(1).max(1000),
            clientSecret: z.string().min(1).max(1000),
            refreshToken: z.string().min(1).max(4000),
            tokenUri: optStr(500),
            channelId: optStr(200),
          }),
          z.object({
            platform: z.literal("instagram"),
            accessToken: z.string().min(1).max(4000),
            igUserId: z.string().min(1).max(200),
          }),
          z.object({
            platform: z.literal("tiktok"),
            accessToken: optStr(4000),
            refreshToken: z.string().min(1).max(4000),
            clientKey: optStr(500),
            clientSecret: optStr(1000),
          }),
        ]);
        const bundleObj =
          parsed && typeof parsed === "object"
            ? {
                ...(parsed as Record<string, unknown>),
                channels: Array.isArray((parsed as any).channels)
                  ? (parsed as any).channels
                  : (parsed as any).channels
                    ? [(parsed as any).channels]
                    : [],
                accounts: Array.isArray((parsed as any).accounts)
                  ? (parsed as any).accounts
                  : (parsed as any).accounts
                    ? [(parsed as any).accounts]
                    : [],
              }
            : parsed;
        const bundle = z
          .object({
            version: z.literal(1),
            exportedAt: optStr(100).transform((v) => v ?? new Date().toISOString()),
            channels: z
              .array(
                z.object({
                  id: optStr(200).transform((v) => v ?? ""),
                  name: z.string().trim().min(1).max(150),
                  handle: optStr(120),
                  language: optStr(20),
                  color: optStr(30),
                  rules: optStr(10000),
                  scheduleHint: optStr(200),
                  accounts: z
                    .object({
                      youtube: optStr(200),
                      instagram: optStr(200),
                      tiktok: optStr(200),
                    })
                    .nullish()
                    .transform((v) => v ?? undefined),
                }),
              )
              .max(200),
            accounts: z
              .array(
                z.object({
                  id: z.string().trim().min(1).max(200),
                  platform: z.enum(["youtube", "instagram", "tiktok"]),
                  name: z.string().trim().min(1).max(150),
                  channelExternalId: optStr(200),
                  originName: optStr(200),
                  secret: secretSchema,
                }),
              )
              .max(200),
          })
          .parse(bundleObj);
        return ctx.studio.importQuadroConfig(bundle);
      }
      case "studio.account.test":
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        return ctx.studio.testAccount(id.parse(args.id));
      case "studio.account.remove":
        if (!ctx.studio) return;
        ctx.studio.removeAccount(id.parse(args.id));
        return;
      case "studio.channel.save": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id: id.optional(),
            name: z.string().trim().min(1).max(120),
            handle: z.string().max(120).optional(),
            language: z.string().max(20).optional(),
            color: z.string().max(30).optional(),
            rules: z.string().max(10000).optional(),
            scheduleHint: z.string().max(200).optional(),
            accounts: z
              .object({
                youtube: id.optional(),
                instagram: id.optional(),
                tiktok: id.optional(),
              })
              .optional(),
          })
          .parse(args);
        return ctx.studio.saveChannel(a);
      }
      case "studio.channel.delete":
        if (!ctx.studio) return;
        await ctx.studio.deleteChannel(id.parse(args.id));
        return;
      case "studio.series.save": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id: id.optional(),
            channelId: id,
            name: z.string().trim().min(1).max(150),
            description: z.string().max(2000).optional(),
            format: z.enum([
              "pixel",
              "longo",
              "cortes",
              "dados",
              "narrado",
              "cartoon",
              "dossie",
              "biblico",
              "experimento",
            ]),
            continuity: z.enum(["avulso", "continuo"]).optional(),
            folder: z.string().max(2000).optional(),
            bible: z.string().max(100000).optional(),
            defaultEdicaoAgent: agent.optional(),
            defaultAssetsAgent: agent.optional(),
          })
          .parse(args);
        return ctx.studio.saveSeries(a);
      }
      case "studio.series.delete":
        if (!ctx.studio) return;
        await ctx.studio.deleteSeries(id.parse(args.id));
        return;
      case "studio.bible.save": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({ seriesId: id, bible: z.string().max(100000) })
          .parse(args);
        return ctx.studio.saveBible(a.seriesId, a.bible);
      }
      case "studio.cast.approve": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            seriesId: id,
            name: z.string().trim().min(1).max(120),
            kind: z.enum(["character", "style"]),
            sourcePath: z.string().min(1).max(2000),
            episodeId: id.optional(),
            note: z.string().max(1000).optional(),
          })
          .parse(args);
        return ctx.studio.approveCast(a);
      }
      case "studio.cast.remove": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z.object({ seriesId: id, castId: id }).parse(args);
        return ctx.studio.removeCast(a.seriesId, a.castId);
      }
      case "studio.episode.create": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            seriesId: id,
            title: z.string().max(200),
            number: z.number().int().min(1).max(99999).optional(),
            liveUrl: z.string().max(2000).optional(),
            notes: z.string().max(10000).optional(),
            status: z
              .enum(["roteiro", "producao", "revisao", "agendado", "publicado"])
              .optional(),
          })
          .parse(args);
        return ctx.studio.createEpisode(a);
      }
      case "studio.episode.update": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id,
            patch: z.object({
              title: z.string().min(1).max(200).optional(),
              status: z
                .enum(["roteiro", "producao", "revisao", "agendado", "publicado"])
                .optional(),
              stage: z.number().int().min(0).max(20).optional(),
              activeRole: z.enum(["edicao", "assets"]).optional(),
              videoFile: z.string().max(1000).optional(),
              coverFile: z.string().max(1000).optional(),
              liveUrl: z.string().max(2000).optional(),
              notes: z.string().max(10000).optional(),
              publish: z
                .object({
                  title: z.string().max(200),
                  description: z.string().max(10000),
                  tags: z.array(z.string().max(80)).max(50),
                  platforms: z
                    .array(z.enum(["youtube", "instagram", "tiktok"]))
                    .max(5),
                  scheduledAt: z.string().max(100).optional(),
                  visibility: z
                    .enum(["public", "unlisted", "private"])
                    .optional(),
                  videoFile: z.string().max(1000).optional(),
                  thumbnailFile: z.string().max(1000).optional(),
                  status: z.enum([
                    "rascunho",
                    "pronto",
                    "agendado",
                    "publicado",
                  ]),
                  publishedUrl: z.string().max(2000).optional(),
                })
                .optional(),
            }),
          })
          .parse(args);
        return ctx.studio.updateEpisode(a.id, a.patch);
      }
      case "studio.episode.delete":
        if (!ctx.studio) return;
        await ctx.studio.deleteEpisode(id.parse(args.id));
        return;
      case "studio.episode.files":
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        return ctx.studio.episodeFiles(id.parse(args.id));
      case "studio.episode.openChat": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id,
            role: z.enum(["edicao", "assets"]),
            agent: agent.optional(),
            prompt: z.string().max(40000).optional(),
            sendNow: z.boolean().optional(),
            orchestrator: z.boolean().optional(),
          })
          .parse(args);
        return ctx.studio.openEpisodeChat(a.id, a.role, {
          agent: a.agent,
          prompt: a.prompt,
          sendNow: a.sendNow,
          orchestrator: a.orchestrator,
        });
      }
      case "studio.episode.startPilot": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id,
            orientation: z.string().max(8000).optional(),
            agent: agent.optional(),
          })
          .parse(args);
        return ctx.studio.startPilot(a.id, {
          orientation: a.orientation,
          agent: a.agent,
        });
      }
      case "studio.episode.stopPilot":
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        return ctx.studio.stopPilot(id.parse(args.id));
      case "studio.episode.publish": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id,
            accountId: id.optional(),
            scheduledAt: z.string().max(100).optional(),
            visibility: z.enum(["public", "unlisted", "private"]).optional(),
            containsSyntheticMedia: z.boolean().optional(),
          })
          .parse(args);
        return ctx.studio.publishEpisode(a.id, {
          accountId: a.accountId,
          scheduledAt: a.scheduledAt,
          visibility: a.visibility,
          containsSyntheticMedia: a.containsSyntheticMedia,
        });
      }
      case "studio.radar.add": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            channelId: id.optional(),
            seriesId: id.optional(),
            title: z.string().trim().min(1).max(300),
            url: z.string().trim().min(1).max(2000),
            source: z.enum(["youtube", "twitch", "manual"]).optional(),
            channelName: z.string().max(200).optional(),
            durationSec: z.number().int().min(0).max(1000000).optional(),
            views: z.number().int().min(0).optional(),
            score: z.number().min(0).max(10).optional(),
            notes: z.string().max(4000).optional(),
          })
          .parse(args);
        return ctx.studio.addRadar(a);
      }
      case "studio.radar.update": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            id,
            patch: z.object({
              status: z
                .enum(["novo", "aprovado", "adaptado", "descartado"])
                .optional(),
              score: z.number().min(0).max(10).optional(),
              notes: z.string().max(4000).optional(),
              seriesId: id.optional(),
              channelId: id.optional(),
            }),
          })
          .parse(args);
        return ctx.studio.updateRadar(a.id, a.patch);
      }
      case "studio.radar.remove":
        if (!ctx.studio) return;
        ctx.studio.removeRadar(id.parse(args.id));
        return;
      case "studio.radar.search": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z
          .object({
            query: z.string().trim().min(1).max(300),
            maxResults: z.number().int().min(1).max(15).optional(),
            channelId: id.optional(),
            seriesId: id.optional(),
          })
          .parse(args);
        return ctx.studio.searchAndSaveRadar(a);
      }
      case "studio.radar.convert": {
        if (!ctx.studio)
          throw new Error("Estúdio de Vídeo indisponível neste processo.");
        const a = z.object({ radarId: id, seriesId: id }).parse(args);
        return ctx.studio.convertRadarToEpisode(a.radarId, a.seriesId);
      }
      default:
        throw new Error("Operação desconhecida.");
    }
  }

  function closeTerminals() {
    if (workTimer) clearInterval(workTimer);
    for (const t of terminals.values()) t.kill();
    terminals.clear();
  }

  return {
    handle,
    snapshot,
    mentionedImage,
    mediaAsset: resolveMediaAssetPath,
    closeTerminals,
    isMarkdownFile,
    isImageFile,
    isMediaFile,
  };
}
