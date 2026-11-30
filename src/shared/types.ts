// Shown in the UI and sent to the CLIs. Bump with package.json; a test checks both.
export const appVersion = "0.2.7";
export type AgentId =
  | "codex"
  | "claude"
  | "devin"
  | "antigravity"
  | "deepseek"
  | "venice"
  | "local";
export const agentIds: AgentId[] = [
  "codex",
  "claude",
  "devin",
  "antigravity",
  "deepseek",
  "venice",
  "local",
];
export const agentNames: Record<AgentId, string> = {
  codex: "Codex",
  claude: "Claude",
  devin: "Devin",
  antigravity: "Antigravity",
  deepseek: "DeepSeek",
  venice: "Venice",
  local: "Local",
};
export type ImageProviderId = "codex" | "openai" | "google" | "comfyui" | "venice";
// Agents that run on the Codex CLI and speak its App Server protocol: the
// Venice agent is the Codex CLI with Venice as the model provider.
export const codexCli = (agent: AgentId) =>
  agent === "codex" || agent === "venice" || agent === "local";
export const imageProviderNames: Record<ImageProviderId, string> = {
  codex: "Codex",
  openai: "OpenAI",
  google: "Google",
  comfyui: "ComfyUI",
  venice: "Venice",
};
export type TaskStatus =
  "idle" | "queued" | "running" | "waiting" | "interrupted" | "failed";
