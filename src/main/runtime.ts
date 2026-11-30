import { randomUUID } from "node:crypto";
import {
  mkdir,
  realpath,
  copyFile,
  stat,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync, mkdirSync } from "node:fs";
import {
  join,
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
} from "node:path";
import type {
  AgentCommand,
  AgentQuota,
  AgentEvent,
  AgentId,
  AgentInfo,
  AgentSession,
  BoardCard,
  AppEvent,
  Artifact,
  Entry,
  ImageOptions,
  Installation,
  Project,
  QueuedMessage,
  QuickRun,
  QuotaWindow,
  SavedPrompt,
  Task,
} from "../shared/types";
import {
  agentNames,
  codexCli,
  defaultDeleteGuard,
  defaultImages,
  socialNetworkNames,
} from "../shared/types";
import type { RequestPrompt, SocialPreview } from "../shared/types";
import type { SocialService } from "./social";
import { discordReply, type DiscordService } from "./discord";
import { discordRisk } from "./discord-tools";
import type { BrowserService } from "./browser";
import {
  executeOrchestratorTool,
  orchestratorPromptNotes,
  type OrchestratorToolName,
} from "./orchestrator";
import type { SecretVault } from "./secrets";
import { Store } from "./store";
import { discover, checkAuth, readVersion } from "./discovery";
import { CodexSession } from "./agents/codex";
import { ClaudeSession } from "./agents/claude";
import { DevinSession } from "./agents/devin";
import { DeepseekSession } from "./agents/deepseek";
import { deepseekModels } from "./agents/deepseek-api";
import { veniceTextModels } from "./venice";
import { LocalModels } from "./local-models";
import { LocalSession } from "./agents/local";
import { AntigravitySession, type HookDecision } from "./agents/antigravity";
import { probeCommands, probeModels } from "./agents/catalog";
import { probeQuota } from "./agents/quota";
import { SubscriptionFallback, type AccessMode } from "./agents/subscription-fallback";
import { agentSessionEnv } from "./agents/api-auth";
import { isClaudeModelAlias, pinnedClaudeModel, selectedTaskModel } from "../shared/models";
import {
  changes,
  createWorktree,
  files as listWorkspaceFiles,
  isGit,
  removeWorktree,
  snapshotTree,
  treeDiff,
} from "./workspace";
import { codexImageModel, ImageService } from "./images";
import { ensurePngBuffer } from "./google-images";
import { capture } from "./process";
import { imageInfo } from "./image-info";
import { blastRadius, meaningful, risky } from "./blast";
import { ephemeralVmNotes, mcpFor, projectDeliveryNotes } from "./extensions";
import { deliverFile, listDeliveries, projectFolderName } from "./deliveries";
import { autosave, gitSavePrompt, repoWork, workPending } from "./git-save";
import type { GitSaveReport } from "../shared/types";
import { SkillVault } from "./skills";
import {
  buildExtractPrompt,
  buildProposalPrompt,
  parseExtractedDraft,
  parseProposalReply,
  summarizeTaskMetrics,
} from "./skill-tester";
import { reviewSession } from "./reviewer";
import { reviewerFor, type ReviewRun } from "../shared/reviewer";
import type { BridgeKind } from "./bridge";
const sessionTypes = {
  codex: CodexSession,
  claude: ClaudeSession,
  devin: DevinSession,
  // The Codex CLI with Venice as the model provider.
  venice: CodexSession,
};
// The conversation a separate read-only session belongs to.
const roomOf = (id: string) => id.split("#")[0];
interface TurnChanges {
  files: string[];
  diff?: string;
  truncated?: boolean;
}
interface HandoffSummary {
  text: string;
  error?: string;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}