export interface Model {
  id: string;
  name: string;
  verified?: boolean;
  efforts?: string[];
  defaultEffort?: string;
  description?: string;
  resolvedModel?: string;
  contextWindow?: number;
}
// Slash commands and skills offered by the agent CLI for a folder.
export interface AgentCommand {
  name: string;
  description: string;
  kind: "skill" | "command";
  hint?: string;
  path?: string;
}
export interface ContextUsage {
  used: number;
  size?: number;
  // What it is made of, when the CLI tells (Claude Code), in display order:
  // instructions, tools, skills, conversation and the compaction reserve.
  parts?: ContextPart[];
  // Tool definitions kept out until the agent searches for them.
  deferred?: number;
}
export interface ContextPart {
  id: "instructions" | "tools" | "skills" | "conversation" | "reserve";
  tokens: number;
  // The heaviest pieces of the part: memory files, MCP servers, skills…
  items?: { label: string; tokens: number }[];
}
// Plan usage reported by the agent CLI for the logged-in account.
export interface QuotaWindow {
  label: string;
  usedPercent: number;
  // Unix seconds.
  resetsAt?: number;
}
export interface AgentQuota {
  plan?: string;
  windows: QuotaWindow[];
  note?: string;
  checkedAt: string;
}
// A task on the multitask board with its latest activity.
export interface BoardCard {
  task: Task;
  // Recent conversation, followed by requests still waiting for the user.
  entries: Entry[];
  artifact?: Artifact;
}
export interface QueuedMessage {
  id: string;
  text: string;
  attachments: string[];
  createdAt: string;
}
export interface Installation {
  agent: AgentId;
  path: string;
  command: string;
  args: string[];
  version: string;
  error?: string;
  // Extra environment of a session's process: the user's secrets.
  env?: Record<string, string>;
}
// A value the user keeps in Codebit, such as an API key. Only the name and
// the description reach the interface; the value stays encrypted and goes to
// the agents' processes as an environment variable.
export interface UserSecret {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}
export const secretNamePattern = /^[A-Z_][A-Z0-9_]{0,99}$/;
// Variables a CLI reads for its own login or settings. A secret with one of
// these names would, for example, switch Claude Code from the subscription to
// billing an API key, so it is not given to that agent.
const agentOwnVariables: Record<AgentId, RegExp> = {
  claude: /^(ANTHROPIC_|CLAUDE_)/,
  codex: /^(CODEX_|OPENAI_BASE_URL$)/,
  devin: /^(DEVIN_|WINDSURF_)/,
  // GEMINI_API_KEY moves Antigravity CLI off the Google account login.
  antigravity: /^(AGY_|GEMINI_|GOOGLE_)/,
  // The API key is intentional; global DSH home/endpoint overrides are not.
  deepseek: /^(DSH_|DEEPSEEK_BASE_URL$)/,
  // The Venice agent runs on the Codex CLI with its own provider.
  venice: /^(CODEX_|OPENAI_BASE_URL$)/,
  local: /^(CODEX_|OPENAI_|CODEBIT_LOCAL_)/,
};
export function secretBlockedFor(name: string, agent: AgentId) {
  if (
    name === "CODEX_API_KEY" ||
    name === "CLAUDE_API_KEY" ||
    name === "ANTIGRAVITY_API_KEY"
  )
    return (
      name !==
      (agent === "codex"
        ? "CODEX_API_KEY"
        : agent === "claude"
          ? "CLAUDE_API_KEY"
          : agent === "antigravity"
            ? "ANTIGRAVITY_API_KEY"
            : "")
    );
  return agentOwnVariables[agent].test(name);
}
export interface AgentInfo {
  id: AgentId;
  name: string;
  installations: Installation[];
  selected?: Installation;
  auth: "unknown" | "ready" | "missing" | "error";
  authMessage?: string;
  models: Model[];
  catalogStatus?: "loading" | "ready" | "error";
  catalogError?: string;
  quota?: AgentQuota;
  quotaError?: string;
}
export interface Project {
  id: string;
  name: string;
  path: string;
  git: boolean;
  trusted: boolean;
  hidden?: boolean;
  // Created by name inside Codebit's own projects folder (on the cloud VM,
  // in Google Drive). The folder only receives deliveries: its conversations
  // work in a folder of their own and hand finished files over.
  deliveries?: boolean;
}
export type DeliveryGroup = "entrega" | "peca" | "script";
export interface ProjectDelivery {
  name: string;
  group: DeliveryGroup;
  version: number;
  // Paths relative to the project folder.
  file: string;
  size: number;
  updatedAt: string;
  // The single previous version kept beside the current one.
  previous?: { version: number; file: string; size: number };
  note?: string;
  taskId?: string;
}
// What became of one repository's unsent work before a shutdown.
export interface GitSaveReport {
  // The project (and conversation, for a worktree) as the user knows it.
  project: string;
  path: string;
  branch: string;
  dirty: number;
  unpushed: number;
  // agente: an agent committed and pushed it; autosave: saved to a branch of
  // its own, the working branch untouched; sem-remoto and falhou: it is still
  // only on this machine.
  result: "agente" | "autosave" | "sem-remoto" | "falhou";
  // The autosave branch, when something went there.
  savedTo?: string;
  commit?: string;
  detail?: string;
}
export interface ProjectDeliveries {
  projectId: string;
  path: string;
  items: ProjectDelivery[];
  // Everything in the project folder, and the files that did not come in as a delivery.
  files: number;
  bytes: number;
  strayFiles: number;
}
export interface ImageOptions {
  outputFormat?: "png" | "gif";
  frameCount?: number;
  frameDurationMs?: number;
  provider: ImageProviderId;
  model: string;
  quality: "auto" | "low" | "medium" | "high";
  size: string;
  workflow: string;
  seed: number;
  inputImage?: string;
  // Transparent works with GPT Image; ComfyUI presets ignore it.
  background?: "auto" | "transparent" | "opaque";
}
export type TaskMode = "plan" | "execute" | "bypass";
export interface Task {
  // Independent priority for each agent in this conversation. Missing = subscription first.
  apiPriority?: Partial<Record<"codex" | "claude" | "antigravity", boolean>>;
  // Last selected access, for display; never carries credentials.
  agentAccess?: { agent: AgentId; mode: "subscription" | "api"; reason: "priority" | "quota" | "default" };
  id: string;
  // Empty for conversations without a project; they run in a Codebit folder.
  projectId: string;
  title: string;
  agent: AgentId;
  model: string;
  modelInfo?: Model;
  // Each agent retains the user's selection when switching away and back.
  agentModels?: Partial<Record<AgentId, { model: string; effort?: string; modelInfo?: Model }>>;
  cwd: string;
  effort?: string;
  worktree: boolean;
  mode: TaskMode;
  status: TaskStatus;
  nativeId?: string;
  // Native sessions of agents used earlier in this task, for switching back.
  nativeIds?: Partial<Record<AgentId, string>>;
  // Set when the agent changed; the next message carries the missed context.
  contextPending?: boolean;
  // Last entry each agent saw before the task switched away from it.
  seen?: Partial<Record<AgentId, string>>;
  // Context window usage reported by the agent in its latest turn.
  context?: ContextUsage;
  // Messages waiting to be sent after the current response.
  queue?: QueuedMessage[];
  // When the task was placed on the multitask board; absent when off it.
  boardAt?: string;
  // Background commands and sub-agents of the open session, if any.
  background?: number;
  // The latest plan proposed in plan mode, kept as a .md file.
  plan?: { text: string; path: string; agent: AgentId; at: string; revision?: string; sourceEntryId?: string };
  reviewer?: import("./reviewer").ReviewerOptions;
  review?: import("./reviewer").ReviewRun;
  // The CLI's own sub-agents (Claude's Agent tool, Codex multi-agent).
  // Missing = allowed; false keeps all the work in the main session.
  nativeSubagents?: boolean;
  // Managed Codebit skills enabled specifically for this task. Missing = inherit
  // project/global library skills; empty array = explicitly run without skills.
  skillIds?: string[];
  // Set for A/B tasks created by Skill Tester so they stay out of the main sidebar.
  skillTestId?: string;
  // Orchestrator mode: main conversation can spawn and coordinate real child tasks.
  orchestrator?: boolean;
  // Parent orchestrator task that spawned this child session (shown nested in sidebar).
  orchestratorParentId?: string;
  // Optional short role label assigned by the orchestrator (e.g. "Construtor", "Revisor").
  orchestratorRole?: string;
  parentId?: string;
  gamingBenchBatch?: {
    id: string;
    title: string;
    category: string;
    createdAt: string;
  };
  // Video Studio (Quadro) link: keeps episode Edição / Assets sessions tied to their episode.
  studio?: {
    channelId: string;
    seriesId: string;
    episodeId: string;
    role: "edicao" | "assets";
  };
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  images: ImageOptions;
}
export interface RequestPrompt {
  id: string;
  kind: "approval" | "question";
  title: string;
  detail: string;
  questions?: {
    id: string;
    question: string;
    options?: string[];
    multiSelect?: boolean;
  }[];
  choices?: string[];
  // The tool asking, when the CLI says (Claude: ExitPlanMode, Bash…).
  tool?: string;
  // Approval to leave plan mode; the plan itself is in the side panel.
  plan?: boolean;
  // A social media post waiting for the user: exactly what goes out.
  social?: SocialPreview;
  // A Discord action that always asks (delete, ban, Administrator...).
  discord?: boolean;
  // A command that deletes files or throws away work: what it reaches.
  blast?: BlastPreview;
  // An internal browser step waiting for the human user (OAuth, 2FA, CAPTCHA).
  browser?: { reason: string; url?: string };
}
// What a destructive command would reach, measured before it runs.
export interface BlastPreview {
  summary: string;
  files: number;
  dirs: number;
  bytes: number;
  // The heaviest items, relative to the task folder when inside it.
  entries: { path: string; bytes: number; dir: boolean }[];
  more: number;
  // Something it deletes is outside the task folder (scratch aside).
  outside: boolean;
  // Files that were there before the conversation began, temporary and cache
  // folders aside: deleting them is what makes a command stop.
  existing?: { files: number; bytes: number };
  // What is only known at run time may reach such files.
  reachesExisting?: boolean;
  // What is in caches and scratch folders: routine, it never asks.
  temporary?: { files: number; bytes: number };
  // The count stopped early (a very large folder).
  partial?: boolean;
  // Filters (find, -Include) decide what goes: the numbers are the most.
  filtered?: boolean;
  // Why part of the scope could not be worked out (variables, wildcards).
  unknown?: string;
  // Files whose uncommitted changes Git would throw away.
  git?: string[];
  gitMore?: number;
}
// Given to the agents' sessions: what a command would delete. "asking" is
// true when an approval is already being shown, false for a command about to
// run on its own, which only stops when it is risky.
export type InspectCommand = (
  command: string,
  asking: boolean,
  cwd?: string,
) => Promise<BlastPreview | undefined>;
// Stops commands that delete files from before the conversation or throw
// away uncommitted Git changes.
export interface DeleteGuardSettings {
  enabled: boolean;
}
// "61,2 GB", "340 KB".
export const formatBytes = (n: number) =>
  n >= 1024 ** 3
    ? `${(n / 1024 ** 3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB`
    : n >= 1024 ** 2
      ? `${(n / 1024 ** 2).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`
      : n >= 1024
        ? `${Math.round(n / 1024)} KB`
        : `${n} bytes`;
export const defaultDeleteGuard: DeleteGuardSettings = { enabled: true };
export type SocialNetwork = "instagram" | "patreon" | "linkedin";
export const socialNetworkNames: Record<SocialNetwork, string> = {
  instagram: "Instagram",
  patreon: "Patreon",
  linkedin: "LinkedIn",
};
// A social account connected to one project. Tokens live apart, encrypted.
export interface SocialAccount {
  id: string;
  projectId: string;
  network: SocialNetwork;
  // @username on Instagram, the user name on Patreon.
  name: string;
  // Instagram: the professional account's id and type.
  userId?: string;
  accountType?: string;
  // LinkedIn member URN (urn:li:person:...).
  memberUrn?: string;
  // Instagram tokens last 60 days; Codebit renews them before that.
  expiresAt?: string;
  refreshedAt?: string;
  createdAt: string;
  // The last renewal or check that failed, shown in Settings.
  error?: string;
}
// The Discord bot of a project, for codebit_discord. The token lives apart,
// encrypted, and never reaches the agents.
export interface DiscordConnection {
  id: string;
  projectId: string;
  botId: string;
  botName: string;
  applicationId: string;
  // Privileged intents on in the Developer Portal: listing members and
  // reading message content need them.
  membersIntent: boolean;
  contentIntent: boolean;
  createdAt: string;
  // The last check that failed, shown in Settings.
  error?: string;
}
export interface SocialPreview {
  network: SocialNetwork;
  account: string;
  // Files exactly as they will be published (Instagram: converted JPEGs).
  images: string[];
  text: string;
  title?: string;
  // Instagram: feed or story. Patreon: who can see the post.
  kind?: string;
  audience?: string;
}
export interface SocialPost {
  id: string;
  projectId: string;
  taskId?: string;
  network: SocialNetwork;
  accountId: string;
  url?: string;
  mediaId?: string;
  text: string;
  title?: string;
  images: string[];
  createdAt: string;
  deletedAt?: string;
}
export interface Entry {
  id: string;
  taskId: string;
  kind:
    | "user"
    | "assistant"
    | "activity"
    | "warning"
    | "error"
    | "image"
    | "request"
    | "thought";
  text: string;
  createdAt: string;
  request?: RequestPrompt;
  reviewId?: string;
  // A local context command, rather than a new request about the work.
  contextCommand?: boolean;
  artifactId?: string;
  attachments?: string[];
  resolved?: boolean;
  agent?: AgentId;
  // The member who wrote it, in a former team or specialist conversation,
  // by handle; kept to show the history.
  member?: string;
  // Who a message of the user went to there, by handle ("*": everyone).
  to?: string[];
  // Heading of a warning card (conflict when unset, as in older entries).
  title?: string;
  // Result of the tool call behind an activity row, once it is known.
  ok?: boolean;
}
// A quick request kept in the sidebar and run apart from the conversations.
export interface SavedPrompt {
  id: string;
  name: string;
  text: string;
  // Empty for prompts available in every project.
  projectId: string;
  mode: Task["mode"];
  createdAt: string;
}
// A run of a saved prompt; it lives in memory while Codebit is open.
export interface QuickRun {
  id: string;
  // A saved prompt's run, or a message of the quick chat.
  kind?: "prompt" | "chat";
  promptId: string;
  name: string;
  text: string;
  agent: AgentId;
  model: string;
  effort?: string;
  mode: Task["mode"];
  projectId: string;
  cwd: string;
  status: "running" | "waiting" | "done" | "failed" | "interrupted";
  reply: string;
  activity: string[];
  request?: RequestPrompt;
  error?: string;
  nativeId?: string;
  startedAt: string;
}
export interface Artifact {
  id: string;
  taskId: string;
  path: string;
  prompt: string;
  provider: ImageProviderId;
  model: string;
  createdAt: string;
  options: ImageOptions;
  // The prompt the generator used, when the provider rewrites it (Codex).
  revisedPrompt?: string;
  // Images sent to be edited or used as references, in order.
  references?: string[];
}
export interface Workflow {
  id: string;
  name: string;
  kind: "generate" | "edit";
  graph: Record<string, any>;
  bindings: Record<string, string>;
  builtin?: boolean;
}
export interface McpConfig {
  id: string;
  name: string;
  // "both" predates Devin and means every agent.
  agent: AgentId | "both";
  enabled: boolean;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}