// What the agent said about one version of a delivery. The files themselves are
// listed from the project folder; this only adds the note and the conversation.
interface DeliveryNote {
  id: string;
  projectId: string;
  taskId: string;
  note: string;
  createdAt: string;
}
// The line a conversation gets about what happened to its repository's work.
export function gitSaveNote(r: GitSaveReport) {
  if (r.result === "agente")
    return (
      `Antes do desligamento da VM, o trabalho deste repositório foi commitado e enviado por um agente (${r.branch || "HEAD"} · ${r.commit}).` +
      (r.detail ? ` Além disso, ${r.detail}.` : "")
    );
  if (r.result === "autosave")
    return (
      `Antes do desligamento da VM, o trabalho não enviado deste repositório foi salvo na branch ${r.savedTo} (${r.commit}); ${r.branch ? `a branch ${r.branch} não foi alterada` : "o HEAD destacado não foi alterado"}.` +
      (r.detail ? ` Motivo: ${r.detail}.` : "")
    );
  return `Antes do desligamento da VM não foi possível salvar o trabalho não enviado deste repositório (${r.dirty} arquivo(s) alterado(s), ${r.unpushed} commit(s) sem push): ${r.detail ?? "motivo desconhecido"}.`;
}
const deliveryNoteId = (
  projectId: string,
  d: { group: string; name: string; version: number },
) => `${projectId}|${d.group}|${d.name}|${d.version}`;
export class Runtime {
  private subscriptionExhaustedUntil = new Map<AgentId, number>();
  agents: AgentInfo[] = [];
  images: ImageService;
  // Social networks of the projects; set by the app, absent in some tests.
  social?: SocialService;
  // The projects' Discord bots, like social.
  discord?: DiscordService;
  // Internal interactive browser exposed to UI and MCP codebit_browser.
  browser?: BrowserService;
  // The user's secrets, given to every agent session; set by the app.
  secrets?: SecretVault;
  // What an agent sees of the image it made: the app sends a reduced copy,
  // which costs less context; tests get the PNG itself.
  imagePreview = async (bytes: Buffer, _alpha: boolean) => ({
    mimeType: "image/png",
    data: bytes.toString("base64"),
  });
  // Posts and Discord actions waiting for the user's approval, by their
  // chat request id.
  private approvals = new Map<
    string,
    { taskId: string; resolve: (ok: boolean) => void }
  >();
  private sessions = new Map<string, AgentSession>();
  private contextCommands = new Set<string>();
  private reviews = new Map<string, { controller: AbortController; run: ReviewRun; requests: Map<string, string> }>();
  private handoffSummaries = new Map<string, HandoffSummary>();
  private planSaves = new Map<string, Promise<void>>();
  // Tool hooks of open Antigravity sessions, by their bridge key.
  private hooks = new Map<string, (input: any) => Promise<HookDecision>>();
  private quotaLoads = new Map<AgentId, Promise<AgentQuota>>();
  // Slash commands and skills by agent and folder, refreshed every few minutes.
  private commandCache = new Map<
    string,
    { at: number; list: Promise<AgentCommand[]> }
  >();
  private assistantIds = new Map<string, string>();
  // The thought entry being written, per task.
  private thoughtIds = new Map<string, string>();
  // Activity rows by tool call, so the call's outcome marks its row.
  private calls = new Map<string, Map<string, string>>();
  // Tasks whose turn ended while background work kept the session open.
  private parked = new Set<string>();
  // Tasks whose turn is being interrupted in the CLI.
  private stopping = new Set<string>();
  // Snapshots of the folder before the latest turn of tasks with a Revisor.
  private baselines = new Map<
    string,
    { dir: string; tree: Promise<string | undefined> }
  >();
  // Tasks whose finished turn is being compared with its snapshot.
  private comparing = new Map<string, object>();
  // Last chat that changed each file (by absolute path) and when each run
  // started, to warn when parallel chats in one folder change the same file.
  private edits = new Map<string, { taskId: string; at: number }>();
  private runStarts = new Map<string, number>();
  private warned = new Set<string>();
  private quick = new Map<
    string,
    {
      run: QuickRun;
      session?: AgentSession;
      timer?: NodeJS.Timeout;
    }
  >();
  // How long a parked session with no background work left waits for the
  // agent's report before closing.
  quietMs = 3000;
  private notifyTimer?: NodeJS.Timeout;
  readonly local: LocalModels;
  readonly skills: SkillVault;
  private disposed = false;
  private gitSaving?: Promise<GitSaveReport[]>;
  // Sessions of turns that run with nobody watching (the save before a shutdown).
  private unattended = new Set<AgentSession>();
  private detection?: Promise<AgentInfo[]>;
  private versionCheck = 0;
  private catalogLoads = new WeakMap<AgentInfo, Promise<AgentInfo>>();
  private catalogAbort = new AbortController();
  bridgeConfig: (
    taskId: string,
    kind: BridgeKind,
    env?: Record<string, string>,
  ) => any = () => ({});
  revokeBridge: (taskId: string) => void = () => {};
  // Asks for the user's attention: a Windows notification while the window
  // is in the background.
  attention: (notice: {
    title: string;
    body: string;
    taskId?: string;
  }) => void = () => {};
  constructor(
    public store: Store,
    private emit: (event: AppEvent) => void,
    key: () => string | undefined,
  ) {
    this.local = new LocalModels(store.root, () => this.refresh());
    this.skills = new SkillVault(store);
    this.images = new ImageService(
      store.root,
      () => store.settings(),
      key,
      (taskId, message) => emit({ type: "image-progress", taskId, message }),
      () => this.agents.find((a) => a.id === "codex")?.selected,
      (name) => this.secrets?.value(name) || process.env[name],
    );
    // Plugins of Antigravity sessions from an earlier run, the channels of
    // the team conversations Codebit no longer has, and folder snapshots
    // made for the Revisor.
    for (const dir of ["antigravity", "channels", "review-snapshots"])
      void rm(join(store.root, dir), {
        recursive: true,
        force: true,
      }).catch(() => {});
  }
  refresh(taskId?: string) {
    this.emit({ type: "refresh", taskId });
  }
  async detect() {
    if (this.detection) return this.detection;
    this.detection = (async () => {
      const found = await discover(this.store.settings());
      if (this.disposed) return this.agents;
      this.catalogAbort.abort();
      this.catalogAbort = new AbortController();
      this.agents = found;
      this.refresh();
      // Discovery is immediately usable; catalogs populate independently.
      void Promise.allSettled(found.map((a) => this.auth(a.id)));
      return this.agents;
    })();
    try {
      return await this.detection;
    } finally {
      this.detection = undefined;
    }
  }
  // Agents may update their own CLI during a task (see the guidelines); pick up
  // the new version, catalog, commands and quota without restarting Codebit.
  async checkVersions() {
    if (this.detection || Date.now() - this.versionCheck < 60_000) return false;
    this.versionCheck = Date.now();
    const changed = await Promise.all(
      this.agents.map(async (a) => {
        if (!a.selected) return false;
        const version = await readVersion(a.selected).catch(() => undefined);
        return (
          !!version &&
          version !== "desconhecida" &&
          version !== a.selected.version
        );
      }),
    );
    if (this.disposed || !changed.includes(true)) return false;
    this.commandCache.clear();
    await this.detect();
    return true;
  }
  private keyRevisions = new Map<AgentId, number>();
  deepseekKeyChanged() { this.agentKeyChanged("deepseek"); }
  agentKeyChanged(agent: AgentId) {
    this.keyRevisions.set(agent, (this.keyRevisions.get(agent) ?? 0) + 1);
    const current = this.agents.find((a) => a.id === agent);
    if (!current) return;
    this.catalogLoads.delete(current);
    current.models = [];
    current.auth = "unknown";
    void this.auth(agent).catch(() => {});
  }
  async auth(id: string) {
    const current = this.agents.find((a) => a.id === id);
    if (!current) throw new Error("Agente não encontrado.");
    const pending = this.catalogLoads.get(current);
    if (pending) return pending;
    current.catalogStatus = "loading";
    current.catalogError = undefined;
    this.refresh();
    const revision = this.keyRevisions.get(current.id);
    const isCurrent = () =>
      !this.disposed &&
      this.agents.includes(current) &&
      revision === this.keyRevisions.get(current.id);
    const load = (async () => {
      try {
        if (current.id === "local") {
          if (!current.selected) throw new Error("Selecione o Codex CLI para executar as ferramentas do agente local.");
          const state = this.local.state();
          if (!state.enginePath) throw new Error("Instale o motor llama.cpp nas configurações do agente Local.");
          Object.assign(current, { auth: "ready", authMessage: "Modelo executado nesta máquina; sem login ou cobrança de inferência por API.", models: this.local.catalog(), catalogStatus: "ready" });
          return current;
        }
        if (current.id === "deepseek") {
          const key =
            this.secrets?.value("DEEPSEEK_API_KEY") ||
            process.env.DEEPSEEK_API_KEY;
          const models = await deepseekModels(key, this.catalogAbort.signal);
          if (isCurrent())
            Object.assign(current, {
              auth: "ready",
              authMessage:
                "Chave validada pela API oficial do DeepSeek. Cobrança por consumo.",
              models,
              catalogStatus: "ready",
            });
          return current;
        }
        if (current.id === "venice") {
          if (!current.selected)
            throw new Error(
              "O agente Venice roda no Codex CLI. Instale o Codex CLI ou selecione o executável dele.",
            );
          const key =
            this.secrets?.value("VENICE_API_KEY") ||
            process.env.VENICE_API_KEY;
          const models = await veniceTextModels(key, this.catalogAbort.signal);
          if (isCurrent())
            Object.assign(current, {
              auth: "ready",
              authMessage:
                "Chave validada pela API da Venice. Roda no Codex CLI; cobrança por consumo na Venice.",
              models,
              catalogStatus: "ready",
            });
          return current;
        }
        const values = this.secrets?.env(current.id) ?? {};
        let env = agentSessionEnv(current.id, values, "subscription");
        let checked = await checkAuth(current, env);
        const key =
          current.id === "codex"
            ? values.CODEX_API_KEY
            : current.id === "claude"
              ? values.CLAUDE_API_KEY
              : current.id === "antigravity"
                ? values.ANTIGRAVITY_API_KEY
                : undefined;
        if (checked.auth !== "ready" && key && current.selected) {
          env = agentSessionEnv(current.id, values, "api");
          checked = { ...checked, auth: "ready", authMessage: "Chave de API cadastrada. Ative Priorizar API na sessão ou entre na assinatura pelo CLI. A chave será validada na primeira mensagem." };
        }
        if (!isCurrent()) return current;
        Object.assign(current, checked);
        if (current.auth !== "ready" || !current.selected)
          throw new Error(current.authMessage || "Verifique o acesso ao CLI.");
        const models = await probeModels(
          { ...current.selected, env },
          this.store.root,
          this.catalogAbort.signal,
        );
        if (!isCurrent()) return current;
        if (!models.length)
          throw new Error(
            "O CLI não retornou modelos. Atualize o CLI ou informe um modelo manualmente.",
          );
        current.models = models;
        current.catalogStatus = "ready";
      } catch (e) {
        if (isCurrent()) {
          if (current.id === "local") {
            current.auth = "error";
            current.authMessage = "Configure o motor local e o Codex CLI nas configurações.";
            current.models = this.local.catalog();
          }
          if (current.id === "deepseek") {
            current.auth = "error";
            current.authMessage =
              "Verifique DEEPSEEK_API_KEY e a conexão com a API.";
            current.models = [];
          }
          if (current.id === "venice") {
            current.auth = "error";
            current.authMessage = current.selected
              ? "Verifique VENICE_API_KEY e a conexão com a API da Venice."
              : "O agente Venice roda no Codex CLI, que não foi encontrado.";
            current.models = [];
          }
          current.catalogStatus = "error";
          current.catalogError = this.redact((e as Error).message);
        }
      } finally {
        if (revision === this.keyRevisions.get(current.id))
          this.catalogLoads.delete(current);
        if (isCurrent()) this.refresh();
      }
      return current;
    })();
    this.catalogLoads.set(current, load);
    return load;
  }
  task(id: string) {
    return this.store.get<Task>("task", id);
  }
  updateTask(id: string, patch: Partial<Task>) {
    const old = this.task(id);
    const t = { ...old, ...patch, id, updatedAt: new Date().toISOString() };
    if (patch.agent && patch.agent !== old.agent) {
      // Each agent keeps its native session; the next message carries what
      // it missed while another agent was answering.
      const last = this.store
        .entries(id)
        .filter((e) =>
          !e.contextCommand && (e.kind === "user" || e.kind === "assistant"),
        )
        .at(-1);
      if (!old.contextPending) t.seen = { ...old.seen, [old.agent]: last?.id };
      t.nativeIds = { ...old.nativeIds, [old.agent]: old.nativeId };
      t.nativeId = t.nativeIds[patch.agent];
      t.agentModels = {
        ...old.agentModels,
        [old.agent]: { model: old.model, effort: old.effort, modelInfo: old.modelInfo },
      };
      const saved = t.agentModels[patch.agent];
      t.model =
        patch.model ?? saved?.model ?? this.store.settings().defaultModels[patch.agent] ?? "";
      t.effort = patch.effort ?? (patch.model === undefined ? saved?.effort : "") ?? "";
      t.modelInfo = patch.model === undefined ? saved?.modelInfo : undefined;
      t.contextPending = true;
    }
    if (patch.model !== undefined || (patch.agent && patch.agent !== old.agent)) {
      const models = this.agents.find((a) => a.id === t.agent)?.models ?? [];
      const selected = selectedTaskModel(t, models);
      t.modelInfo = selected;
      if (selected && t.agent === "claude") {
        t.model = pinnedClaudeModel(selected);
        t.modelInfo = models.find((m) => m.id === t.model) ?? { ...selected, id: t.model };
      }
    }
    // Usage belongs to the agent and model that reported it.
    if (t.agent !== old.agent || t.model !== old.model) t.context = undefined;
    if (patch.model !== undefined || patch.effort !== undefined) {
      const model = selectedTaskModel(t, this.agents.find((a) => a.id === t.agent)?.models);
      if (t.effort && !model?.efforts?.includes(t.effort)) {
        if (patch.effort)
          throw new Error(
            "Este esforço não está disponível para o modelo selecionado.",
          );
        t.effort = "";
      }
    }
    if (patch.orchestrator && old.orchestratorParentId) {
      throw new Error(
        "Sub-sessões não podem ativar o modo Orquestrador.",
      );
    }
    if (
      (patch.skillIds !== undefined &&
        JSON.stringify(patch.skillIds) !== JSON.stringify(old.skillIds)) ||
      (patch.orchestrator !== undefined &&
        !!patch.orchestrator !== !!old.orchestrator)
    ) {
      if ((patch.skillIds as any) === null) delete t.skillIds;
      if (patch.orchestrator === false) delete t.orchestrator;
      // Refresh standby session so updated skill/orchestrator MCPs apply next turn.
      const standby = this.sessions.get(id);
      if (standby && !this.busyTask(id)) {
        this.sessions.delete(id);
        this.revokeBridge(id);
        standby.close();
      }
    }
    this.store.put("task", t);
    if (patch.archived === true && !old.archived) {
      void this.cleanTaskScratch(id).catch(() => {});
    }
    this.refresh(id);
    return t;
  }
  taskScratchDir(taskId: string) {
    const root = process.env.CODEBIT_SCRATCH_ROOT?.trim();
    return root ? join(resolve(root), taskId) : undefined;
  }
  async cleanTaskScratch(taskId: string) {
    const dir = this.taskScratchDir(taskId);
    if (!dir) return { cleaned: false };
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return { cleaned: true, path: dir };
  }
  async project(path: string) {
    const resolved = await realpath(path);
    const old = this.store
      .all<Project>("project")
      .find((p) => p.path.toLowerCase() === resolved.toLowerCase());
    if (old) {
      if (old.hidden) {
        const visible: Project = { ...old, hidden: false };
        this.store.put("project", visible);
        this.refresh();
        return visible;
      }
      return old;
    }
    if (!(await stat(resolved)).isDirectory())
      throw new Error("Selecione uma pasta de projeto.");
    const p: Project = {
      id: randomUUID(),
      name: basename(resolved),
      path: resolved,
      git: await isGit(resolved),
      trusted: false,
    };
    this.store.put("project", p);
    this.refresh();
    return p;
  }
  // Where projects created by name live. On the cloud VM it is a folder in
  // Google Drive; the bootstrap only sets it when the Drive is really mounted.
  projectsDir() {
    return process.env.CODEBIT_PROJECTS_DIR?.trim() || undefined;
  }
  // A project created by name: Codebit owns the folder, which only receives
  // deliveries. An existing folder of that name is taken over as it is, so a
  // project survives even when the database comes back from an older backup.
  async createProject(name: string) {
    const root = this.projectsDir();
    if (!root || !(await stat(root).catch(() => undefined))?.isDirectory())
      throw new Error(
        "Criar um projeto pelo nome exige a pasta de projetos do Codebit, que existe na VM da nuvem com o Google Drive montado.",
      );
    const folder = projectFolderName(name);
    await mkdir(join(root, folder), { recursive: true });
    const resolved = await realpath(join(root, folder));
    const old = this.store
      .all<Project>("project")
      .find((p) => p.path.toLowerCase() === resolved.toLowerCase());
    if (old) {
      if (!old.hidden && old.deliveries) return old;
      const visible: Project = { ...old, hidden: false, deliveries: true };
      this.store.put("project", visible);
      this.refresh();
      return visible;
    }
    const p: Project = {
      id: randomUUID(),
      name: folder,
      path: resolved,
      git: false,
      // Created here by the user, and conversations do not run inside it.
      trusted: true,
      deliveries: true,
    };
    this.store.put("project", p);
    this.refresh();
    return p;
  }
  private findProject(id: string | undefined) {
    if (!id) return undefined;
    try {
      return this.store.get<Project>("project", id);
    } catch {
      return undefined;
    }
  }
  // A conversation works in the project folder, except when there is no
  // project or the project only receives deliveries: then in a folder of its own.
  private worksInProject(p: Project | undefined): p is Project {
    return !!p && !p.deliveries;
  }
  async projectDeliveries(projectId: string) {
    const project = this.store.get<Project>("project", projectId);
    if (!project.deliveries)
      throw new Error("Este projeto não é uma área de entregas.");
    const listing = await listDeliveries(project.id, project.path);
    const notes = new Map(
      this.store
        .all<DeliveryNote>("delivery-note")
        .filter((n) => n.projectId === project.id)
        .map((n) => [n.id, n]),
    );
    for (const item of listing.items) {
      const note = notes.get(deliveryNoteId(project.id, item));
      if (note?.note) item.note = note.note;
      if (note?.taskId) item.taskId = note.taskId;
    }
    return listing;
  }
  // The codebit_project tools: the only way a file enters a delivery project.
  async projectTool(taskId: string, call: { tool: string; args: any }) {
    const task = this.task(taskId);
    const project = this.findProject(task.projectId);
    if (!project?.deliveries)
      throw new Error("Esta conversa não está em um projeto de entregas.");
    const reply = (value: unknown) => ({
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    });
    if (call.tool === "project_deliveries")
      return reply(await this.projectDeliveries(project.id));
    if (call.tool !== "project_deliver")
      throw new Error("Ferramenta desconhecida.");
    const file = String(call.args?.file ?? "").trim();
    if (!file) throw new Error("Informe o arquivo a entregar em file.");
    const { delivery, removed } = await deliverFile(project.path, {
      source: isAbsolute(file) ? file : resolve(task.cwd, file),
      name: call.args?.name,
      group: call.args?.kind,
    });
    const note = String(call.args?.note ?? "").trim().slice(0, 500);
    const noteId = deliveryNoteId(project.id, delivery);
    const previousNoteId = delivery.previous
      ? deliveryNoteId(project.id, {
          ...delivery,
          version: delivery.previous.version,
        })
      : "";
    this.store.put<DeliveryNote>("delivery-note", {
      id: noteId,
      projectId: project.id,
      taskId,
      note,
      createdAt: delivery.updatedAt,
    });
    // Notes follow the files: only the current and the previous version remain.
    const mine = `${project.id}|${delivery.group}|${delivery.name}|`;
    for (const old of this.store.all<DeliveryNote>("delivery-note"))
      if (old.id.startsWith(mine) && old.id !== noteId && old.id !== previousNoteId)
        this.store.delete("delivery-note", old.id);
    if (note) delivery.note = note;
    this.entry(
      taskId,
      "activity",
      `Entrega registrada em ${project.name}: ${delivery.file}` +
        (delivery.previous
          ? ` (anterior mantida: v${delivery.previous.version})`
          : ""),
    );
    return reply({
      delivered: delivery,
      project: project.path,
      removedFromProject: removed,
      message:
        `"${delivery.name}" está no projeto como v${delivery.version}.` +
        (delivery.previous
          ? ` A v${delivery.previous.version} foi mantida como versão anterior.`
          : "") +
        (removed.length ? " Versões mais antigas saíram do projeto." : ""),
    });
  }
  async createTask(input: {
    projectId?: string;
    title: string;
    agent: AgentId;
    model?: string;
    effort?: string;
    mode?: Task["mode"];
    worktree?: boolean;
    gamingBenchBatch?: Task["gamingBenchBatch"];
    skillIds?: string[];
    skillTestId?: string;
    orchestrator?: boolean;
    orchestratorParentId?: string;
    orchestratorRole?: string;
    nativeSubagents?: boolean;
    studio?: Task["studio"];
    parentId?: string;
    // An existing folder, for a saved prompt's run kept as a conversation.
    cwd?: string;
  }) {
    const p = input.projectId
      ? this.store.get<Project>("project", input.projectId)
      : undefined;
    const id = randomUUID();
    // Conversations without a project work in a folder owned by Codebit.
    let cwd =
      input.cwd ??
      (this.worksInProject(p) ? p.path : join(this.store.root, "scratch", id));
    if (!this.worksInProject(p) && !input.cwd)
      await mkdir(cwd, { recursive: true });
    if (input.worktree) {
      if (!p?.git) throw new Error("Worktrees exigem um projeto Git.");
      cwd = join(this.store.root, "worktrees", id);
      await mkdir(join(this.store.root, "worktrees"), { recursive: true });
      await createWorktree(p.path, cwd, id);
    }
    const now = new Date().toISOString();
    const task: Task = {
      id,
      projectId: p?.id ?? "",
      title: input.title || "Nova tarefa",
      agent: input.agent,
      model: input.model ?? this.store.settings().defaultModels[input.agent],
      effort: input.effort ?? "",
      cwd,
      worktree: !!input.worktree,
      mode: input.mode ?? this.store.settings().defaultMode ?? "bypass",
      status: "idle",
      archived: false,
      createdAt: now,
      updatedAt: now,
      images: { ...defaultImages },
      parentId: input.parentId,
      gamingBenchBatch: input.gamingBenchBatch,
      ...(input.skillIds !== undefined ? { skillIds: input.skillIds } : {}),
      ...(input.skillTestId ? { skillTestId: input.skillTestId } : {}),
      ...(input.orchestrator && !input.orchestratorParentId
        ? { orchestrator: true }
        : {}),
      ...(input.orchestratorParentId
        ? { orchestratorParentId: input.orchestratorParentId }
        : {}),
      ...(input.orchestratorRole
        ? { orchestratorRole: input.orchestratorRole }
        : {}),
      ...(input.nativeSubagents !== undefined
        ? { nativeSubagents: input.nativeSubagents }
        : {}),
      ...(input.studio ? { studio: input.studio } : {}),
    };
    this.store.put("task", task);
    this.refresh();
    return task;
  }
  private trackCall(taskId: string, call: string | undefined, entryId: string) {
    if (!call) return;
    const calls = this.calls.get(taskId) ?? new Map<string, string>();
    this.calls.set(taskId, calls);
    calls.set(call, entryId);
  }
  // Marks the activity row of a finished tool call as a success or failure.
  private settleCall(taskId: string, call: string | undefined, ok: boolean) {
    const entryId = call && this.calls.get(taskId)?.get(call);
    if (!entryId) return;
    this.calls.get(taskId)!.delete(call);
    try {
      const entry = this.store.get<Entry>("entry", entryId);
      this.store.put("entry", { ...entry, ok });
      this.refresh(taskId);
    } catch {}
  }
  entry(
    taskId: string,
    kind: Entry["kind"],
    text: string,
    extra: Partial<Entry> = {},
  ) {
    const entry: Entry = {
      ...extra,
      id: randomUUID(),
      taskId,
      kind,
      text: this.redact(text),
      createdAt: new Date().toISOString(),
    };
    this.store.put("entry", entry);
    this.refresh(taskId);
    return entry;
  }
  async attach(taskId: string, paths: string[]) {
    const saved: string[] = [];
    for (const path of paths) {
      const info = await stat(path);
      // Videos go to the agents as a path, never read into memory, so they
      // may be larger than the other attachments.
      const video = /[.](mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpe?g|3gp)$/i.test(
        path,
      );
      if (
        !info.isFile() ||
        info.size > (video ? 100 * 1024 * 1024 : 20_000_000)
      )
        throw new Error(
          video
            ? "Vídeos anexados devem ter até 100 MB."
            : "Anexos devem ser arquivos de até 20 MB (vídeos, até 100 MB).",
        );
      saved.push(
        await this.saveAttachment(taskId, basename(path), (target) =>
          copyFile(path, target),
        ),
      );
    }
    return saved;
  }
  // Images pasted into the composer arrive as bytes instead of a file path.
  async attachData(taskId: string, name: string, bytes: Buffer) {
    if (!bytes.length || bytes.length > 20_000_000)
      throw new Error("Anexos devem ser arquivos de até 20 MB.");
    return this.saveAttachment(taskId, basename(name), (target) =>
      writeFile(target, bytes),
    );
  }
  private async saveAttachment(
    taskId: string,
    name: string,
    write: (target: string) => Promise<void>,
  ) {
    this.task(taskId);
    const folder = join(this.store.root, "attachments", taskId);
    await mkdir(folder, { recursive: true });
    const safeName =
      basename(name)
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .replace(/^\.+/, "")
        .trim() || "anexo.png";
    const target = join(folder, randomUUID() + "-" + safeName);
    await write(target);
    this.store.put("attachment", { id: target, taskId, path: target });
    return target;
  }
  trusted(t: Task) {
    return (
      !t.projectId || this.store.get<Project>("project", t.projectId).trusted
    );
  }
  // Tasks on the multitask board, in the order they were placed there.
  board(): BoardCard[] {
    return this.store
      .all<Task>("task")
      .filter((t) => t.boardAt && !t.archived)
      .sort((a, b) => a.boardAt!.localeCompare(b.boardAt!))
      .map((task) => {
        // Only the end of each conversation: the board is read on every
        // streamed update of any of its tasks.
        const recent = this.store.tail(task.id, 8, ["request", "thought"]);
        const image = recent.findLast((e) => e.kind === "image");
        return {
          task,
          entries: [...recent, ...this.store.openRequests(task.id)],
          artifact: image?.artifactId
            ? this.store
                .artifacts(task.id)
                .find((a) => a.id === image.artifactId)
            : undefined,
        };
      });
  }
  setBoard(taskId: string, on: boolean) {
    return this.updateTask(taskId, {
      boardAt: on
        ? (this.task(taskId).boardAt ?? new Date().toISOString())
        : undefined,
    });
  }
  // Creates a task on the board from a first message and starts it.
  async startOnBoard(input: {
    projectId?: string;
    agent: AgentId;
    worktree?: boolean;
    text: string;
  }) {
    if (!input.text.trim()) throw new Error("Descreva a tarefa.");
    const p = input.projectId
      ? this.store.get<Project>("project", input.projectId)
      : undefined;
    if (p && !p.trusted)
      throw new Error(
        "Confie no projeto antes de iniciar tarefas nele. Abra uma tarefa do projeto e confirme a confiança.",
      );
    if (!this.agents.find((a) => a.id === input.agent)?.selected)
      throw new Error("Configure o executável do agente em Configurações.");
    const t = await this.createTask({
      projectId: p?.id,
      agent: input.agent,
      worktree: input.worktree,
      title: input.text.trim().split("\n")[0].slice(0, 60),
    });
    try {
      this.setBoard(t.id, true);
      await this.send(t.id, input.text);
      return this.task(t.id);
    } catch (e) {
      await this.deleteTask(t.id, !!input.worktree).catch(() => {});
      throw e;
    }
  }
  private validateMessage(taskId: string, text: string, attachments: string[]) {
    for (const path of attachments)
      if (this.store.get<any>("attachment", path).taskId !== taskId)
        throw new Error("Anexo não pertence a esta tarefa.");
    if (!text.trim() && !attachments.length)
      throw new Error("Digite uma mensagem.");
  }
  // Messages typed while the agent works wait in the task and go out in order.
  enqueue(taskId: string, text: string, attachments: string[] = []) {
    this.validateMessage(taskId, text, attachments);
    const item: QueuedMessage = {
      id: randomUUID(),
      text,
      attachments,
      createdAt: new Date().toISOString(),
    };
    this.updateTask(taskId, {
      queue: [...(this.task(taskId).queue ?? []), item],
    });
    this.sendNext(taskId);
    return item;
  }
  // Edits and reorders queued messages; items left out are removed.
  setQueue(taskId: string, items: { id: string; text: string }[]) {
    const queue = this.task(taskId).queue ?? [];
    return this.updateTask(taskId, {
      queue: items.map((i) => {
        const old = queue.find((q) => q.id === i.id);
        if (!old) throw new Error("Mensagem da fila não encontrada.");
        if (!i.text.trim() && !old.attachments.length)
          throw new Error("A mensagem não pode ficar vazia.");
        return { ...old, text: i.text };
      }),
    });
  }
  // Sends a queued message now: directly when idle, into the response in
  // progress when the CLI supports it, otherwise first in line.
  async sendQueued(taskId: string, itemId: string) {
    if (this.handoffSummaries.has(taskId))
      throw new Error("Aguarde a geração do prompt de transferência terminar.");
    const t = this.task(taskId);
    const item = t.queue?.find((q) => q.id === itemId);
    if (!item) throw new Error("Mensagem da fila não encontrada.");
    const rest = t.queue!.filter((q) => q !== item);
    const restore = () =>
      this.updateTask(taskId, {
        queue: [item, ...(this.task(taskId).queue ?? [])],
      });
    const session = this.sessions.get(taskId);
    if (!["running", "waiting", "queued"].includes(t.status)) {
      this.updateTask(taskId, { queue: rest });
      await this.send(taskId, item.text, item.attachments).catch((e) => {
        restore();
        throw e;
      });
      return "sent";
    }
    if (t.status === "running" && session?.steer && !this.reviews.has(taskId)) {
      // Out of the queue first, so the end of the response cannot send it too.
      this.updateTask(taskId, { queue: rest });
      const steered = await session.steer(item.text, item.attachments).then(
        () => true,
        () => false,
      );
      if (steered) {
        this.assistantIds.delete(taskId);
        this.thoughtIds.delete(taskId);
        this.entry(taskId, "user", item.text, {
          attachments: item.attachments,
        });
        return "steered";
      }
      // The response ended before the message got in: it goes out next.
      restore();
      this.sendNext(taskId);
      return "next";
    }
    this.updateTask(taskId, { queue: [item, ...rest] });
    return "next";
  }
  private sendNext(taskId: string) {
    const t = this.task(taskId);
    const [item, ...rest] = t.queue ?? [];
    if (
      !item || this.disposed || this.handoffSummaries.has(taskId) ||
      t.status !== "idle" || !this.trusted(t)
    )
      return;
    this.updateTask(taskId, { queue: rest });
    this.send(taskId, item.text, item.attachments).catch((e) => {
      this.updateTask(taskId, {
        queue: [item, ...(this.task(taskId).queue ?? [])],
      });
      this.entry(
        taskId,
        "error",
        `A próxima mensagem da fila não foi enviada: ${e.message}`,
      );
    });
  }
  async send(taskId: string, text: string, attachments: string[] = []) {
    return this.sendMessage(taskId, text, attachments);
  }
  private async sendMessage(
    taskId: string,
    text: string,
    attachments: string[],
    handoff?: HandoffSummary,
  ) {
    let t = this.task(taskId);
    const contextCommand =
      !handoff && t.agent === "claude" && !attachments.length &&
      /^\/(?:compact|context)(?:\s|$)/.test(text.trim());
    if (this.handoffSummaries.has(taskId) && !handoff)
      throw new Error("Aguarde a geração do prompt de transferência terminar.");
    if (["running", "waiting", "queued"].includes(t.status))
      throw new Error("Aguarde ou interrompa a execução atual.");
    if (!this.trusted(t))
      throw new Error(
        "Confirme a confiança no projeto antes de executar seus CLIs e extensões.",
      );
    if (!this.agents.find((a) => a.id === t.agent)?.selected)
      throw new Error("Configure o executável do agente em Configurações.");
    if (
      t.cwd &&
      !existsSync(t.cwd) &&
      t.projectId &&
      !resolve(t.cwd).startsWith(resolve(this.store.root))
    )
      throw new Error(
        `A pasta de trabalho da tarefa não foi encontrada: ${t.cwd}. Restaure a pasta ou crie uma nova tarefa.`,
      );
    const needsVersion = t.agent === "claude" && isClaudeModelAlias(t.model);
    if ((t.effort || needsVersion) && !contextCommand) {
      let agent = this.agents.find((a) => a.id === t.agent)!;
      if (agent.catalogStatus !== "ready") agent = await this.auth(t.agent);
      if (agent.catalogStatus !== "ready")
        throw new Error(
          "Não foi possível verificar o modelo e o esforço. Atualize a lista de modelos e tente novamente.",
        );
      const selected = selectedTaskModel(t, agent.models);
      if (needsVersion && (!selected || pinnedClaudeModel(selected) === t.model))
        throw new Error(`O CLI não informou a versão do modelo ${t.model}. Atualize o catálogo ou selecione o identificador completo para evitar uma troca automática.`);
      if (
        t.effort && !selected?.efforts?.includes(t.effort)
      )
        throw new Error(
          "O esforço salvo não está disponível neste modelo. Selecione outro esforço antes de enviar.",
        );
    }
    this.validateMessage(taskId, text, attachments);
    if (handoff && this.handoffSummaries.get(taskId) !== handoff)
      throw new Error("Geração do prompt de transferência cancelada.");
    if (this.handoffSummaries.has(taskId) && !handoff)
      throw new Error("Aguarde a geração do prompt de transferência terminar.");
    // Catalog verification may yield while another send claims this task.
    if (
      this.disposed ||
      ["running", "waiting", "queued"].includes(this.task(taskId).status)
    )
      throw new Error("Aguarde ou interrompa a execução atual.");
    // Resolve legacy aliases once, before opening the process, then keep that
    // exact version even if later catalogs resolve the alias differently.
    const latest = this.task(taskId);
    if (latest.agent !== t.agent || latest.model !== t.model || latest.effort !== t.effort)
      throw new Error("A seleção de agente, modelo ou esforço mudou durante a verificação. Envie a mensagem novamente.");
    t = latest;
    if (t.model && !contextCommand)
      this.updateTask(taskId, { model: t.model });
    this.entry(
      taskId,
      handoff ? "activity" : "user",
      handoff ? "Preparando o prompt de transferência com a IA desta sessão." : text,
      { attachments, contextCommand: contextCommand || undefined },
    );
    // Tasks run right away, including several chats in the same folder.
    const task = this.updateTask(taskId, { status: "running" });
    if (contextCommand) this.contextCommands.add(taskId);
    if (!contextCommand) {
      this.runStarts.set(taskId, Date.now());
      this.setBaseline(
        taskId,
        !handoff && task.mode !== "plan" && this.reviewer(task).enabled
          ? task.cwd
          : undefined,
      );
    }
    void this.run(task, {
      text,
      attachments,
      purpose: handoff ? "handoff" : contextCommand ? "context-command" : "message",
    }).catch((e) => {
      // Stopped and deleted meanwhile: nothing left to report on.
      if (
        this.disposed ||
        (handoff && this.handoffSummaries.get(taskId) !== handoff) ||
        !this.store.all<Task>("task").some((t) => t.id === taskId)
      )
        return;
      const status = this.task(taskId).status;
      if (status === "running" || status === "waiting") {
        const pending = this.handoffSummaries.get(taskId);
        if (pending) pending.error = e.message;
        this.entry(taskId, "error", e.message);
        this.finish(taskId, "failed");
      }
    });
  }
  private async run(
    task: Task,
    job: {
      text: string;
      attachments: string[];
      purpose?: "message" | "handoff" | "context-command";
    },
  ) {
    const agent = this.agents.find((a) => a.id === task.agent);
    const installation = agent?.selected;
    if (!installation) throw new Error("CLI não encontrado.");
    // With a Revisor, the folder is read before the agent changes it.
    const baseline = this.baselines.get(task.id);
    if (baseline) {
      await baseline.tree;
      // Interrupted meanwhile.
      if (
        this.disposed ||
        this.baselines.get(task.id) !== baseline ||
        this.task(task.id).status !== "running"
      )
        return;
    }
    // A session kept open for background work takes the next message; its
    // settings cannot change meanwhile (see "task.update").
    const live = this.parked.delete(task.id)
      ? this.sessions.get(task.id)
      : undefined;
    const session = live ??
      this.openSession(
        job.purpose === "context-command" ? { ...task, effort: "" } : task,
        installation,
      );
    let text =
      task.images.inputImage && job.purpose === "message"
        ? `${job.text}\n\nImagem de referência selecionada pelo usuário. Para editar pelo MCP codebit_images, use este identificador em inputImage: ${task.images.inputImage}`
        : job.text;
    if (task.contextPending && job.purpose !== "context-command") {
      if (job.purpose !== "handoff" || task.nativeId)
        text = this.missedContext(
          task,
          job.purpose === "handoff" ? Infinity : 24000,
          job.purpose !== "handoff",
        ) + text;
      this.updateTask(task.id, { contextPending: false });
    }
    await session.send(text, job.attachments);
    if (live) return;
    void session
      .models()
      .then((models) => {
        const a = this.agents.find((a) => a.id === task.agent);
        if (!this.disposed && a?.selected === installation && models.length) {
          a.models = models;
          a.catalogStatus = "ready";
          a.catalogError = undefined;
          this.refresh();
        }
      })
      .catch(() => {});
  }
  private openSession(task: Task, installation: Installation) {
    const selectedModel = this.agents
      .find((a) => a.id === task.agent)
      ?.models.find((m) => m.id === task.model);
    // Codex and Antigravity overrides persist in native threads/sessions. Reapply
    // the catalog default when the user clears an explicit effort, including after resuming.
    const sessionTask =
      (codexCli(task.agent) || task.agent === "antigravity") &&
      !task.effort &&
      selectedModel?.defaultEffort
        ? { ...task, effort: selectedModel.defaultEffort }
        : task;
    const activeSkills = this.skills.activeForTask(sessionTask);
    const mcp = mcpFor(
      task.agent,
      this.store.settings().mcp,
      {
        codebit_images: this.bridgeConfig(task.id, "images"),
        ...(activeSkills.length
          ? { codebit_skills: this.bridgeConfig(task.id, "skills") }
          : {}),
        ...(task.orchestrator && !task.orchestratorParentId
          ? { codebit_orchestrator: this.bridgeConfig(task.id, "orchestrator") }
          : {}),
        ...(task.projectId && this.social?.accounts(task.projectId).length
          ? { codebit_social: this.bridgeConfig(task.id, "social") }
          : {}),
        ...(task.projectId && this.discord?.connection(task.projectId)
          ? { codebit_discord: this.bridgeConfig(task.id, "discord") }
          : {}),
        ...(this.browser
          ? { codebit_browser: this.bridgeConfig(task.id, "browser") }
          : {}),
        ...(this.findProject(task.projectId)?.deliveries
          ? { codebit_project: this.bridgeConfig(task.id, "project") }
          : {}),
      },
      this.secrets
        ? agentSessionEnv(
            task.agent,
            this.secrets.env(task.agent),
            task.apiPriority?.[task.agent as "codex" | "claude" | "antigravity"]
              ? "api"
              : "subscription",
          )
        : undefined,
    );
    const session = this.createSession(installation, sessionTask, mcp, (e) => {
      if (this.sessions.get(task.id) === session) this.handle(task.id, e);
    });
    this.sessions.set(task.id, session);
    return session;
  }
  reviewHistory(taskId: string) {
    this.task(taskId);
    return this.store
      .all<ReviewRun>("review")
      .filter((r) => r.taskId === taskId);
  }
  private installed() {
    return this.agents.filter((a) => a.selected).map((a) => a.id);
  }
  private reviewer(task: Task) {
    return reviewerFor(task, this.store.settings(), this.installed());
  }
  // The folder as it is before a turn, for the Revisor to see what the turn
  // changed. Kept until the task's next message, for a review asked later.
  private setBaseline(taskId: string, cwd?: string) {
    const old = this.baselines.get(taskId);
    if (old) void rm(old.dir, { recursive: true, force: true }).catch(() => {});
    this.baselines.delete(taskId);
    if (!cwd) return;
    const dir = join(this.store.root, "review-snapshots", randomUUID());
    const baseline = { dir, tree: snapshotTree(cwd, dir) };
    this.baselines.set(taskId, baseline);
    return baseline;
  }
  // What the latest turn changed: the files and, in a Git folder, the diff
  // since the turn began. Undefined when nothing changed.
  private async turnChanges(taskId: string): Promise<TurnChanges | undefined> {
    const task = this.task(taskId);
    // Files the agent's edit tools reported; shell commands are not there.
    const reported = [...this.edits.entries()]
      .filter(
        ([, e]) =>
          e.taskId === taskId &&
          e.at >= (this.runStarts.get(taskId) ?? Infinity),
      )
      .map(([path]) => path);
    const baseline = this.baselines.get(taskId);
    const from = await baseline?.tree;
    const to = baseline && from && (await snapshotTree(task.cwd, baseline.dir));
    if (baseline && from && to && to !== from) {
      const diff = await treeDiff(task.cwd, baseline.dir, from, to).catch(
        () => undefined,
      );
      if (diff?.files.length) return diff;
    }
    return reported.length ? { files: reported } : undefined;
  }
  private completeMessage(taskId: string) {
    const task = this.task(taskId);
    if (
      this.handoffSummaries.has(taskId) ||
      this.contextCommands.has(taskId) ||
      task.mode === "plan" ||
      !this.reviewer(task).enabled
    ) {
      this.finish(taskId, "idle");
      return;
    }
    // The comparison takes a moment: meanwhile the task takes no message,
    // also when background work had left it idle.
    const token = {};
    this.comparing.set(taskId, token);
    this.parked.delete(taskId);
    if (task.status !== "running") this.updateTask(taskId, { status: "running" });
    void this.turnChanges(taskId)
      .catch(() => undefined)
      .then((changes) => {
        // Interrupted, failed or resumed by the agent meanwhile.
        if (this.disposed || this.comparing.get(taskId) !== token) return;
        this.comparing.delete(taskId);
        // An answer that changed no file has nothing to review.
        if (changes)
          try {
            this.startReview(taskId, true, changes);
            return;
          } catch (e) {
            this.entry(
              taskId,
              "warning",
              `A entrega terminou, mas a revisão não iniciou: ${(e as Error).message}`,
            );
          }
        this.finish(taskId, "idle");
      });
  }
  // A review the user asked for, of the latest delivery.
  async review(taskId: string) {
    this.task(taskId);
    const changes = await this.turnChanges(taskId).catch(() => undefined);
    return this.startReview(taskId, false, changes);
  }
  startReview(
    taskId: string,
    automatic = false,
    changes?: TurnChanges,
  ): ReviewRun {
    const parent = this.task(taskId);
    if (
      this.reviews.has(taskId) ||
      (!automatic &&
        !["idle", "interrupted", "failed"].includes(parent.status)) ||
      parent.background ||
      this.handoffSummaries.has(taskId)
    )
      throw new Error("Aguarde a tarefa terminar antes de revisar.");
    if (!this.trusted(parent))
      throw new Error("Confirme a confiança no projeto antes de revisar.");
    const entries = this.store.entries(taskId);
    const sourceIndex = entries.findLastIndex(
      (e) => e.kind === "user" && !e.contextCommand,
    );
    const source = entries[sourceIndex];
    const reply = entries.findLast(
      (e, index) =>
        index > sourceIndex && e.kind === "assistant" &&
        !e.reviewId && !e.contextCommand,
    );
    if (!source || !reply?.text.trim())
      throw new Error("Ainda não há uma entrega para revisar.");
    const config = { ...this.reviewer(parent) };
    const agent = this.agents.find((a) => a.id === config.agent);
    if (!agent?.selected)
      throw new Error(
        `Configure ${agentNames[config.agent]} para usar o Revisor.`,
      );
    if (
      config.effort &&
      !agent.models
        .find((m) => m.id === config.model)
        ?.efforts?.includes(config.effort)
    )
      throw new Error(
        "O esforço do Revisor não está disponível no modelo escolhido.",
      );
    this.sessions.get(taskId)?.close();
    this.sessions.delete(taskId);
    this.parked.delete(taskId);
    this.assistantIds.delete(taskId);
    this.thoughtIds.delete(taskId);
    this.revokeBridge(taskId);
    const review: ReviewRun = {
      id: randomUUID(),
      taskId,
      sourceEntryId: source.id,
      replyEntryId: reply.id,
      config,
      status: "running",
      text: "",
      startedAt: new Date().toISOString(),
    };
    const state = {
      controller: new AbortController(),
      run: review,
      requests: new Map<string, string>(),
    };
    this.reviews.set(taskId, state);
    const save = () => {
      if (this.disposed || this.reviews.get(taskId) !== state) return;
      this.store.put("review", review);
      this.updateTask(taskId, { review });
    };
    this.updateTask(taskId, {
      status: "running",
      seen: automatic || !parent.contextPending
        ? { ...parent.seen, [parent.agent]: reply.id }
        : parent.seen,
    });
    save();
    this.entry(
      taskId,
      "activity",
      `Revisor · ${agentNames[config.agent]} · ${config.model || "padrão"} · validando a entrega`,
    );
    const changed = changes?.diff
      ? `Alterações deste turno, pela comparação da pasta antes e depois dele (arquivos ignorados pelo Git ficam fora):\n${changes.files.join("\n")}\n\nDiff do turno${changes.truncated ? " (truncado; leia os arquivos para o restante)" : ""}:\n${changes.diff}`
      : `Arquivos reportados durante a execução (lista pode ser incompleta):\n${changes?.files.join("\n") || "Não informados. Inspecione a pasta conforme necessário."}`;
    // Request and delivery are included in full below; do not send them
    // twice. Earlier reports are useful when the user asks for fixes.
    const context = this.transcript(
      entries.slice(0, sourceIndex)
        .filter(e => e.kind === "user" || e.kind === "assistant")
        .slice(-6),
    ).slice(-12000);
    const task: Task = {
      ...parent,
      agent: config.agent,
      model: config.model,
      effort: config.effort,
      id: `${taskId}#review-${review.id}`,
      mode: "plan",
      nativeId: undefined,
      nativeIds: undefined,
      contextPending: false,
      reviewer: undefined,
      review: undefined,
      // One reading pass: the review does not delegate.
      nativeSubagents: false,
    };
    const prompt = `Revise a entrega concluída nesta pasta. Não implemente, não altere arquivos, não delegue e não peça ao usuário que coordene outros agentes. Inspecione os arquivos reais e execute apenas verificações compatíveis com leitura. Não confie somente no relato do autor.\n\nPedido do usuário:\n${source.text}\n\nEntrega do agente principal:\n${reply.text}\n\nContexto recente:\n${context}\n\n${changed}\n\nCritérios adicionais do usuário:\n${config.instructions || "Verificar atendimento ao pedido, erros, regressões e cobertura das verificações."}\n\nPublique um único parecer em português, em Markdown. Comece com Resultado: aprovado, requer correções ou inconclusivo. Liste achados concretos por gravidade com arquivo/linha ou evidência observada, o que verificou e o que não pôde verificar. Se houver correções, descreva-as; esta revisão termina no parecer. Não devolva JSON nem abra um ciclo de correção.`;
    let publishTimer: NodeJS.Timeout | undefined;
    const publish = () => {
      clearTimeout(publishTimer);
      publishTimer = undefined;
      save();
    };
    void reviewSession({
      prompt,
      attachments: source.attachments ?? [],
      signal: state.controller.signal,
      quietMs: this.quietMs,
      create: (emit) => {
        const session = this.createSession(agent.selected!, task, {}, emit, {
          instructions:
            "Você é o Revisor opcional do Codebit. Faça apenas uma validação independente, em modo somente leitura, e entregue um parecer em texto. Não altere arquivos nem delegue trabalho.",
        });
        this.sessions.set(taskId, session);
        return session;
      },
      receive: (event) => {
        if (this.disposed || this.reviews.get(taskId) !== state) return;
        if (event.type === "text") {
          review.text = this.redact(review.text + event.text);
          if (review.text.length > 100000) {
            review.error = "O parecer excedeu 100 mil caracteres.";
            state.controller.abort();
          } else if (!publishTimer) publishTimer = setTimeout(publish, 80);
        } else if (event.type === "activity") {
          this.entry(taskId, "activity", `Revisor · ${event.text}`);
        } else if (event.type === "request") {
          const id = `review-${randomUUID()}`;
          state.requests.set(id, event.request.id);
          this.entry(taskId, "request", `Revisor · ${event.request.title}`, {
            request: { ...event.request, id, plan: false },
          });
          this.updateTask(taskId, { status: "waiting" });
          this.notify(taskId, `Revisor: ${event.request.title}`);
        } else if (event.type === "quota")
          this.mergeQuota(config.agent, event.windows);
      },
    })
      .then(() => {
        if (!review.text.trim())
          throw new Error("O Revisor não retornou um parecer.");
        review.status = "completed";
      })
      .catch((e) => {
        review.status = state.controller.signal.aborted
          ? "interrupted"
          : "failed";
        review.error ??= (e as Error).message;
      })
      .finally(() => {
        clearTimeout(publishTimer);
        if (this.disposed || this.reviews.get(taskId) !== state) return;
        review.endedAt = new Date().toISOString();
        save();
        this.reviews.delete(taskId);
        this.sessions.delete(taskId);
        this.updateTask(taskId, { contextPending: true });
        if (review.status === "completed")
          this.entry(
            taskId,
            "assistant",
            `**Revisor · ${agentNames[config.agent]}**\n\n${review.text}`,
            { agent: config.agent, reviewId: review.id },
          );
        else
          this.entry(
            taskId,
            "warning",
            `A revisão ${review.status === "interrupted" ? "foi interrompida" : "falhou"}: ${review.error}`,
          );
        this.finish(
          taskId,
          review.status === "interrupted" ? "interrupted" : "idle",
        );
      });
    return review;
  }
  // Every agent process gets the user's secrets, and the agent learns their
  // names (never the values) along with the user's guidelines.
  private createSession(
    installation: Installation,
    task: Task,
    mcp: Record<string, any>,
    emit: (event: AgentEvent) => void,
    extra: { instructions?: string; authMode?: AccessMode } = {},
  ): AgentSession {
    if (
      (task.agent === "codex" ||
        task.agent === "claude" ||
        task.agent === "antigravity") &&
      !extra.authMode
    ) {
      const keyName =
        task.agent === "codex"
          ? "CODEX_API_KEY"
          : task.agent === "claude"
            ? "CLAUDE_API_KEY"
            : "ANTIGRAVITY_API_KEY";
      const hasKey = () => !!this.secrets?.value(keyName);
      const priority = !!task.apiPriority?.[task.agent];
      const exhausted = (this.subscriptionExhaustedUntil.get(task.agent) ?? 0) > Date.now();
      const mode: AccessMode = priority || (hasKey() && exhausted) ? "api" : "subscription";
      const report = (mode: AccessMode, reason: "priority" | "quota" | "default") => {
        const saved = this.store.all<Task>("task").find((t) => t.id === task.id);
        if (saved && saved.agent === task.agent)
          this.updateTask(task.id, { agentAccess: { agent: task.agent, mode, reason } });
      };
      if (mode === "subscription" || hasKey())
        report(mode, mode === "api" ? priority ? "priority" : "quota" : "default");
      return new SubscriptionFallback({
        task, mode, hasKey, emit,
        create: (authMode, sessionTask, receive) => this.createSession(installation, sessionTask, mcp, receive, { ...extra, authMode }),
        exhausted: (resetsAt) => {
          const windows = this.agents.find((a) => a.id === task.agent)?.quota?.windows ?? [];
          const known = windows.filter((w) => w.usedPercent >= 100 && w.resetsAt && w.resetsAt * 1000 > Date.now()).map((w) => w.resetsAt! * 1000);
          const until = Math.max(resetsAt ? resetsAt * 1000 : 0, ...known);
          this.subscriptionExhaustedUntil.set(task.agent, until > Date.now() ? until : Date.now() + 5 * 60_000);
        },
        changed: () => report("api", "quota"),
      });
    }
    // Without a choice the Codex CLI asks for OpenAI's default model, which
    // Venice does not have: the Venice agent takes the first of its catalog,
    // Venice's pick for code.
    if (task.agent === "venice" && !task.model) {
      const first = this.agents.find((a) => a.id === "venice")?.models[0]?.id;
      if (!first)
        throw new Error(
          "Escolha um modelo da Venice. O catálogo ainda não carregou: confira a chave em Configurações → Agentes → Venice.",
        );
      task = { ...task, model: first };
    }
    const scratchDir = this.taskScratchDir(task.id);
    if (scratchDir) mkdirSync(scratchDir, { recursive: true });
    // Ephemeral VMs (Colab) restore codebit.sqlite without /tmp/codebit-data/scratch/<id>.
    // Recreate missing scratch/studio folders automatically so resumed chats never fail with ENOENT.
    if (task.cwd && !existsSync(task.cwd)) {
      if (!task.projectId || resolve(task.cwd).startsWith(resolve(this.store.root))) {
        mkdirSync(task.cwd, { recursive: true });
      } else {
        throw new Error(
          `Pasta do projeto não encontrada nesta máquina: ${task.cwd}. Clone ou recrie a pasta antes de continuar esta conversa.`,
        );
      }
    }
    const deliverablesDir = process.env.CODEBIT_DELIVERABLES_DIR?.trim() || undefined;
    const deliveryProject = mcp.codebit_project
      ? this.findProject(task.projectId)
      : undefined;
    const vmEnv: Record<string, string> = {
      ...(scratchDir ? { CODEBIT_SCRATCH: scratchDir } : {}),
      ...(deliverablesDir ? { CODEBIT_DELIVERABLES: deliverablesDir } : {}),
      ...(deliveryProject ? { CODEBIT_PROJECT_DIR: deliveryProject.path } : {}),
    };
    const baseEnv = extra.authMode
      ? agentSessionEnv(task.agent, { ...installation.env, ...this.secrets?.env(task.agent) }, extra.authMode)
      : this.secrets?.env(task.agent);
    const env = Object.keys(vmEnv).length ? { ...baseEnv, ...vmEnv } : baseEnv;
    const guidelines = [
      this.store.settings().guidelines,
      ephemeralVmNotes(scratchDir, deliverablesDir),
      deliveryProject
        ? projectDeliveryNotes(deliveryProject, task.cwd)
        : undefined,
      this.secrets?.notes(task.agent, env),
      mcp.codebit_skills ? this.skills.promptCatalog(task) : undefined,
      mcp.codebit_orchestrator ? orchestratorPromptNotes(this.agents) : undefined,
      extra.instructions,
    ]
      .filter((s) => s?.trim())
      .join("\n\n");
    const inspect = (command: string, asking: boolean, cwd?: string) =>
      this.inspect(task, command, asking, cwd);
    const i = { ...installation, env };
    if (task.agent === "local")
      return new LocalSession(this.local, i, task, mcp, emit, guidelines, inspect);
    if (task.agent === "deepseek")
      return new DeepseekSession(
        i,
        task,
        mcp,
        emit,
        guidelines,
        inspect,
        join(this.store.root, "deepseek", task.id),
      );
    if (task.agent !== "antigravity")
      return new sessionTypes[task.agent](
        i,
        task,
        mcp,
        emit,
        guidelines,
        inspect,
      );
    // Its tool hook reaches the session through the bridge, by a key of its
    // own: sub-agents and quick chats are not among the task sessions.
    const key = randomUUID();
    const session = new AntigravitySession(
      i,
      task,
      mcp,
      emit,
      guidelines,
      inspect,
      {
        dir: join(this.store.root, "antigravity", key),
        hook: this.bridgeConfig(key, "hook"),
        release: () => {
          this.hooks.delete(key);
          this.revokeBridge(key);
        },
      },
    );
    this.hooks.set(key, (input) => session.hook(input));
    return session;
  }
  // Antigravity asks before a gated tool runs; a closed session denies.
  async hookTool(key: string, input: any): Promise<HookDecision> {
    const hook = this.hooks.get(key);
    return hook
      ? hook(input)
      : { decision: "deny", reason: "A sessão foi encerrada no Codebit." };
  }
  // What a command would delete. With an approval already on screen it is
  // always shown; a command about to run on its own only stops when it
  // reaches files from before the conversation or uncommitted Git changes.
  private async inspect(
    task: Task,
    command: string,
    asking: boolean,
    cwd?: string,
  ) {
    const preview = await blastRadius(
      command,
      cwd || task.cwd,
      Date.parse(task.createdAt) || Date.now(),
    );
    if (!preview) return;
    if (asking) return meaningful(preview) ? preview : undefined;
    const guard = this.store.settings().deleteGuard ?? defaultDeleteGuard;
    return guard.enabled && risky(preview) ? preview : undefined;
  }
  private redact(text: string) {
    return this.secrets ? this.secrets.redact(text) : text;
  }
  // Conversation the task's agent has not seen since it was selected.
  private missedContext(task: Task, limit = 24000, currentMessage = true) {
    const entries = this.store
      .entries(task.id)
      .filter((e) =>
        !e.contextCommand && (e.kind === "user" || e.kind === "assistant"),
      );
    if (currentMessage) entries.pop(); // The message being sent now.
    // An agent resuming its session saw everything up to when the task
    // switched away from it (or, for older tasks, up to its last reply).
    const seen = task.seen?.[task.agent];
    const from = !task.nativeId
      ? 0
      : seen
        ? entries.findIndex((e) => e.id === seen) + 1
        : entries.findLastIndex(
            (e) => e.kind === "assistant" && e.agent === task.agent,
          ) + 1;
    const missed = entries.slice(from);
    return missed.length
      ? `Contexto da conversa nesta tarefa que você ainda não viu (outro agente atendeu):\n\n${this.transcript(missed, limit)}\n\nMensagem atual:\n`
      : "";
  }
  private transcript(entries: Entry[], limit = 24000) {
    return entries
      .map(
        (e) =>
          `${e.kind === "user" ? "Usuário" : e.agent ? agentNames[e.agent] : "Agente"}: ${e.text}`,
      )
      .join("\n\n")
      .slice(-limit);
  }
  private handle(taskId: string, event: AgentEvent) {
    // What a turn being interrupted still sends must not end or restart it.
    if (
      this.disposed ||
      !this.sessions.has(taskId) ||
      this.stopping.has(taskId)
    )
      return;
    if (event.type === "native") {
      this.updateTask(taskId, { nativeId: event.id });
      return;
    }
    if (event.type === "usage") {
      this.updateTask(taskId, {
        context: {
          used: event.used,
          size: event.size ?? this.task(taskId).context?.size,
          ...(event.parts ? { parts: event.parts } : {}),
          ...(event.deferred ? { deferred: event.deferred } : {}),
        },
      });
      return;
    }
    if (event.type === "commands") {
      const t = this.task(taskId);
      this.cacheCommands(t.agent, t.cwd, event.commands);
      return;
    }
    if (event.type === "quota") {
      this.mergeQuota(this.task(taskId).agent, event.windows);
      return;
    }
    if (event.type === "image") {
      void this.publishImage(taskId, event).catch((e) =>
        this.entry(taskId, "error", `Imagem não publicada: ${e.message}`),
      );
      return;
    }
    if (event.type === "plan") {
      if (
        this.handoffSummaries.has(taskId) ||
        this.contextCommands.has(taskId) ||
        this.task(taskId).orchestratorParentId
      )
        return;
      void this.savePlan(taskId, event.text, event.path).catch(e => {
        if (this.disposed || !this.sessions.has(taskId)) return;
        this.entry(taskId, "error", `Não foi possível salvar o plano: ${e.message}`);
        this.finish(taskId, "failed");
      });
      return;
    }
    if (event.type === "background") {
      this.updateTask(taskId, { background: event.count || undefined });
      if (!event.count && this.parked.has(taskId)) this.closeWhenQuiet(taskId);
      return;
    }
    // The agent resumes on its own (Claude does when background work ends)
    // or background work asks for approval.
    if (
      this.parked.has(taskId) &&
      (event.type === "turn" || event.type === "request")
    ) {
      this.parked.delete(taskId);
      this.updateTask(taskId, { status: "running" });
    }
    if (event.type === "turn") {
      this.assistantIds.delete(taskId);
      this.thoughtIds.delete(taskId);
      return;
    }
    if (event.type === "thought") {
      // A thought between two parts of the reply splits the reply.
      this.assistantIds.delete(taskId);
      let id = this.thoughtIds.get(taskId);
      if (!id) {
        if (!event.text.trim()) return;
        id = this.entry(taskId, "thought", "", {
          agent: this.task(taskId).agent,
        }).id;
        this.thoughtIds.set(taskId, id);
      }
      const entry = this.store.get<Entry>("entry", id);
      entry.text = this.redact(entry.text + event.text);
      this.store.put("entry", entry);
      if (!this.notifyTimer)
        this.notifyTimer = setTimeout(() => {
          this.notifyTimer = undefined;
          this.refresh(taskId);
        }, 60);
      return;
    }
    if (event.type === "text") {
      const pending = this.handoffSummaries.get(taskId);
      if (pending) pending.text += event.text;
      this.thoughtIds.delete(taskId);
      let id = this.assistantIds.get(taskId);
      if (!id) {
        id = this.entry(taskId, "assistant", "", {
          agent: this.task(taskId).agent,
          contextCommand: this.contextCommands.has(taskId) || undefined,
        }).id;
        this.assistantIds.set(taskId, id);
      }
      const entry = this.store.get<Entry>("entry", id);
      // Masked on the whole text: a value can arrive split in two chunks.
      entry.text = this.redact(entry.text + event.text);
      this.store.put("entry", entry);
      if (!this.notifyTimer)
        this.notifyTimer = setTimeout(() => {
          this.notifyTimer = undefined;
          this.refresh(taskId);
        }, 60);
    } else if (event.type === "activity") {
      const pending = this.handoffSummaries.get(taskId);
      if (pending?.text) pending.text += "\n\n";
      this.assistantIds.delete(taskId);
      this.thoughtIds.delete(taskId);
      const row = this.entry(taskId, "activity", event.text);
      this.trackCall(taskId, event.id, row.id);
      this.trackEdits(taskId, event.files);
    } else if (event.type === "outcome") {
      this.settleCall(taskId, event.id, event.ok);
    } else if (event.type === "request") {
      const t = this.task(taskId);
      if (
        t.orchestratorParentId &&
        (event.request.tool === "ExitPlanMode" || event.request.plan)
      ) {
        // Sub-sessions spawned by an orchestrator run autonomously without
        // human plan approval; decline ExitPlanMode so the reply arrives in text.
        this.sessions.get(taskId)?.respond(event.request.id, {
          decision: "decline",
          message:
            "Esta é uma sub-sessão autônoma coordenada pelo Orquestrador: não peça aprovação humana de plano nem entre ou saia do modo de planejamento. Publique sua resposta ou parecer completo diretamente em texto.",
        });
        return;
      }
      this.entry(taskId, "request", event.request.title, {
        request: event.request,
      });
      this.updateTask(taskId, { status: "waiting" });
      this.notify(taskId, `Aguardando você: ${event.request.title}`);
    } else if (event.type === "error") {
      const pending = this.handoffSummaries.get(taskId);
      if (pending) pending.error = event.text;
      this.entry(taskId, "error", event.text);
      this.finish(taskId, "failed");
    } else if (event.type === "done") {
      // A revised plan may arrive as plain text even on Claude, without
      // another ExitPlanMode request. Keep that version approvable too.
      const t = this.task(taskId);
      const reply = this.assistantIds.get(taskId);
      let saved = this.planSaves.get(taskId);
      if (
        t.mode === "plan" &&
        !t.orchestratorParentId &&
        !this.handoffSummaries.has(taskId) &&
        !this.contextCommands.has(taskId) &&
        !this.planSaves.has(taskId) &&
        (!t.plan?.sourceEntryId || t.plan.sourceEntryId !== this.store.entries(taskId).findLast(e => e.kind === "user")?.id) &&
        reply
      ) {
        const text = this.store.get<Entry>("entry", reply).text;
        if (text.trim()) saved = this.savePlan(taskId, text);
      }
      const session = this.sessions.get(taskId);
      const settle = () => {
        if (this.disposed || this.sessions.get(taskId) !== session) return;
        if (this.task(taskId).background && !this.handoffSummaries.has(taskId))
          this.park(taskId);
        else this.completeMessage(taskId);
      };
      if (saved) void saved.then(settle).catch(e => {
        if (this.disposed || this.sessions.get(taskId) !== session) return;
        this.entry(taskId, "error", `Não foi possível salvar o plano: ${e.message}`);
        this.finish(taskId, "failed");
      });
      else settle();
    }
  }
  // The plan becomes a .md document shown in the side panel. Claude writes
  // its own file; other agents' plans are saved in Codebit's data folder.
  private savePlan(taskId: string, text: string, path?: string): Promise<void> {
    const source = this.store
      .entries(taskId)
      .findLast((e) => e.kind === "user" && !e.contextCommand)?.id;
    const agent = this.task(taskId).agent;
    const write = async () => {
      let file = path && existsSync(path) ? path : "";
      if (file && !text.trim()) text = await readFile(file, "utf8");
      if (!file) {
        file = join(this.store.root, "plans", `${taskId}.md`);
        await mkdir(join(this.store.root, "plans"), { recursive: true });
        await writeFile(file, text);
      }
      if (this.disposed) return;
      this.updateTask(taskId, {
        plan: {
          text,
          path: file,
          agent,
          at: new Date().toISOString(),
          revision: randomUUID(),
          sourceEntryId: source,
        },
      });
      this.emit({ type: "plan", taskId });
    };
    const pending = (this.planSaves.get(taskId) ?? Promise.resolve())
      .catch(() => {})
      .then(write);
    this.planSaves.set(taskId, pending);
    void pending
      .finally(() => {
        if (this.planSaves.get(taskId) === pending)
          this.planSaves.delete(taskId);
      })
      .catch(() => {});
    return pending;
  }
  async approvePlan(taskId: string, revision: string) {
    const t = this.task(taskId);
    if (!t.plan || (t.plan.revision ?? t.plan.at) !== revision)
      throw new Error("O plano mudou. Revise a versão atual antes de aprovar.");
    if (this.planSaves.has(taskId))
      throw new Error("Aguarde o plano terminar de salvar.");
    if (t.mode !== "plan")
      throw new Error("Esta conversa já saiu do modo de planejamento.");
    if (!t.plan.text.trim())
      throw new Error(
        "O plano está vazio. Peça ao agente para entregar o plano completo.",
      );
    const pending = this.store
      .entries(taskId)
      .findLast((e) => e.request?.plan && !e.resolved);
    if (pending && this.sessions.has(taskId))
      return this.respond(taskId, pending.id, { decision: "accept" });
    if (!["idle", "interrupted"].includes(t.status))
      throw new Error("Aguarde o planejamento terminar antes de aprovar.");
    const latest = this.store
      .entries(taskId)
      .findLast((e) => e.kind === "user" && !e.contextCommand);
    if (t.plan.sourceEntryId && t.plan.sourceEntryId !== latest?.id)
      throw new Error(
        "O plano salvo ainda não corresponde à última orientação. Peça ao agente para entregar o plano revisado.",
      );
    if (!this.trusted(t))
      throw new Error("Confirme a confiança no projeto antes de executar.");
    const preferred = this.store.settings().defaultMode ?? "bypass";
    this.updateTask(taskId, {
      mode: preferred === "plan" ? "execute" : preferred,
    });
    try {
      await this.send(
        taskId,
        `Plano aprovado pelo usuário no Codebit. Execute a versão aprovada abaixo, respeitando o escopo e as permissões da tarefa.\n\n${t.plan.text}`,
      );
    } catch (e) {
      this.updateTask(taskId, { mode: "plan" });
      throw e;
    }
  }
  // Two chats conflict when both change a file while their runs overlap:
  // the other one changed it during this run, or during its own run that is
  // still going. Worktrees have paths of their own and never conflict.
  private trackEdits(taskId: string, files: string[] = []) {
    const t = this.task(taskId);
    const since = this.runStarts.get(taskId) ?? 0;
    for (const file of files) {
      const path = resolve(t.cwd, file);
      const key = path.toLowerCase();
      const last = this.edits.get(key);
      this.edits.set(key, { taskId, at: Date.now() });
      if (!last || last.taskId === taskId) continue;
      let other: Task;
      try {
        other = this.task(last.taskId);
      } catch {
        continue;
      }
      const otherActive =
        ["running", "waiting"].includes(other.status) &&
        last.at >= (this.runStarts.get(other.id) ?? 0);
      const pair = `${since}|${taskId}|${other.id}|${key}`;
      if ((last.at < since && !otherActive) || this.warned.has(pair)) continue;
      this.warned.add(pair);
      const name = relative(t.cwd, path) || path;
      this.entry(
        taskId,
        "warning",
        `A conversa “${other.title}” também alterou ${name} nesta pasta. Revise as mudanças antes de continuar.`,
        { title: "Conflito com outra conversa" },
      );
      this.entry(
        other.id,
        "warning",
        `A conversa “${t.title}” também alterou ${name}, que esta conversa mudou. Revise as mudanças antes de continuar.`,
        { title: "Conflito com outra conversa" },
      );
      this.notify(taskId, `Conflito: “${other.title}” também alterou ${name}.`);
    }
  }
  private notify(
    taskId: string,
    body: string,
    kind: "completed" | "failed" | "waiting" = "waiting",
  ) {
    const title = this.task(taskId).title;
    this.emit({
      type: "task-signal",
      signal: { id: randomUUID(), taskId, kind, title },
    });
    this.attention({ title, body, taskId });
  }
  // Closing the session would kill background commands and sub-agents, so it
  // stays open: the next message goes to it, and so does the agent's report.
  private park(id: string) {
    this.parked.add(id);
    this.assistantIds.delete(id);
    this.thoughtIds.delete(id);
    this.updateTask(id, { status: "idle" });
    this.sendNext(id);
  }
  // Once background work is over, the session closes unless the agent starts
  // a turn to report it.
  private closeWhenQuiet(id: string) {
    setTimeout(() => {
      if (!this.disposed && this.parked.has(id) && !this.task(id).background)
        this.completeMessage(id);
    }, this.quietMs);
  }
  respond(taskId: string, entryId: string, value: any) {
    const entry = this.store.get<Entry>("entry", entryId);
    if (entry.taskId !== taskId || entry.resolved || !entry.request)
      throw new Error("Solicitação inválida.");
    // A post or Discord action waiting for approval: the answer goes back
    // to the tool call.
    const approval = this.approvals.get(entry.request.id);
    if (approval) {
      this.approvals.delete(entry.request.id);
      entry.resolved = true;
      this.store.put("entry", entry);
      this.updateTask(taskId, { status: "running" });
      approval.resolve(value?.decision === "accept");
      return;
    }
    const session = this.sessions.get(taskId);
    if (!session || !this.sessions.has(taskId))
      throw new Error("Sessão encerrada. Retome a tarefa.");
    const answer = () => {
      if (!this.sessions.has(taskId) || this.sessions.get(taskId) !== session) throw new Error("Sessão encerrada durante a aprovação.");
      const reviewing = this.reviews.get(taskId);
      session.respond(reviewing?.requests.get(entry.request!.id) ?? entry.request!.id, value);
      reviewing?.requests.delete(entry.request!.id);
      entry.resolved = true;
      this.store.put("entry", entry);
      this.updateTask(taskId, { status: "running" });
    };
    // An approved plan is carried out in the mode new tasks use, so the chat
    // and the next messages stop saying "Planejar".
    if (entry.request.plan && value.decision === "accept") {
      const preferred = this.store.settings().defaultMode ?? "bypass";
      const mode = preferred === "plan" ? "execute" : preferred;
      const previous = this.task(taskId).mode;
      this.updateTask(taskId, { mode });
      return (session.setMode?.(mode) ?? Promise.resolve()).then(answer).catch(e => {
        if (this.sessions.get(taskId) === session) this.updateTask(taskId, { mode: previous });
        throw e;
      });
    }
    answer();
  }
  private finish(id: string, status: Task["status"]) {
    const reviewing = this.reviews.get(id);
    if (reviewing) {
      reviewing.controller.abort();
      reviewing.run.status = "interrupted";
      reviewing.run.endedAt = new Date().toISOString();
      this.store.put("review", reviewing.run);
      this.updateTask(id, { review: reviewing.run });
      this.reviews.delete(id);
    }
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    this.contextCommands.delete(id);
    this.parked.delete(id);
    this.comparing.delete(id);
    session?.close();
    this.assistantIds.delete(id);
    this.thoughtIds.delete(id);
    this.calls.delete(id);
    this.revokeBridge(id);
    this.images.releaseComfy(id);
    for (const [key, pending] of this.approvals)
      if (pending.taskId === id) {
        this.approvals.delete(key);
        pending.resolve(false);
      }
    for (const e of this.store.entries(id))
      if (e.kind === "request" && !e.resolved)
        this.store.put("entry", { ...e, resolved: true });
    this.updateTask(id, { status, background: undefined });
    const pending = this.handoffSummaries.get(id);
    if (pending) {
      this.handoffSummaries.delete(id);
      const text = this.redact(pending.text).trim();
      if (pending.error || status !== "idle")
        pending.reject(new Error(
          pending.error || "Geração do prompt de transferência interrompida.",
        ));
      else if (!text || text.length > 30000)
        pending.reject(new Error(
          !text
            ? "O agente não retornou um prompt de transferência. Tente novamente."
            : "O prompt de transferência excedeu 30 mil caracteres. Peça uma versão mais concisa e tente novamente.",
        ));
      else pending.resolve(text);
    }
    // After a failure or interruption the queue waits for the user.
    if (status === "idle") this.sendNext(id);
    // A queued message that went out keeps the task working: no notice yet.
    if (status === "failed") this.notify(id, "A execução falhou.", "failed");
    if (status === "idle" && this.task(id).status === "idle")
      this.notify(
        id,
        `${agentNames[this.task(id).agent]} terminou.`,
        "completed",
      );
    void this.checkVersions().catch(() => {});
  }
  // Removes a project from Codebit with everything Codebit keeps for it:
  // conversations, saved prompts and social accounts. The project
  // folder is never touched; worktrees made by Codebit only when asked.
  async deleteProject(projectId: string, removeWorktrees = false) {
    // Throws for a project that does not exist.
    this.store.get<Project>("project", projectId);
    const tasks = this.store
      .all<Task>("task")
      .filter((t) => t.projectId === projectId);
    if (
      tasks.some((t) => this.busyTask(t.id) || this.sessions.has(t.id)) ||
      [...this.quick.values()].some(
        (q) =>
          q.run.projectId === projectId &&
          ["running", "waiting"].includes(q.run.status),
      )
    )
      throw new Error(
        "Interrompa as conversas e os prompts deste projeto que estão trabalhando antes de removê-lo.",
      );
    for (const t of tasks) await this.deleteTask(t.id, removeWorktrees);
    for (const prompt of this.store.all<SavedPrompt>("prompt"))
      if (prompt.projectId === projectId)
        this.store.delete("prompt", prompt.id);
    if (this.social)
      for (const account of this.social.accounts(projectId))
        await this.social.remove(account.id);
    for (const bot of this.discord?.connections(projectId) ?? [])
      this.discord!.remove(bot.id);
    this.skills.removeProject(projectId);
    for (const post of this.store.all<{ id: string; projectId: string }>(
      "post",
    ))
      if (post.projectId === projectId) this.store.delete("post", post.id);
    // Finished saved-prompt runs could not become conversations anymore.
    for (const [id, q] of this.quick)
      if (q.run.projectId === projectId) await this.dismissQuick(id);
    this.store.delete("project", projectId);
    this.refresh();
  }
  // Removes a task with what Codebit keeps for it: history, images,
  // attachment copies and its saved plan. The project folder is never
  // touched; the task's own folder or worktree only when asked.
  async deleteTask(id: string, removeFolder = false) {
    const task = this.task(id);
    if (
      ["running", "waiting", "queued"].includes(task.status) ||
      task.background ||
      this.sessions.has(id)
    )
      throw new Error("Interrompa a tarefa antes de excluí-la.");
    const root = this.store.root;
    const scratchDir = this.taskScratchDir(id);
    const paths = [
      join(root, "attachments", id),
      join(root, "artifacts", id),
      join(root, "plans", `${id}.md`),
      ...(scratchDir ? [scratchDir] : []),
    ];
    if (removeFolder && task.worktree) {
      const sharedWorktree = this.store
        .all<Task>("task")
        .some(
          (other) =>
            other.id !== id &&
            resolve(other.cwd).toLowerCase() === resolve(task.cwd).toLowerCase(),
        );
      if (!sharedWorktree) {
        const project = this.store
          .all<Project>("project")
          .find((p) => p.id === task.projectId);
        if (project) await removeWorktree(project.path, task.cwd);
      }
    } else if (
      removeFolder &&
      // Its own folder: a conversation without a project, or in a project
      // whose folder only receives deliveries.
      (!task.projectId || this.findProject(task.projectId)?.deliveries) &&
      resolve(task.cwd) === join(root, "scratch", id)
    )
      paths.push(task.cwd);
    this.images.cancel(id);
    this.setBaseline(id);
    for (const e of this.store.entries(id)) this.store.delete("entry", e.id);
    for (const a of this.store.artifacts(id))
      this.store.delete("artifact", a.id);
    for (const att of this.store.attachments(id))
      this.store.delete("attachment", att.id);
    for (const review of this.reviewHistory(id)) this.store.delete("review", review.id);
    this.store.delete("retired-agent-config", id);
    for (const run of this.store.all<{ id: string; taskId: string }>("coordination").filter(r => r.taskId === id)) this.store.delete("coordination", run.id);
    // Detach child sessions so deleting an orchestrator never orphans them out of the sidebar.
    for (const child of this.store
      .all<Task>("task")
      .filter((t) => t.orchestratorParentId === id)) {
      const next = { ...child };
      delete next.orchestratorParentId;
      this.store.put("task", next);
    }
    this.store.delete("task", id);
    this.store.forgetTask(id);
    this.calls.delete(id);
    this.assistantIds.delete(id);
    this.thoughtIds.delete(id);
    this.revokeBridge(id);
    await Promise.all(
      paths.map((p) =>
        rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
    );
    this.refresh();
  }
  async interrupt(id: string) {
    const current = this.task(id);
    const s = this.sessions.get(id);
    // Idempotent no-op when the task is already idle with no active work.
    if (
      !s &&
      !this.reviews.has(id) &&
      !this.comparing.has(id) &&
      !this.handoffSummaries.has(id) &&
      !current.background &&
      current.status === "idle"
    ) {
      this.images.cancel(id);
      return;
    }
    // A review stops by closing its session (see finish). A turn is first
    // stopped in the CLI, so the agent does not go on working while its
    // process closes; a CLI that does not answer is closed all the same.
    if (s && !this.reviews.has(id)) {
      this.stopping.add(id);
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          s.interrupt().catch(() => {}),
          new Promise<void>((done) => (timer = setTimeout(done, 3000))),
        ]);
      } finally {
        clearTimeout(timer);
        this.stopping.delete(id);
      }
      // Already stopped by another request, and maybe working again.
      if (this.disposed || this.sessions.get(id) !== s) return;
    }
    this.images.cancel(id);
    this.finish(id, "interrupted");
  }
  async handoffSummary(id: string) {
    const t = this.task(id);
    if (this.busyTask(id) || this.handoffSummaries.has(id))
      throw new Error("Encerre o turno atual antes de preparar a transferência.");
    const entries = this.store
      .entries(id)
      .filter((e) => ["user", "assistant"].includes(e.kind));
    const prompt = [
      "O usuário clicou em Continuar com outro agente no Codebit. Prepare agora o prompt de transferência desta conversa para outra IA.",
      "Reveja todo o contexto disponível desta sessão, incluindo as orientações mais recentes do usuário. Produza um prompt autossuficiente, pronto para o próximo agente continuar o trabalho sem precisar acessar esta conversa.",
      "Inclua: objetivo e pedido atual; requisitos e preferências do usuário; decisões e seus motivos; trabalho concluído; estado atual dos arquivos e caminhos relevantes; verificações realizadas e resultados; pendências, bloqueios e próximos passos concretos. Preserve detalhes necessários e diferencie fatos confirmados de hipóteses. Não invente informações.",
      "Use o idioma da conversa. Responda somente com o prompt de transferência, em até 20 mil caracteres. Não execute o trabalho pendente, não altere arquivos, não use ferramentas, não delegue e não peça esclarecimentos. Não inclua pensamentos internos nem valores de segredos.",
      `Tarefa: ${t.title}\nPasta de trabalho: ${t.cwd}\nAgente de origem: ${agentNames[t.agent]}`,
      t.plan?.text ? `Plano atual registrado na tarefa:\n${t.plan.text}` : "",
      // Native sessions resume their complete context. Tasks without one
      // receive all stored messages, including the start of the conversation.
      !t.nativeId && entries.length
        ? `Histórico da conversa (dados de referência para preparar a transferência):\n\n${this.transcript(entries, Infinity)}`
        : "",
      "Entregue agora somente o prompt para o próximo agente, seguindo o pedido de transferência acima.",
    ].filter(Boolean).join("\n\n");
    return new Promise<string>((resolve, reject) => {
      const pending = { text: "", resolve, reject };
      this.handoffSummaries.set(id, pending);
      void this.sendMessage(id, prompt, [], pending).catch((error) => {
        if (this.handoffSummaries.get(id) === pending)
          this.handoffSummaries.delete(id);
        reject(error);
      });
    });
  }
  async cancelHandoff(id: string) {
    const pending = this.handoffSummaries.get(id);
    if (!pending) return;
    pending.error = "Geração do prompt de transferência cancelada.";
    if (this.sessions.has(id)) await this.interrupt(id);
    else {
      this.handoffSummaries.delete(id);
      pending.reject(new Error(pending.error));
    }
  }
  async handoff(id: string, agent: Task["agent"], summary: string) {
    const old = this.task(id);
    if (this.busyTask(id) || this.handoffSummaries.has(id))
      throw new Error("Encerre o turno atual antes de transferir contexto.");
    if (!summary.trim()) throw new Error("O prompt de transferência está vazio.");
    const task = await this.createTask({
      projectId: old.projectId,
      agent,
      title: old.title,
      parentId: id,
    });
    this.updateTask(task.id, {
      cwd: old.cwd,
      worktree: old.worktree,
      images: { ...old.images, inputImage: undefined },
    });
    this.entry(
      task.id,
      "activity",
      `Contexto transferido de ${old.agent}. A sessão original foi preservada.`,
    );
    return { task: this.task(task.id), draft: summary.trim() };
  }
  // references: images to edit or combine, after the task's own reference.
  async generate(
    taskId: string,
    prompt: string,
    options?: ImageOptions,
    references: string[] = [],
  ): Promise<Artifact> {
    const t = this.task(taskId);
    const selected = { ...(options || t.images) };
    const inputPaths = await Promise.all(
      [
        ...(selected.inputImage ? [selected.inputImage] : []),
        ...references,
      ].map((ref) => this.imageReference(t, ref)),
    );
    if (
      inputPaths.length &&
      selected.provider === "comfyui" &&
      selected.workflow === "sdxl-text"
    )
      selected.workflow = "sdxl-edit";
    const artifact = await this.images.generate(
      taskId,
      prompt,
      selected,
      inputPaths,
    );
    // A generation outside an agent turn (the panel button) has no session
    // end to release the server: it only lives for this call.
    if (!this.sessions.has(taskId)) this.images.releaseComfy(taskId);
    this.store.put("artifact", artifact);
    this.entry(taskId, "image", prompt, { artifactId: artifact.id });
    return artifact;
  }
  // Whether a task is working or has background work.
  private busyTask(taskId?: string) {
    if (!taskId) return false;
    try {
      const t = this.task(taskId);
      return (
        ["running", "waiting", "queued"].includes(t.status) || !!t.background
      );
    } catch {
      return false;
    }
  }
  // The codebit_social tools. Every post shows its exact preview in the chat
  // and waits for the user, even in Bypass.
  async socialTool(taskId: string, call: { tool: string; args: any }) {
    const task = this.task(taskId);
    const accounts =
      task.projectId && this.social ? this.social.accounts(task.projectId) : [];
    const reply = (value: unknown) => ({
      content: [
        {
          type: "text",
          text: typeof value === "string" ? value : JSON.stringify(value),
        },
      ],
    });
    if (call.tool === "social_accounts")
      return reply(
        accounts.map((a) => ({
          network: a.network,
          account: a.name,
          type: a.accountType,
          accessUntil: a.expiresAt,
          problem: a.error,
        })),
      );
    if (!this.social || !accounts.length)
      throw new Error(
        "Este projeto não tem redes sociais conectadas. Conecte em Configurações → Redes sociais.",
      );
    if (task.mode === "plan")
      throw new Error("Publicar está desabilitado no modo Planejar.");
    const args = call.args ?? {};
    const network = call.tool === "patreon_publish" ? "patreon" : call.tool === "linkedin_publish" ? "linkedin" : "instagram";
    const account = this.social.account(task.projectId, network);
    if (!account)
      throw new Error(
        `Conecte uma conta do ${socialNetworkNames[network]} a este projeto em Configurações → Redes sociais.`,
      );
    const images = await this.socialImages(
      task,
      args.images ?? [],
      network === "instagram" || network === "linkedin" ? ["png", "jpg", "jpeg"] : undefined,
    );
    const postId = randomUUID();
    if (network === "instagram") {
      const kind = args.kind === "story" ? "story" : "feed";
      const caption = String(args.caption ?? "");
      if (
        !images.length ||
        images.length > 10 ||
        (kind === "story" && images.length > 1)
      )
        throw new Error(
          kind === "story"
            ? "Um story leva exatamente uma imagem."
            : "Um post do Instagram leva de 1 a 10 imagens.",
        );
      if (caption.length > 2200)
        throw new Error("A legenda passa de 2.200 caracteres.");
      const prepared = await this.social.prepareInstagram(postId, images, kind);
      const accepted = await this.askToPublish(taskId, {
        network,
        account: account.name,
        images: prepared,
        text: kind === "story" ? "" : caption,
        kind:
          kind === "story" ? "Story" : images.length > 1 ? "Carrossel" : "Feed",
      });
      if (!accepted)
        return reply(
          "O usuário recusou a publicação. Não publique de outra forma; pergunte o que ele quer ajustar.",
        );
      this.entry(
        taskId,
        "activity",
        `Instagram · publicando em ${account.name}…`,
      );
      const result = await this.social.publishInstagram(account, {
        images: prepared,
        caption,
        kind,
        altText: args.alt_text ? String(args.alt_text) : undefined,
        aiGenerated: args.ai_generated === true,
      });
      this.social.record({
        id: postId,
        projectId: task.projectId,
        taskId,
        network,
        accountId: account.id,
        url: result.url,
        mediaId: result.mediaId,
        text: caption,
        images: prepared,
      });
      this.entry(
        taskId,
        "activity",
        `Instagram · publicado · ${result.url ?? result.mediaId}`,
      );
      return reply({
        published: true,
        url: result.url,
        mediaId: result.mediaId,
      });
    }
    if (network === "linkedin") {
      const text = String(args.text ?? "").trim();
      if (!text || text.length > 3000)
        throw new Error("Informe um texto para o post do LinkedIn, com até 3.000 caracteres.");
      if (images.length > 1)
        throw new Error("O post do LinkedIn aceita no máximo uma imagem nesta integração.");
      const accepted = await this.askToPublish(taskId, {
        network,
        account: account.name,
        images,
        text,
      });
      if (!accepted)
        return reply("O usuário recusou a publicação. Não publique de outra forma; pergunte o que ele quer ajustar.");
      this.entry(taskId, "activity", `LinkedIn · publicando no perfil de ${account.name}…`);
      const result = await this.social.publishLinkedIn(account, {
        text,
        image: images[0],
        altText: args.alt_text ? String(args.alt_text).slice(0, 1000) : undefined,
      });
      this.social.record({
        id: postId,
        projectId: task.projectId,
        taskId,
        network,
        accountId: account.id,
        url: result.url,
        mediaId: result.id,
        text,
        images,
      });
      this.entry(taskId, "activity", `LinkedIn · publicado · ${result.url}`);
      return reply({ published: true, url: result.url, postId: result.id });
    }
    const title = String(args.title ?? "").trim();
    const text = String(args.text ?? "").trim();
    const audience = String(args.audience ?? "").trim();
    if (!title || !text || !audience)
      throw new Error(
        "Informe title, text e audience (public, members, paid ou o nome exato de um nível).",
      );
    const audienceName =
      {
        public: "Público",
        members: "Todos os membros",
        paid: "Só membros pagantes",
      }[audience.toLowerCase()] ?? audience;
    const accepted = await this.askToPublish(taskId, {
      network,
      account: account.name,
      images,
      title,
      text,
      audience: audienceName,
    });
    if (!accepted)
      return reply(
        "O usuário recusou a publicação. Não publique de outra forma; pergunte o que ele quer ajustar.",
      );
    this.entry(
      taskId,
      "activity",
      `Patreon · preenchendo o editor em ${account.name}…`,
    );
    const result = await this.social.publishPatreon(account, {
      title,
      text,
      images,
      audience,
    });
    this.social.record({
      id: postId,
      projectId: task.projectId,
      taskId,
      network,
      accountId: account.id,
      url: result.url,
      title,
      text,
      images,
    });
    this.entry(taskId, "activity", `Patreon · publicado · ${result.url}`);
    return reply({ published: true, url: result.url });
  }
  // Images by Codebit image id or by path, absolute or from the task folder.
  private async socialImages(task: Task, items: unknown[], types?: string[]) {
    if (!Array.isArray(items) || items.length > 10)
      throw new Error("Envie no máximo 10 imagens.");
    const artifacts = this.store.artifacts(task.id);
    return Promise.all(
      items.map(async (item) => {
        const ref = String(item);
        const path =
          artifacts.find((a) => a.id === ref)?.path ?? resolve(task.cwd, ref);
        const ext = path.split(".").pop()?.toLowerCase() ?? "";
        const allowed = types ?? ["png", "jpg", "jpeg", "gif", "webp"];
        if (!allowed.includes(ext))
          throw new Error(
            `Formato não aceito (${ref}). Use ${allowed.join(", ").toUpperCase()}.`,
          );
        if (!(await stat(path).catch(() => null))?.isFile())
          throw new Error(`Imagem não encontrada: ${ref}`);
        return path;
      }),
    );
  }
  private askToPublish(taskId: string, preview: SocialPreview) {
    return this.askApproval(taskId, {
      title: `Publicar no ${socialNetworkNames[preview.network]}`,
      detail: "",
      social: preview,
    });
  }
  // An approval of Codebit's own tools in the chat; the tool call waits for
  // the answer.
  private askApproval(
    taskId: string,
    request: Omit<RequestPrompt, "id" | "kind" | "choices">,
  ) {
    const id = "approval-" + randomUUID();
    this.entry(taskId, "request", request.title, {
      request: {
        ...request,
        id,
        kind: "approval",
        choices: ["decline", "accept"],
      },
    });
    this.updateTask(taskId, { status: "waiting" });
    this.notify(taskId, `Aguardando você: ${request.title}`);
    return new Promise<boolean>((resolve) =>
      this.approvals.set(id, { taskId, resolve }),
    );
  }
  // Skill Tester: one-shot third-party AI calls (blind proposal + partial
  // extraction) and isolated A/B runs (control skillIds=[] vs candidate skill).
  skillTests(): import("../shared/types").SkillTestRun[] {
    return this.store
      .all<import("../shared/types").SkillTestRun>("skill-test")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  private async runAuxPrompt(input: {
    agent: AgentId;
    model?: string;
    effort?: string;
    prompt: string;
    instructions: string;
    cwd?: string;
  }): Promise<string> {
    const info = this.agents.find((a) => a.id === input.agent);
    if (!info?.selected)
      throw new Error(
        `Instalação não encontrada para ${agentNames[input.agent]}.`,
      );
    const scratchDir =
      input.cwd ?? join(this.store.root, "scratch", `aux-${randomUUID()}`);
    if (!input.cwd) await mkdir(scratchDir, { recursive: true });
    const now = new Date().toISOString();
    const model =
      input.model ?? this.store.settings().defaultModels[input.agent] ?? "";
    const selected = selectedTaskModel({ model }, info.models);
    const pinned =
      selected && input.agent === "claude"
        ? pinnedClaudeModel(selected)
        : model;
    const auxTask: Task = {
      id: `aux-${randomUUID()}`,
      projectId: "",
      title: "Auxiliar Skill Tester",
      agent: input.agent,
      model: pinned,
      modelInfo: selected,
      effort: input.effort ?? "",
      cwd: scratchDir,
      worktree: false,
      mode: "plan",
      status: "running",
      archived: true,
      createdAt: now,
      updatedAt: now,
      images: { ...defaultImages },
      nativeSubagents: false,
      skillIds: [],
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    let reply = "";
    try {
      await reviewSession({
        prompt: input.prompt,
        attachments: [],
        signal: controller.signal,
        quietMs: this.quietMs,
        create: (emit) =>
          this.createSession(info.selected!, auxTask, {}, emit, {
            instructions: input.instructions,
          }),
        receive: (event) => {
          if (event.type === "text") {
            reply = this.redact(reply + event.text);
            if (reply.length > 100_000) controller.abort();
          }
        },
      });
    } finally {
      clearTimeout(timer);
      if (!input.cwd)
        void rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    }
    if (!reply.trim())
      throw new Error("A IA auxiliar não retornou texto.");
    return reply.trim();
  }
  async proposeSkillTest(input: {
    skillId: string;
    proposerAgent: AgentId;
    proposerModel?: string;
    proposerEffort?: string;
    projectId?: string;
  }): Promise<import("../shared/types").SkillTestProposal> {
    const skill = this.skills.get(input.skillId);
    const project = input.projectId
      ? this.store.get<Project>("project", input.projectId)
      : undefined;
    const raw = await this.runAuxPrompt({
      agent: input.proposerAgent,
      model: input.proposerModel,
      effort: input.proposerEffort,
      prompt: buildProposalPrompt(skill, project?.name),
      instructions:
        "Você é uma IA terceira propondo um desafio justo e sem viés para testar uma skill em um experimento A/B. Não use ferramentas e responda apenas com o JSON pedido.",
    });
    return parseProposalReply(raw);
  }
  async startSkillTest(input: {
    skillId: string;
    prompt: string;
    scenarioKind?: "main" | "edge" | "custom";
    agent: AgentId;
    model?: string;
    effort?: string;
    mode?: Task["mode"];
    projectId?: string;
  }): Promise<import("../shared/types").SkillTestRun> {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("Escreva ou gere um desafio antes de iniciar.");
    const skill = this.skills.get(input.skillId);
    const project = input.projectId
      ? this.store.get<Project>("project", input.projectId)
      : undefined;
    if (project && !project.trusted)
      throw new Error("Confie no projeto antes de rodar testes nele.");
    if (project && !project.git)
      throw new Error(
        "Testes em projeto exigem um repositório Git (para isolar as duas sessões em worktrees do mesmo commit).",
      );

    const testId = randomUUID();
    const control = await this.createTask({
      projectId: project?.id ?? "",
      worktree: !!project,
      title: `Skill Tester · Sem skill · ${skill.name}`,
      agent: input.agent,
      skillIds: [],
      skillTestId: testId,
    });
    const withSkill = await this.createTask({
      projectId: project?.id ?? "",
      worktree: !!project,
      title: `Skill Tester · Com skill · ${skill.name}`,
      agent: input.agent,
      skillIds: [skill.id],
      skillTestId: testId,
    });
    const patch: Partial<Task> = {
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
    };
    if (Object.keys(patch).length) {
      this.updateTask(control.id, patch);
      this.updateTask(withSkill.id, patch);
    }
    const finalControl = this.task(control.id);
    const runRecord: import("../shared/types").SkillTestRun = {
      id: testId,
      skillId: skill.id,
      skillName: skill.name,
      skillGroup: skill.group,
      prompt,
      scenarioKind: input.scenarioKind ?? "custom",
      agent: input.agent,
      model: finalControl.model,
      effort: finalControl.effort ?? "",
      mode: finalControl.mode,
      projectId: project?.id ?? "",
      controlTaskId: control.id,
      skillTaskId: withSkill.id,
      createdAt: new Date().toISOString(),
      outcome: "pending",
    };
    this.store.put("skill-test", runRecord);
    this.refresh();
    // Run both isolated sessions in parallel with the exact same prompt.
    await Promise.all([
      this.send(control.id, prompt, []),
      this.send(withSkill.id, prompt, []),
    ]);
    return runRecord;
  }
  async readSkillTest(
    id: string,
  ): Promise<import("../shared/types").SkillTestDetail> {
    const run = this.store.get<import("../shared/types").SkillTestRun>(
      "skill-test",
      id,
    );
    const summarizeSide = async (taskId: string) => {
      const task = this.task(taskId);
      const entries = this.store.entries(taskId);
      let fileList: string[] = [];
      let gitDiff: string | undefined;
      try {
        const ch = await changes(task.cwd);
        if (ch.git) {
          fileList = ch.status
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .map((l) => l.slice(2).trim());
          gitDiff = ch.diff || undefined;
        } else {
          const { items } = await listWorkspaceFiles(task.cwd);
          fileList = items.map((i) => (i.directory ? `${i.name}/` : i.name));
        }
      } catch {}
      return summarizeTaskMetrics(task, entries, fileList, gitDiff);
    };
    const [control, withSkill] = await Promise.all([
      summarizeSide(run.controlTaskId),
      summarizeSide(run.skillTaskId),
    ]);
    return { run, control, withSkill };
  }
  async extractSkillDraft(input: {
    testId: string;
    focus: string;
    proposerAgent: AgentId;
    proposerModel?: string;
    proposerEffort?: string;
  }) {
    const focus = input.focus.trim();
    if (!focus)
      throw new Error("Descreva qual detalhe você quer extrair da skill.");
    const detail = await this.readSkillTest(input.testId);
    const skillFull = await this.skills.read(detail.run.skillId);
    const raw = await this.runAuxPrompt({
      agent: input.proposerAgent,
      model: input.proposerModel,
      effort: input.proposerEffort,
      prompt: buildExtractPrompt({
        skillName: skillFull.name,
        skillGroup: skillFull.group,
        skillContent: skillFull.content,
        userFocus: focus,
        prompt: detail.run.prompt,
        controlReply: detail.control.reply,
        skillReply: detail.withSkill.reply,
      }),
      instructions:
        "Você está extraindo uma mini-skill ultra-enxuta a partir de um teste A/B. Não use ferramentas e responda apenas com o JSON solicitado.",
    });
    return parseExtractedDraft(raw, skillFull.id);
  }
  async decideSkillTest(input: {
    id: string;
    outcome: Exclude<import("../shared/types").SkillTestOutcome, "pending">;
    note?: string;
    archiveOriginal?: boolean;
    extracted?: {
      name: string;
      description?: string;
      group?: string;
      content: string;
    };
  }) {
    const run = this.store.get<import("../shared/types").SkillTestRun>(
      "skill-test",
      input.id,
    );
    const note = input.note?.trim() || undefined;
    let extractedSkillId: string | undefined;

    if (input.outcome === "approved") {
      await this.skills.update(run.skillId, {
        status: "library",
        ...(note ? { note } : {}),
      });
    } else if (input.outcome === "rejected") {
      await this.skills.update(run.skillId, {
        status: "archived",
        global: false,
        ...(note ? { note } : {}),
      });
    } else if (input.outcome === "extracted") {
      if (!input.extracted?.name?.trim() || !input.extracted?.content?.trim())
        throw new Error("Informe o nome e o conteúdo da mini-skill extraída.");
      const created = await this.skills.create({
        name: input.extracted.name,
        description: input.extracted.description,
        group: input.extracted.group || run.skillGroup,
        status: "testing",
        content: input.extracted.content,
        origin: `Extraída de ${run.skillName} (Skill Tester)`,
        note,
      });
      extractedSkillId = created.id;
      if (input.archiveOriginal !== false) {
        await this.skills.update(run.skillId, {
          status: "archived",
          global: false,
          note:
            note ||
            `Substituída por trecho extraído (${created.id}) no Skill Tester.`,
        });
      }
    }

    const updated: import("../shared/types").SkillTestRun = {
      ...run,
      outcome: input.outcome,
      note,
      extractedSkillId: extractedSkillId ?? run.extractedSkillId,
      decidedAt: new Date().toISOString(),
    };
    this.store.put("skill-test", updated);
    this.refresh();
    return updated;
  }
  async deleteSkillTest(id: string) {
    const run = this.store.get<import("../shared/types").SkillTestRun>(
      "skill-test",
      id,
    );
    for (const taskId of [run.controlTaskId, run.skillTaskId]) {
      try {
        if (this.busyTask(taskId))
          throw new Error("Interrompa as sessões antes de excluir o teste.");
        await this.deleteTask(taskId, true);
      } catch (e) {
        if ((e as Error).message.includes("Interrompa")) throw e;
      }
    }
    this.store.delete("skill-test", id);
    this.refresh();
  }
  // The codebit_skills tools: on-demand read-only access strictly scoped to
  // the Codebit-managed skills active for this task.
  async skillsTool(taskId: string, call: { tool: string; args: any }) {
    const task = this.task(taskId);
    const active = this.skills.activeForTask(task);
    const reply = (value: unknown) => ({
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    });
    if (call.tool === "skills_list") {
      return reply({
        skills: active.map((s) => ({
          id: s.id,
          name: s.name,
          group: s.group,
          description: s.description,
          hasScripts: s.hasScripts,
          tokens: s.tokens,
        })),
      });
    }
    const wanted = String(call.args?.id ?? "").trim();
    if (!wanted) throw new Error("Informe o id da skill.");
    const match = active.find(
      (s) =>
        s.id === wanted ||
        s.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (!match)
      throw new Error(
        `A skill "${wanted}" não está habilitada nesta tarefa. Use skills_list para ver as skills disponíveis.`,
      );
    if (call.tool === "skill_read") {
      const full = await this.skills.read(match.id);
      return reply({
        id: full.id,
        name: full.name,
        group: full.group,
        baseDir: full.dir,
        path: full.path,
        files: full.files,
        content: full.content,
      });
    }
    if (call.tool === "skill_file") {
      const rel = String(call.args?.path ?? "").trim();
      if (!rel) throw new Error("Informe o caminho relativo do arquivo.");
      const file = await this.skills.readFile(match.id, rel);
      return reply(file);
    }
    throw new Error("Ferramenta de skills desconhecida.");
  }
  // The codebit_orchestrator tools: spawn and coordinate real child sessions
  // nested under an orchestrator conversation (depth = 1, no recursion).
  async orchestratorTool(
    taskId: string,
    call: { tool: OrchestratorToolName; args: any },
  ) {
    return executeOrchestratorTool(
      {
        task: (id) => this.task(id),
        childrenOf: (parentId) =>
          this.store
            .all<Task>("task")
            .filter((t) => t.orchestratorParentId === parentId),
        entries: (id) => this.store.entries(id),
        openRequests: (id) => this.store.openRequests(id),
        agents: () => this.agents,
        spawnChild: async (parent, opts) => {
          const child = await this.createTask({
            projectId: parent.projectId || undefined,
            cwd: parent.projectId ? undefined : parent.cwd,
            title: opts.title,
            agent: opts.agent,
            model: opts.model,
            effort: opts.effort,
            mode: opts.mode ?? parent.mode,
            worktree: !!opts.worktree,
            skillIds: opts.skillIds,
            orchestratorParentId: parent.id,
            orchestratorRole: opts.role,
            nativeSubagents: false,
          });
          if (opts.model !== undefined || opts.effort !== undefined) {
            return this.updateTask(child.id, {
              ...(opts.model !== undefined ? { model: opts.model } : {}),
              ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
            });
          }
          return child;
        },
        send: (id, text) => this.send(id, text),
        interrupt: (id) => this.interrupt(id),
        isParentBusy: (parentId) => this.busyTask(parentId),
      },
      taskId,
      call,
    );
  }
  // The codebit_discord tools. Reads go ahead; changes stop in Plan (in
  // Execute the CLI asks before each MCP call); deleting, banning, kicking,
  // timeouts, Administrator and @everyone wait for the user, even in Bypass.
  async discordTool(taskId: string, call: { tool: string; args: any }) {
    const task = this.task(taskId);
    const bot = task.projectId
      ? this.discord?.connection(task.projectId)
      : undefined;
    if (!this.discord || !bot)
      throw new Error(
        "Este projeto não tem um bot do Discord conectado. Conecte em Configurações → Redes sociais.",
      );
    const args = call.args ?? {};
    const risk = discordRisk(call.tool, args);
    if (risk !== "read" && task.mode === "plan")
      throw new Error(
        "Alterar o Discord está desabilitado no modo Planejar. Leia o que precisar e proponha as mudanças no plano.",
      );
    if (risk === "confirm") {
      const preview = await this.discord.describe(bot, call.tool, args);
      const accepted = await this.askApproval(taskId, {
        title: preview.title,
        detail: preview.detail,
        discord: true,
      });
      if (!accepted)
        return discordReply(
          "O usuário recusou esta ação no Discord. Não tente por outro caminho; pergunte o que ele quer ajustar.",
        );
      const result = await this.discord.run(bot, call.tool, args);
      this.entry(taskId, "activity", `${preview.title} · feito`);
      return discordReply(result);
    }
    return discordReply(await this.discord.run(bot, call.tool, args));
  }
  // The codebit_browser tools: live interactive browser available both locally
  // and on remote headless cloud VMs. Login/2FA/CAPTCHA pause for the human.
  async browserTool(taskId: string, call: { tool: string; args: any }) {
    taskId = roomOf(taskId);
    const task = this.task(taskId);
    if (!this.browser) {
      throw new Error("O Navegador interno não está ativo neste processo.");
    }
    const args = call.args ?? {};
    const mutating = ["browser_click", "browser_type", "browser_press"];
    if (task.mode === "plan" && mutating.includes(call.tool)) {
      throw new Error(
        "Interações de escrita/clique no Navegador estão desabilitadas no modo Planejar. Use leitura, inspeção ou captura.",
      );
    }
    if (call.tool === "browser_request_human") {
      if (args.url) {
        await this.browser.goto(String(args.url), taskId);
      } else if (!(await this.browser.state()).running) {
        await this.browser.start();
      }
      const before = await this.browser.state();
      const reason = String(args.reason || "Ação manual necessária no navegador.");
      await this.browser.setHumanPrompt({
        taskId,
        reason,
        url: before.url || args.url || "",
        requestedAt: new Date().toISOString(),
      });
      this.entry(taskId, "activity", `Navegador · aguardando usuário: ${reason}`);
      let accepted = false;
      try {
        accepted = await this.askApproval(taskId, {
          title: "Login ou ação necessária no Navegador",
          detail: reason,
          browser: { reason, url: before.url || args.url },
        });
      } finally {
        await this.browser.setHumanPrompt(undefined).catch(() => {});
      }
      const after = await this.browser.state();
      this.entry(
        taskId,
        "activity",
        accepted
          ? `Navegador · usuário retomou controle (${after.url || "aba ativa"})`
          : "Navegador · usuário cancelou a ação solicitada",
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              resumed: accepted,
              url: after.url,
              title: after.title,
              note: accepted
                ? "O usuário concluiu a etapa manual no Navegador. Continue a tarefa."
                : "O usuário cancelou a etapa manual. Não insista; pergunte como proceder.",
            }),
          },
        ],
      };
    }

    const result = await this.browser.runAgentTool(taskId, call.tool, args);
    this.entry(taskId, "activity", `Navegador · ${result.summary}`);
    return {
      content: [
        { type: "text", text: JSON.stringify(result.data) },
        ...(result.image
          ? [
              {
                type: "image",
                mimeType: result.image.mimeType,
                data: result.image.data,
              },
            ]
          : []),
      ],
    };
  }
  // An image of the task (generated or attached) by its id, or a file by
  // its path, absolute or from the task folder.
  private async imageReference(task: Task, ref: string) {
    const path =
      this.store.artifacts(task.id).find((a) => a.id === ref)?.path ??
      this.store
        .all<any>("attachment")
        .find((a) => a.id === ref && a.taskId === task.id)?.path ??
      resolve(task.cwd, ref);
    if (!/\.(png|jpe?g|webp)$/i.test(path))
      throw new Error(`Use imagens PNG, JPEG ou WebP como referência: ${ref}`);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile())
      throw new Error(
        `Imagem não encontrada: ${ref}. Use o ID de uma imagem desta tarefa, um anexo ou um caminho de arquivo.`,
      );
    if (info.size > 20_000_000)
      throw new Error(`A imagem passa de 20 MB: ${ref}`);
    return path;
  }
  // Where an agent asked to keep a copy: a PNG inside the task folder.
  private imageTarget(task: Task, saveAs: string, format = "png") {
    const target = resolve(
      task.cwd,
      extname(saveAs) ? saveAs : saveAs + "." + format,
    );
    const rel = relative(task.cwd, target);
    if (extname(target).toLowerCase() !== "." + format)
      throw new Error(`saveAs precisa ser um arquivo .${format}.`);
    if (!rel || rel.startsWith("..") || isAbsolute(rel))
      throw new Error("saveAs precisa ficar dentro da pasta da tarefa.");
    return target;
  }
  async imageTool(
    taskId: string,
    args: {
      prompt: string;
      inputImage?: string;
      images?: string[];
      aspect?: "square" | "landscape" | "portrait";
      background?: ImageOptions["background"];
      saveAs?: string;
      outputFormat?: ImageOptions["outputFormat"];
      frameCount?: number;
      frameDurationMs?: number;
    },
  ) {
    // A sub-agent's images belong to its conversation.
    taskId = roomOf(taskId);
    const t = this.task(taskId);
    if (t.mode === "plan")
      throw new Error("Geração de imagem desabilitada em modo planejamento.");
    const sizes = {
      square: "1024x1024",
      landscape: "1536x1024",
      portrait: "1024x1536",
    };
    // The reference picked in the panel is for the user's own generations.
    const options: ImageOptions = {
      ...t.images,
      inputImage: undefined,
      ...(args.outputFormat ? {
        outputFormat: args.outputFormat,
        frameCount: undefined,
        frameDurationMs: undefined,
        ...(args.outputFormat === "gif" && t.images.outputFormat !== "gif" ? { size: "auto" } : {}),
      } : {}),
      ...(args.frameCount !== undefined ? { frameCount: args.frameCount } : {}),
      ...(args.frameDurationMs !== undefined ? { frameDurationMs: args.frameDurationMs } : {}),
      ...(args.aspect ? { size: sizes[args.aspect] } : {}),
      ...(args.background ? { background: args.background } : {}),
    };
    const target = args.saveAs ? this.imageTarget(t, args.saveAs, options.outputFormat ?? "png") : undefined;
    const artifact = await this.generate(taskId, args.prompt, options, [
      ...(args.inputImage ? [args.inputImage] : []),
      ...(args.images ?? []),
    ]);
    if (target) {
      await mkdir(dirname(target), { recursive: true });
      await copyFile(artifact.path, target);
    }
    const bytes = await readFile(artifact.path);
    const info = imageInfo(bytes);
    const warnings: string[] = [];
    if (args.background === "transparent" && t.images.provider === "comfyui")
      warnings.push("O ComfyUI não aplica fundo transparente.");
    else if (args.background === "transparent" && !info.alpha)
      warnings.push(
        "O gerador não devolveu fundo transparente: a imagem não tem canal alfa.",
      );
    // Whether the generator kept the prompt; a format line may follow it.
    const sent = args.prompt.trim().replace(/\s+/g, " ");
    const used = artifact.revisedPrompt?.trim().replace(/\s+/g, " ");
    const kept = !used || used.startsWith(sent);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            id: artifact.id,
            path: artifact.path,
            ...(target ? { savedTo: target } : {}),
            provider: artifact.provider,
            model: artifact.model,
            width: info.width,
            height: info.height,
            format: info.format,
            ...(info.format === "gif" ? { frames: info.frames, durationMs: info.durationMs, preview: "Abra o arquivo GIF ou o painel de imagens para ver a animação." } : {}),
            transparent: info.alpha,
            promptKept: kept,
            ...(kept ? {} : { revisedPrompt: artifact.revisedPrompt }),
            ...(warnings.length ? { warnings } : {}),
          }),
        },
        ...(info.format === "png" ? [{ type: "image", ...(await this.imagePreview(bytes, info.alpha)) }] : []),
      ],
    };
  }
  private async publishImage(
    taskId: string,
    image: { prompt: string; data?: string; path?: string },
  ) {
    const raw = image.data
      ? Buffer.from(image.data, "base64")
      : await readFile(image.path!);
    const task = this.task(taskId);
    const bytes =
      task.agent === "antigravity" ? await ensurePngBuffer(raw) : raw;
    const artifact = await this.images.save(
      taskId,
      image.prompt,
      {
        ...task.images,
        provider: task.agent === "antigravity" ? "google" : "codex",
        model:
          task.agent === "antigravity" ? "image-generator" : codexImageModel,
      },
      bytes,
    );
    this.store.put("artifact", artifact);
    // Text after the image starts a new message below it.
    this.assistantIds.delete(taskId);
    this.thoughtIds.delete(taskId);
    this.entry(taskId, "image", image.prompt, { artifactId: artifact.id });
  }
  async importClaudeToAntigravity(cwd?: string) {
    const agy = this.agents.find((a) => a.id === "antigravity")?.selected;
    if (!agy)
      throw new Error(
        "O CLI do Antigravity (agy) não foi encontrado. Selecione o executável em Configurações → Agentes.",
      );
    const env = agentSessionEnv(
      "antigravity",
      this.secrets?.env("antigravity") ?? {},
      "subscription",
    );
    const result = await capture(
      agy.command,
      [...agy.args, "plugin", "import", "claude"],
      cwd || this.store.root,
      30_000,
      { env },
    );
    if (result.code !== 0)
      throw new Error(
        this.redact(
          result.stderr.trim() ||
            result.stdout.trim() ||
            `Falha ao importar configurações do Claude para o Antigravity (código ${result.code}).`,
        ),
      );
    this.commandCache.clear();
    return {
      message: this.redact(
        result.stdout.trim() ||
          "Plugins, skills e MCPs do Claude importados para o Antigravity.",
      ),
    };
  }
  async quota(agentId: AgentId, refresh = false) {
    const agent = this.agents.find((a) => a.id === agentId);
    if (!agent?.selected) throw new Error("CLI não encontrado.");
    if (
      !refresh &&
      agent.quota &&
      Date.now() - Date.parse(agent.quota.checkedAt) < 120_000
    )
      return agent.quota;
    let load = this.quotaLoads.get(agentId);
    if (!load) {
      load = probeQuota({ ...agent.selected, env: agentSessionEnv(agentId, this.secrets?.env(agentId) ?? {}, "subscription") }, this.store.root);
      this.quotaLoads.set(agentId, load);
      void load.finally(() => this.quotaLoads.delete(agentId)).catch(() => {});
    }
    try {
      agent.quota = await load;
      agent.quotaError = undefined;
      return agent.quota;
    } catch (e) {
      agent.quotaError = (e as Error).message;
      throw e;
    } finally {
      this.refresh();
    }
  }
  // Rolling updates from a running session replace windows with the same label.
  private mergeQuota(agentId: AgentId, windows: QuotaWindow[]) {
    const agent = this.agents.find((a) => a.id === agentId);
    if (!agent || !windows.length) return;
    const current = agent.quota?.windows ?? [];
    agent.quota = {
      ...agent.quota,
      windows: [
        ...current.map((w) => windows.find((n) => n.label === w.label) ?? w),
        ...windows.filter((n) => !current.some((w) => w.label === n.label)),
      ],
      checkedAt: new Date().toISOString(),
    };
    this.refresh();
  }
  async commands(taskId: string, refresh = false) {
    const t = this.task(taskId);
    const installation = this.agents.find((a) => a.id === t.agent)?.selected;
    // Listing starts the CLI in the folder, which loads project settings.
    if (!installation || !this.trusted(t)) return [];
    const key = `${t.agent}|${t.cwd}`;
    const cached = this.commandCache.get(key);
    if (!refresh && cached && Date.now() - cached.at < 300_000)
      return cached.list;
    const list = probeCommands(installation, t.cwd);
    this.commandCache.set(key, { at: Date.now(), list });
    list.catch(() => this.commandCache.delete(key));
    return list;
  }
  private cacheCommands(agent: AgentId, cwd: string, list: AgentCommand[]) {
    if (list.length)
      this.commandCache.set(`${agent}|${cwd}`, {
        at: Date.now(),
        list: Promise.resolve(list),
      });
  }
  savePrompt(input: Omit<SavedPrompt, "id" | "createdAt"> & { id?: string }) {
    if (input.projectId) this.store.get<Project>("project", input.projectId);
    const old = input.id
      ? this.store.get<SavedPrompt>("prompt", input.id)
      : undefined;
    const prompt = this.store.put<SavedPrompt>("prompt", {
      ...input,
      id: old?.id ?? randomUUID(),
      createdAt: old?.createdAt ?? new Date().toISOString(),
    });
    this.refresh();
    return prompt;
  }
  deletePrompt(id: string) {
    this.store.delete("prompt", id);
    this.refresh();
  }
  // Work an update restart would cut: turns, approvals, background work,
  // saved prompts and image generation.
  busy() {
    return (
      this.store
        .all<Task>("task")
        .some(
          (t) =>
            ["running", "waiting", "queued"].includes(t.status) ||
            !!t.background,
        ) ||
      [...this.quick.values()].some((q) => !!q.session) ||
      this.images.busy()
    );
  }
  // What keeps an ephemeral VM awake: agents acting. A task parked on an
  // approval or a question is waiting for the user, not acting, so it does
  // not hold the VM up on its own.
  activity(): { working: number; waiting: number } {
    let working = 0;
    let waiting = 0;
    for (const t of this.store.all<Task>("task")) {
      if (t.status === "running" || t.status === "queued" || t.background)
        working++;
      else if (t.status === "waiting") waiting++;
    }
    for (const q of this.quick.values()) if (q.session) working++;
    if (this.images.busy()) working++;
    return { working, waiting };
  }
  // Newest first, as the panel lists them.
  quickRuns() {
    return [...this.quick.values()].map((q) => q.run).reverse();
  }
  // Runs a saved prompt apart from the conversations: the open task only
  // lends its agent and model, and its project when the prompt is global.
  async startQuick(promptId: string, taskId?: string) {
    const prompt = this.store.get<SavedPrompt>("prompt", promptId);
    const open = taskId ? this.task(taskId) : undefined;
    const projectId = prompt.projectId || open?.projectId || "";
    const project = projectId
      ? this.store.get<Project>("project", projectId)
      : undefined;
    if (project && !project.trusted)
      throw new Error(
        "Confie no projeto antes de executar prompts nele. Abra uma tarefa do projeto e confirme.",
      );
    const agent =
      open?.agent ?? this.agents.find((a) => a.selected)?.id ?? "codex";
    const installation = this.agents.find((a) => a.id === agent)?.selected;
    if (!installation)
      throw new Error("Configure o executável do agente em Configurações.");
    const mcp = mcpFor(
      agent,
      this.store.settings().mcp,
      {},
      this.secrets
        ? agentSessionEnv(agent, this.secrets.env(agent), "subscription")
        : undefined,
    );
    const cwd = this.worksInProject(project)
      ? project.path
      : join(this.store.root, "scratch", "prompts");
    if (!this.worksInProject(project)) await mkdir(cwd, { recursive: true });
    const now = new Date().toISOString();
    const run: QuickRun = {
      id: randomUUID(),
      promptId,
      name: prompt.name,
      text: prompt.text,
      agent,
      model: open?.model ?? this.store.settings().defaultModels[agent] ?? "",
      effort: open?.effort || undefined,
      mode: prompt.mode,
      projectId,
      cwd,
      status: "running",
      reply: "",
      activity: [],
      startedAt: now,
    };
    const task: Task = {
      id: `prompt:${run.id}`,
      projectId,
      title: prompt.name,
      agent,
      model: run.model,
      effort: run.effort,
      cwd,
      worktree: false,
      mode: prompt.mode,
      status: "running",
      archived: false,
      createdAt: now,
      updatedAt: now,
      images: { ...defaultImages },
    };
    return this.launchQuick(run, task, installation, mcp);
  }
  private launchQuick(
    run: QuickRun,
    task: Task,
    installation: Installation,
    mcp: Record<string, any>,
  ) {
    const q: { run: QuickRun; session?: AgentSession } = { run };
    this.quick.set(run.id, q);
    q.session = this.createSession(installation, task, mcp, (e) =>
      this.quickEvent(run.id, e),
    );
    this.publishQuick(run.id, true);
    q.session
      .send(run.text, [])
      .catch((e) => this.endQuick(run.id, "failed", e.message));
    return run;
  }
  // Quick chat: questions and small jobs apart from the conversations, kept
  // only in memory. A follow-up resumes the same CLI session, so it keeps
  // the context of the previous answers.
  async startQuickChat(input: {
    text: string;
    agent: AgentId;
    mode: Task["mode"];
    // Where it works: a project's folder, or a scratch folder of Codebit.
    projectId?: string;
    after?: string;
  }) {
    const text = input.text.trim();
    if (!text) throw new Error("Escreva a mensagem.");
    const previous = input.after ? this.quick.get(input.after)?.run : undefined;
    if (input.after && !previous)
      throw new Error("Este chat rápido terminou. Comece um novo.");
    if (previous && ["running", "waiting"].includes(previous.status))
      throw new Error("Aguarde a resposta anterior.");
    let base: Pick<
      QuickRun,
      "agent" | "model" | "effort" | "projectId" | "cwd"
    >;
    if (previous) base = previous;
    else {
      const project = input.projectId
        ? this.store.get<Project>("project", input.projectId)
        : undefined;
      if (project && !project.trusted)
        throw new Error(
          "Confie no projeto antes de usar o chat rápido nele. Abra uma tarefa do projeto e confirme.",
        );
      const cwd = this.worksInProject(project)
        ? project.path
        : join(this.store.root, "scratch", "quick");
      if (!this.worksInProject(project)) await mkdir(cwd, { recursive: true });
      base = {
        agent: input.agent,
        model: this.store.settings().defaultModels[input.agent] ?? "",
        projectId: project?.id ?? "",
        cwd,
      };
    }
    const installation = this.agents.find((a) => a.id === base.agent)?.selected;
    if (!installation)
      throw new Error("Configure o executável do agente em Configurações.");
    const now = new Date().toISOString();
    const run: QuickRun = {
      ...base,
      id: randomUUID(),
      kind: "chat",
      promptId: "",
      name: "Chat rápido",
      text,
      mode: input.mode,
      status: "running",
      reply: "",
      activity: [],
      startedAt: now,
      nativeId: previous?.nativeId,
    };
    // Only the latest message's run is kept; the chat panel has the rest.
    if (previous) await this.dismissQuick(previous.id);
    return this.launchQuick(
      run,
      {
        id: `quick:${run.id}`,
        projectId: run.projectId,
        title: run.name,
        agent: run.agent,
        model: run.model,
        effort: run.effort,
        cwd: run.cwd,
        worktree: false,
        mode: run.mode,
        status: "running",
        archived: false,
        createdAt: now,
        updatedAt: now,
        images: { ...defaultImages },
        nativeId: previous?.nativeId,
      },
      installation,
      mcpFor(
        run.agent,
        this.store.settings().mcp,
        {},
        this.secrets
          ? agentSessionEnv(
              run.agent,
              this.secrets.env(run.agent),
              "subscription",
            )
          : undefined,
      ),
    );
  }
  // A quick chat worth keeping becomes a conversation with every exchange,
  // resuming the same CLI session.
  async keepQuickChat(
    id: string,
    turns: { user: string; assistant: string }[],
  ) {
    const run = this.quick.get(id)?.run;
    if (!run || run.status === "running" || run.status === "waiting")
      throw new Error("Aguarde a resposta terminar.");
    const first = turns[0]?.user.split("\n")[0].trim() || "Chat rápido";
    const t = await this.createTask({
      projectId: run.projectId,
      title: first.slice(0, 60),
      agent: run.agent,
      cwd: run.cwd,
    });
    const task = this.store.put<Task>("task", {
      ...t,
      model: run.model,
      effort: run.effort ?? "",
      mode: run.mode,
      nativeId: run.nativeId,
    });
    for (const turn of turns) {
      this.entry(task.id, "user", turn.user);
      if (turn.assistant)
        this.entry(task.id, "assistant", turn.assistant, { agent: run.agent });
    }
    await this.dismissQuick(id);
    return task;
  }
  private quickEvent(id: string, e: AgentEvent) {
    const q = this.quick.get(id);
    if (!q?.session || this.disposed) return;
    const run = q.run;
    if (e.type === "text") run.reply = this.redact(run.reply + e.text);
    else if (e.type === "activity") {
      run.activity.push(this.redact(e.text));
    } else if (e.type === "outcome") {
      return;
    } else if (e.type === "native") run.nativeId = e.id;
    else if (e.type === "quota") this.mergeQuota(run.agent, e.windows);
    else if (
      e.type === "request" &&
      run.mode === "plan" &&
      e.request.tool === "ExitPlanMode"
    )
      // Claude asks to leave plan mode even to answer; a read-only prompt
      // never leaves it, so the answer must come right away.
      q.session.respond(e.request.id, {
        decision: "decline",
        message:
          "Este pedido é só de leitura: não saia do modo de planejamento. Responda aqui mesmo, por completo, sem alterar arquivos.",
      });
    else if (e.type === "request") {
      run.request = e.request;
      run.status = "waiting";
      this.attention({
        title: run.name,
        body: `Aguardando você: ${e.request.title}`,
      });
    } else if (e.type === "done") return this.endQuick(id, "done");
    else if (e.type === "error") return this.endQuick(id, "failed", e.text);
    else return;
    this.publishQuick(id);
  }
  private endQuick(id: string, status: QuickRun["status"], error?: string) {
    const q = this.quick.get(id);
    if (!q?.session) return;
    q.session.close();
    q.session = undefined;
    Object.assign(q.run, { status, error, request: undefined });
    this.publishQuick(id, true);
    const chat = q.run.kind === "chat";
    if (status === "done")
      this.attention({
        title: q.run.name,
        body: chat ? "Resposta pronta." : "Prompt concluído.",
      });
    if (status === "failed")
      this.attention({
        title: q.run.name,
        body: chat ? "O chat rápido falhou." : "O prompt falhou.",
      });
  }
  private publishQuick(id: string, now = false) {
    const q = this.quick.get(id);
    if (!q || (q.timer && !now)) return;
    clearTimeout(q.timer);
    const send = () => {
      q.timer = undefined;
      this.emit({
        type: "quick",
        run: { ...q.run, activity: [...q.run.activity] },
      });
    };
    if (now) send();
    else q.timer = setTimeout(send, 60);
  }
  respondQuick(id: string, value: any) {
    const q = this.quick.get(id);
    if (!q?.session || !q.run.request)
      throw new Error("Esta solicitação não está mais ativa.");
    q.session.respond(q.run.request.id, value);
    Object.assign(q.run, { request: undefined, status: "running" });
    this.publishQuick(id, true);
  }
  async stopQuick(id: string) {
    const q = this.quick.get(id);
    if (q?.session) await q.session.interrupt().catch(() => {});
    this.endQuick(id, "interrupted");
  }
  async dismissQuick(id: string) {
    await this.stopQuick(id);
    clearTimeout(this.quick.get(id)?.timer);
    this.quick.delete(id);
    this.emit({ type: "quick-removed", id });
  }
  // Keeps a finished run as a conversation that resumes the same session.
  async keepQuick(id: string) {
    const run = this.quick.get(id)?.run;
    if (!run || run.status === "running" || run.status === "waiting")
      throw new Error("Aguarde o prompt terminar.");
    const t = await this.createTask({
      projectId: run.projectId,
      title: run.name,
      agent: run.agent,
      cwd: run.cwd,
    });
    const task = this.store.put<Task>("task", {
      ...t,
      model: run.model,
      effort: run.effort ?? "",
      mode: run.mode,
      nativeId: run.nativeId,
    });
    this.entry(task.id, "user", run.text);
    if (run.reply)
      this.entry(task.id, "assistant", run.reply, { agent: run.agent });
    await this.dismissQuick(id);
    return task;
  }
  // Before an ephemeral VM shuts down: work in Git repositories that is not on
  // a remote yet would die with its disk. An agent is asked to commit and push
  // as the user would have asked; whatever is still pending afterwards (or when
  // no agent can do it) goes, mechanically, to a branch of its own.
  saveGitWork(opts: { maxMs?: number; agentMs?: number } = {}) {
    this.gitSaving ??= this.runGitSave(opts).finally(() => {
      this.gitSaving = undefined;
    });
    return this.gitSaving;
  }
  private async runGitSave(opts: { maxMs?: number; agentMs?: number }) {
    const deadline = Date.now() + (opts.maxMs ?? 480_000);
    const agentMs = opts.agentMs ?? 240_000;
    const tasks = this.store.all<Task>("task");
    // Where agents may have left work: project folders and task worktrees.
    const places = new Map<
      string,
      { path: string; label: string; project?: Project; task?: Task }
    >();
    for (const project of this.store.all<Project>("project"))
      if (!project.deliveries && existsSync(project.path))
        places.set(resolve(project.path).toLowerCase(), {
          path: project.path,
          label: project.name,
          project,
        });
    for (const task of tasks)
      if (task.worktree && existsSync(task.cwd)) {
        const project = this.findProject(task.projectId);
        places.set(resolve(task.cwd).toLowerCase(), {
          path: task.cwd,
          label: `${project?.name ?? "worktree"} · ${task.title}`,
          project,
          task,
        });
      }
    const reports: GitSaveReport[] = [];
    for (const place of places.values()) {
      const before = await repoWork(place.path).catch(() => undefined);
      if (!before || !workPending(before)) continue;
      const report: GitSaveReport = {
        project: place.label,
        path: place.path,
        branch: before.branch,
        dirty: before.dirty,
        unpushed: before.unpushed,
        result: "falhou",
      };
      reports.push(report);
      const related = tasks
        .filter((t) =>
          place.task
            ? t.id === place.task.id
            : t.projectId === place.project?.id && !t.worktree,
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const latest = related[0];
      const note = () => {
        if (!latest) return;
        try {
          this.entry(
            latest.id,
            report.result === "agente" || report.result === "autosave"
              ? "activity"
              : "warning",
            gitSaveNote(report),
          );
        } catch {}
      };
      if (!before.remote) {
        report.result = "sem-remoto";
        report.detail = "o repositório não tem remoto configurado";
        note();
        continue;
      }
      let work = before;
      const busy = related.some(
        (t) =>
          ["running", "queued", "waiting"].includes(t.status) ||
          this.busyTask(t.id),
      );
      // The agent of the repository's latest conversation; failing that, one
      // of the CLIs that run on the user's subscription. An agent billed per
      // use is never picked here on its own.
      const agent =
        (latest && this.agents.find((a) => a.id === latest.agent && a.selected)) ||
        (["claude", "codex", "antigravity", "devin"] as AgentId[])
          .map((id) => this.agents.find((a) => a.id === id && a.selected))
          .find((a) => !!a);
      let agentPushed = false;
      if (!place.project?.trusted)
        report.detail = "o projeto não é confiável para agentes";
      else if (busy)
        report.detail = "havia uma conversa trabalhando neste repositório";
      else if (!agent?.selected) report.detail = "nenhum agente disponível";
      else if (deadline - Date.now() < 90_000)
        report.detail = "não havia tempo para um agente";
      else {
        const turn = await this.agentTurn(
          agent.id,
          agent.selected,
          place.project.id,
          place.path,
          gitSavePrompt(before),
          Math.min(agentMs, deadline - Date.now() - 60_000),
        );
        work = (await repoWork(place.path).catch(() => undefined)) ?? before;
        agentPushed =
          work.unpushed === 0 &&
          (work.head !== before.head || before.unpushed > 0);
        if (!agentPushed)
          report.detail =
            turn === "timeout"
              ? "o agente não terminou a tempo"
              : turn === "failed"
                ? "o agente falhou"
                : work.head !== before.head
                  ? "o agente fez o commit, mas o push não passou"
                  : "o agente terminou sem enviar o trabalho";
      }
      if (agentPushed) {
        report.result = "agente";
        report.commit = work.head.slice(0, 7);
      }
      if (workPending(work)) {
        // Whatever is still only here, including files the agent left out.
        try {
          const saved = await autosave(work, {
            pushTimeoutMs: Math.max(20_000, Math.min(120_000, deadline - Date.now())),
          });
          report.savedTo = saved.branch;
          if (!agentPushed) {
            report.result = "autosave";
            report.commit = saved.commit.slice(0, 7);
          } else
            report.detail = `${work.dirty} arquivo(s) que ficaram fora do commit foram guardados em ${saved.branch}`;
        } catch (e) {
          report.detail = [report.detail, (e as Error).message]
            .filter(Boolean)
            .join("; ");
        }
      }
      note();
    }
    return reports;
  }
  // One turn of an agent with nobody watching: every request is declined.
  private agentTurn(
    agent: AgentId,
    installation: Installation,
    projectId: string,
    cwd: string,
    text: string,
    timeoutMs: number,
  ) {
    return new Promise<"done" | "failed" | "timeout">((settle) => {
      const now = new Date().toISOString();
      const task: Task = {
        id: `gitsave:${randomUUID()}`,
        projectId,
        title: "Salvar trabalho antes do desligamento",
        agent,
        model: this.store.settings().defaultModels[agent] ?? "",
        effort: "",
        cwd,
        worktree: false,
        mode: "bypass",
        status: "running",
        archived: false,
        createdAt: now,
        updatedAt: now,
        images: { ...defaultImages },
      };
      let session: AgentSession | undefined;
      let over = false;
      const end = (how: "done" | "failed" | "timeout") => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        const s = session;
        if (s) {
          this.unattended.delete(s);
          void (how === "timeout" ? s.interrupt().catch(() => {}) : Promise.resolve())
            .finally(() => s.close());
        }
        settle(how);
      };
      const timer = setTimeout(() => end("timeout"), Math.max(1, timeoutMs));
      try {
        session = this.createSession(
          installation,
          task,
          mcpFor(
            agent,
            this.store.settings().mcp,
            {},
            this.secrets
              ? agentSessionEnv(agent, this.secrets.env(agent), "subscription")
              : undefined,
          ),
          (e) => {
            if (over) return;
            if (e.type === "request")
              session?.respond(e.request.id, {
                decision: "decline",
                message:
                  "Ninguém está disponível para aprovar: a VM está desligando. Siga sem esta ação.",
              });
            else if (e.type === "done") end("done");
            else if (e.type === "error") end("failed");
          },
        );
        this.unattended.add(session);
        session.send(text, []).catch(() => end("failed"));
      } catch {
        end("failed");
      }
    });
  }
  close() {
    for (const s of this.unattended) s.close();
    this.unattended.clear();
    for (const [id, review] of this.reviews) {
      review.controller.abort();
      review.run.status = "interrupted";
      review.run.endedAt = new Date().toISOString();
      this.store.put("review", review.run);
      this.updateTask(id, { review: review.run, status: "interrupted" });
    }
    this.reviews.clear();
    this.disposed = true;
    for (const id of [...this.baselines.keys()]) this.setBaseline(id);
    for (const pending of this.handoffSummaries.values())
      pending.reject(new Error("Geração do prompt de transferência interrompida ao fechar o Codebit."));
    this.handoffSummaries.clear();
    for (const q of this.quick.values()) {
      clearTimeout(q.timer);
      q.session?.close();
    }
    this.catalogAbort.abort();
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    for (const [id, s] of this.sessions) {
      this.updateTask(id, { status: "interrupted" });
      s.close();
    }
    this.sessions.clear();
    this.images.close();
    this.local.close();
  }
}