export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  agent: AgentId;
  source: string;
}
export type ManagedSkillStatus = "library" | "testing" | "archived";
export interface ManagedSkill {
  id: string;
  name: string;
  description: string;
  group: string;
  status: ManagedSkillStatus;
  // Only applied automatically when status === "library".
  global: boolean;
  projectIds: string[];
  path: string;
  dir: string;
  tokens: number;
  lines: number;
  hasScripts: boolean;
  origin?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}
export type SkillTestOutcome = "pending" | "approved" | "extracted" | "rejected";
export interface SkillTestProposal {
  mainPrompt: string;
  edgePrompt: string;
  criteria: string[];
}
export interface SkillTestRun {
  id: string;
  skillId: string;
  skillName: string;
  skillGroup: string;
  prompt: string;
  scenarioKind: "main" | "edge" | "custom";
  agent: AgentId;
  model: string;
  effort: string;
  mode: TaskMode;
  projectId: string;
  controlTaskId: string;
  skillTaskId: string;
  createdAt: string;
  decidedAt?: string;
  outcome: SkillTestOutcome;
  note?: string;
  extractedSkillId?: string;
}
export interface SkillTestSideSummary {
  taskId: string;
  status: TaskStatus;
  durationMs: number;
  tokensUsed?: number;
  toolCalls: number;
  toolErrors: number;
  skillReadCalled: boolean;
  reply: string;
  files: string[];
  gitDiff?: string;
  pendingRequest?: Entry;
  error?: string;
}
export interface SkillTestDetail {
  run: SkillTestRun;
  control: SkillTestSideSummary;
  withSkill: SkillTestSideSummary;
}
export interface Settings {
  voice?: import("./voice").VoiceOptions;
  // Interface language; Portuguese when unset.
  language?: import("./i18n").Language;
  cliPaths: Partial<Record<AgentId, string>>;
  comfyUrl: string;
  // ComfyUI install folder; the server is started from it when it is down.
  comfyPath?: string;
  // Venice blurs adult images unless this is false.
  veniceSafeMode?: boolean;
  defaultModels: Record<AgentId, string>;
  mcp: McpConfig[];
  workflows: Workflow[];
  // Standing instructions sent to every agent.
  guidelines?: string;
  // Windows notifications when a task ends, fails or needs the user.
  notifications?: boolean;
  // Mode of new tasks; Bypass when unset.
  defaultMode?: Task["mode"];
  // Confirmation before commands that delete a lot or discard work.
  deleteGuard?: DeleteGuardSettings;
  defaultReviewer?: import("./reviewer").ReviewerOptions;
  // Folder with new builds; the running portable's folder when unset.
  updateFolder?: string;
  hasOpenAIKey?: boolean;
  gamingBenchPrompts?: GamingBenchPrompt[];
}
export interface GamingBenchPrompt {
  id: string;
  category: "frontier" | "mid" | "economic";
  name: string;
  prompt: string;
}
export const defaultGuidelines =
  "Ferramentas desatualizadas: se uma ferramenta ou CLI necessária estiver desatualizada (Codex, Claude Code, Devin, Antigravity ou dependências que eles usam), você tem permissão para atualizá-la diretamente, sem pedir confirmação, e deve atualizar também as informações internas que dependem da versão (configurações, documentação e registros do projeto). Ao terminar, informe a versão anterior e a nova. Se a instalação for gerenciada por outro aplicativo, como o Devin Desktop, explique como atualizar em vez de forçar.";
export interface ImageModel extends Model {
  provider: ImageProviderId;
  available: boolean;
  reason?: string;
  workflow?: string;
  kind?: "generate" | "edit";
}
// Self update from a folder of portable builds.
export interface UpdateState {
  current: string;
  folder?: string;
  available?: { version: string; path: string };
  // waiting: the user asked to update and something is still running.
  status: "idle" | "waiting" | "applying";
  error?: string;
}
// Running from the project folder instead of a packaged build.
export interface SourceState {
  root?: string;
  building: boolean;
  error?: string;
  // Built since this window (interface) or process (core) loaded.
  interface: boolean;
  core: boolean;
  builtAt?: string;
  // The user asked to restart and something is still running.
  waiting?: boolean;
}
export interface Snapshot {
  projects: Project[];
  tasks: Task[];
  prompts: SavedPrompt[];
  update?: UpdateState;
  source?: SourceState;
  settings: Settings;
  agents: AgentInfo[];
  secrets: UserSecret[];
  skills?: ManagedSkill[];
  skillTests?: SkillTestRun[];
}
export type AgentEvent =
  | { type: "text"; text: string }
  // What the agent thinks between actions, as its CLI summarizes it.
  | { type: "thought"; text: string }
  // Files lists what an edit tool changed, to spot conflicting chats; key
  // identifies the action with its full input, to spot an agent repeating it.
  // id: the tool call, so its outcome marks the same row.
  | {
      type: "activity";
      text: string;
      files?: string[];
      key?: string;
      id?: string;
    }
  // Whether a tool call (command, edit, MCP tool) worked.
  | { type: "outcome"; ok: boolean; id?: string }
  // A plan proposed in plan mode (Claude's ExitPlanMode, a Codex plan item).
  | { type: "plan"; text: string; path?: string }
  | { type: "request"; request: RequestPrompt }
  | { type: "native"; id: string }
  | {
      type: "usage";
      used: number;
      size?: number;
      parts?: ContextPart[];
      deferred?: number;
    }
  // An image the agent generated with its own tool (base64 PNG or a file).
  | { type: "image"; prompt: string; data?: string; path?: string }
  | { type: "quota"; windows: QuotaWindow[] }
  | { type: "commands"; commands: AgentCommand[] }
  // Commands and sub-agents still running in the background; they keep the
  // session open after the turn ends.
  | { type: "background"; count: number }
  // A turn started, including one the agent starts on its own when
  // background work finishes.
  | { type: "turn" }
  | { type: "done" }
  | { type: "error"; text: string; quotaExceeded?: boolean; resetsAt?: number };
export interface AgentSession {
  send(text: string, attachments: string[]): Promise<void>;
  // Adds a message to the response in progress, when the CLI supports it.
  steer?(text: string, attachments: string[]): Promise<void>;
  // Changes the permission mode of the running session (after a plan).
  setMode?(mode: Task["mode"]): Promise<void>;
  respond(id: string, value: any): void;
  interrupt(): Promise<void>;
  close(): void;
  models(): Promise<Model[]>;
}
export interface MarkdownDocument {
  path: string;
  name: string;
  text: string;
  relative?: string;
  mtimeMs: number;
}
export interface MarkdownAssociation {
  supported: boolean;
  associated: boolean;
  command?: string;
}
export interface ImageDocument {
  path: string;
  name: string;
  ext: string;
  relative?: string;
  size: number;
  mtimeMs: number;
  siblings: string[];
  index: number;
}
export interface ImageAssociation {
  supported: boolean;
  associated: boolean;
  command?: string;
}
export type MediaKind = "video" | "model3d";
export interface MediaDocument {
  path: string;
  name: string;
  ext: string;
  kind: MediaKind;
  relative?: string;
  size: number;
  mtimeMs: number;
  siblings: string[];
  index: number;
  objectUrl?: string;
}
export interface MediaDirEntry {
  name: string;
  path: string;
  kind: "dir" | MediaKind;
  size?: number;
  mtimeMs?: number;
}
export interface MediaDirListing {
  path: string;
  parent?: string;
  roots: { label: string; path: string }[];
  entries: MediaDirEntry[];
}
export type AppEvent =
  | { type: "voice"; state: import("./voice").VoiceState }
  | { type: "task-signal"; signal: import("./voice").TaskSignal }
  | { type: "refresh"; taskId?: string }
  | { type: "terminal"; taskId: string; data: string }
  | { type: "image-progress"; taskId: string; message: string }
  // A notification was clicked: show this task.
  | { type: "open-task"; taskId: string }
  // A .md file was opened from the OS, command line or context menu.
  | { type: "open-markdown"; path: string }
  // An image file was opened from the OS, command line or context menu.
  | { type: "open-image"; path: string }
  // A task got a new plan: show it in the side panel.
  | { type: "plan"; taskId: string }
  | { type: "quick"; run: QuickRun }
  | { type: "quick-removed"; id: string }
  | { type: "browser"; state: BrowserState }
  | { type: "browser-frame"; data: string; width: number; height: number; at: number }
  | { type: "studio-refresh" }
  | { type: "colab"; state: ColabState };
export type ColabGpuType = "G4" | "L4" | "A100" | "T4" | "H100" | "CPU";
export interface MachineGpuTelemetry {
  name: string;
  utilPct: number;
  memUsedMiB: number;
  memTotalMiB: number;
  tempC?: number;
  powerW?: number;
  powerLimitW?: number;
}
// Whether an ephemeral Colab VM is protected against Colab's idle reclaim:
// its keeper holds long executions started through the Colab tunnel. Without
// them Colab takes the VM back about 20 minutes after the last tunnel activity.
export interface VmProtection {
  state: "protegida" | "desprotegida" | "ausente";
  cells: number;
  cellsWanted: number;
  // The keeper still has a valid tunnel token to re-arm what it loses.
  canRearm: boolean;
}
export interface MachineTelemetry {
  host: string;
  platform: string;
  arch: string;
  ephemeralVm: boolean;
  uptimeSec: number;
  cpuCores: number;
  cpuModel?: string;
  loadAvg1m: number;
  memTotalBytes: number;
  memUsedBytes: number;
  memFreeBytes: number;
  diskPath: string;
  diskTotalBytes: number;
  diskUsedBytes: number;
  diskFreeBytes: number;
  scratchBytes?: number;
  deliverablesCount?: number;
  activeTasks: number;
  toolchainStatus: "ready" | "running" | "unknown";
  toolchainDetail?: string;
  // Lifecycle diary of an ephemeral VM, newest last: boot, heartbeats,
  // restarts and why it shut down.
  vmJournal?: string[];
  vmProtection?: VmProtection;
  gpu?: MachineGpuTelemetry;
  collectedAt: string;
}
export interface ColabUsageInfo {
  currentBalance: number;
  consumptionRateHourly: number;
  assignmentsCount: number;
  estimatedHoursLeft?: number;
  checkedAt: string;
}
export interface ColabSessionInfo {
  name: string;
  endpoint: string;
  hardware: string;
  shape: string;
  variant: string;
}
export interface ColabConfigPublic {
  gpu: ColabGpuType;
  highMem: boolean;
  fallbackGpu: boolean;
  repo: string;
  branch: string;
  tsHostname: string;
  idleMinutes: number;
  hasVaultPassphrase: boolean;
  hasTsAuthKey: boolean;
  hasGithubToken: boolean;
  hasRcloneConf: boolean;
  vaultPassphraseSource?: "colab" | "secrets";
  tsAuthKeySource?: "colab" | "secrets";
  githubTokenSource?: "colab" | "secrets";
  rcloneConfSource?: "colab" | "secrets";
}
export interface ColabAssetSyncState {
  running: boolean;
  direction?: "push" | "pull";
  phase?: string;
  progress?: string;
  log: string[];
  lastError?: string;
  lastCompletedAt?: string;
}
export interface ColabLocalAssetPaths {
  erGamePath: string;
  smithboxPath: string;
  videoWorksPath: string;
  bodyrefPath: string;
  docsPath: string;
  erpatchPath: string;
  generatedLocalPath: string;
}
export interface ColabState {
  cliInstalled: boolean;
  cliPath?: string;
  cliVersion?: string;
  authenticated: boolean;
  authPendingUrl?: string;
  booting: boolean;
  bootPhase?: string;
  bootLog: string[];
  lastError?: string;
  usage?: ColabUsageInfo;
  sessionStartBalance?: number;
  sessionStartedAt?: string;
  sessions: ColabSessionInfo[];
  config: ColabConfigPublic;
  assetSync?: ColabAssetSyncState;
}
export interface ColabBootResult {
  url: string;
  dnsUrl?: string;
  token: string;
  gpu: string;
  sessionName: string;
  // Set when attaching to a running VM: whether its keeper has the long
  // executions that stop Colab from reclaiming it as idle.
  vmProtected?: boolean;
}
export interface MobileBridgeInfo {
  enabled: boolean;
  running: boolean;
  port: number;
  token?: string;
  tailscaleIp?: string;
  lanIp?: string;
  urls: string[];
  error?: string;
}
export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
  loading: boolean;
}
export interface BrowserHumanPrompt {
  taskId: string;
  reason: string;
  url: string;
  requestedAt: string;
}
export interface BrowserState {
  running: boolean;
  mode: "local" | "remote";
  manualControl: boolean;
  activeTabId: string;
  tabs: BrowserTabInfo[];
  url: string;
  title: string;
  loading: boolean;
  viewport: { width: number; height: number };
  streaming: boolean;
  controlledByTaskId?: string;
  humanPrompt?: BrowserHumanPrompt;
  lastError?: string;
  lastAction?: string;
}
export interface RemoteServerInfo {
  mode: "desktop" | "headless";
  version: string;
  hostname: string;
  platform: string;
  arch: string;
  cwd: string;
  home: string;
  workspaceDir: string;
  // Where projects created by name live; absent when this machine has no such folder.
  projectsDir?: string;
  gpu?: string;
  uptimeSec: number;
  activeTasks: number;
  // Agents acting right now (turns, queue, background work, quick chats,
  // image jobs). The idle auto-stop of an ephemeral VM counts only these.
  workingTasks?: number;
  // Tasks parked on an approval or a question for the user.
  waitingTasks?: number;
  // Epoch ms of the last moment an agent was acting.
  lastWorkAt?: number;
  vmProtection?: VmProtection;
  canStopRemote: boolean;
}
export interface RemoteDirListing {
  path: string;
  parent?: string;
  entries: { name: string; path: string; isGit: boolean }[];
}
export interface DesktopAPI {
  call<T = any>(method: string, args?: any): Promise<T>;
  onEvent(handler: (event: AppEvent) => void): () => void;
  filePath?(file: File): string;
}
export const defaultImages: ImageOptions = {
  provider: "codex",
  model: "gpt-image",
  quality: "auto",
  size: "1024x1024",
  workflow: "sdxl-text",
  seed: 0,
};
