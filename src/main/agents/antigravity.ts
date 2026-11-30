import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  linkLegacyWorkspace,
  prepareAntigravityProfile,
} from "./antigravity-profile";
import { Channel } from "./protocol";
import { quotaFailure } from "./subscription-fallback";
import { codebitInstructions } from "../extensions";
import { killTree } from "../process";
import { antigravityVariant } from "../../shared/models";
import {
  appVersion,
  type AgentEvent,
  type AgentSession,
  type InspectCommand,
  type Installation,
  type Model,
  type RequestPrompt,
  type Task,
} from "../../shared/types";

// The helper that answers the hook, as the bridge describes it.
export interface HookServer {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}
export interface AntigravityHost {
  // Where the session's plugin goes; Codebit's, never the project's.
  dir: string;
  hook?: HookServer;
  // Called once the session is closed.
  release?: () => void;
}
export type HookDecision = { decision: "allow" | "deny"; reason?: string };

// Codebit's own servers; codebit_social and codebit_browser manage their own prompts.
const internalServers = [
  "codebit_images",
  "codebit_social",
  "codebit_skills",
  "codebit_orchestrator",
  "codebit_browser",
  "codebit_project",
];
// Tool steps the hook sees in each mode. Reads go ahead everywhere.
const gatedTools =
  "run_command|send_command_input|call_mcp_tool|write_file|edit_file|.*browser.*";
const matchers = {
  plan: gatedTools,
  execute: gatedTools,
  bypass: "run_command|write_file|edit_file",
};
const editTools = ["write_file", "edit_file"];
const imageMimeTypes: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function inside(parent: string, path: string) {
  const r = relative(resolve(parent), resolve(path));
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
}

// A plugin in the CLI's per-process profile carries Codebit's
// MCP servers (stdio and HTTP), standing rules and the PreToolUse hook that
// gates tools across all modes including Bypass. The plugin is named codebit,
// so its servers reach the agent as codebit_images and so on.
export function writePlugin(
  root: string,
  task: Task,
  mcp: Record<string, any>,
  guidelines: string,
  hook?: HookServer,
  platform: NodeJS.Platform = process.platform,
) {
  const plugin = join(root, "config", "plugins", "codebit");
  mkdirSync(join(plugin, "rules"), { recursive: true });
  writeFileSync(
    join(plugin, "plugin.json"),
    JSON.stringify({ name: "codebit" }),
  );
  const servers: Record<string, any> = {};
  for (const [name, s] of Object.entries(mcp))
    servers[name.replace(/^codebit_/, "")] = s.command
      ? { command: s.command, args: s.args || [], env: s.env || {} }
      : { url: s.url };
  writeFileSync(
    join(plugin, "mcp_config.json"),
    JSON.stringify({ mcpServers: servers }, null, 2),
  );
  writeFileSync(
    join(plugin, "rules", "AGENTS.md"),
    `${codebitInstructions(mcp, guidelines, task.nativeSubagents !== false)}\n\nA pasta de trabalho desta conversa é ${task.cwd}. A pasta ${root} só guarda a configuração do Codebit para o Antigravity: não crie, leia nem altere arquivos nela.\n`,
  );
  if (!hook?.command) {
    for (const name of ["hook.cmd", "hook.sh", "hooks.json"])
      rmSync(join(plugin, name), { force: true });
    return;
  }
  const isWin = platform === "win32";
  const hookCommand = isWin ? ".\\hook.cmd" : "./hook.sh";
  if (isWin) {
    // Hooks run through cmd /c in the plugin folder; quoted paths break there,
    // so the script is relative and the paths come from the environment.
    writeFileSync(
      join(plugin, "hook.cmd"),
      [
        "@echo off",
        "set ELECTRON_RUN_AS_NODE=1",
        '"%CODEBIT_HOOK_NODE%" "%CODEBIT_HOOK_SCRIPT%" hook',
        "",
      ].join("\r\n"),
    );
  } else {
    const hookFile = join(plugin, "hook.sh");
    writeFileSync(
      hookFile,
      [
        "#!/usr/bin/env sh",
        "export ELECTRON_RUN_AS_NODE=1",
        'exec "$CODEBIT_HOOK_NODE" "$CODEBIT_HOOK_SCRIPT" hook',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    try {
      chmodSync(hookFile, 0o755);
    } catch {
      /* Windows host running cross-platform unit tests. */
    }
  }
  const matcher =
    task.nativeSubagents === false
      ? `${matchers[task.mode]}|invoke_subagent|swarm`
      : matchers[task.mode];
  writeFileSync(
    join(plugin, "hooks.json"),
    JSON.stringify(
      {
        codebit: {
          PreToolUse: [
            {
              matcher,
              // The user can take a while to answer.
              hooks: [
                { type: "command", command: hookCommand, timeout: 86400 },
              ],
            },
          ],
          // Keeps the session parked while `fullyIdle` is false and settles
          // autonomous reactive-wakeup turns when background work completes.
          Stop: [{ type: "command", command: hookCommand, timeout: 30 }],
        },
      },
      null,
      2,
    ),
  );
}

// What a tool step shows in the chat.
function describeTool(u: any) {
  const p = u.rawInput || {};
  const name = String(u.name || u.title || "");
  if (name === "run_command" || typeof p.CommandLine === "string")
    return `Terminal · ${p.CommandLine ?? ""}`;
  if (typeof p.command === "string") return `Terminal · ${p.command}`;
  if (
    name === "call_mcp_tool" ||
    (typeof p.ServerName === "string" && typeof p.ToolName === "string")
  )
    return `${p.ServerName} · ${p.ToolName}`;
  if (name === "invoke_subagent" || typeof p.TypeName === "string")
    return `Sub-agente · ${p.Role || p.TypeName}`;
  if (name === "swarm" && typeof p.action === "string")
    return `Swarm · ${p.action}${p.name ? ` (${p.name})` : ""}`;
  const detail = [
    p.Path,
    p.Query,
    p.Url,
    p.SearchPath,
    p.Pattern,
    p.toolSummary,
    p.Description,
    p.ScriptPath,
  ].find((v) => typeof v === "string" && v);
  if (detail && name && !name.includes(detail)) return `${name} · ${detail}`;
  return u.title || name || "Ferramenta";
}

function toolFiles(u: any): string[] | undefined {
  const p = u.rawInput || {};
  const name = String(u.name || u.title || "");
  const isEdit =
    ["edit", "delete", "move"].includes(u.kind) || editTools.includes(name);
  if (!isEdit) return undefined;
  const locations = (u.locations || [])
    .map((l: any) => l?.path)
    .filter((v: any): v is string => typeof v === "string" && v.length > 0);
  if (locations.length) return locations;
  return typeof p.Path === "string" && p.Path ? [p.Path] : undefined;
}

function toolOutputText(u: any): string {
  const texts: string[] = [];
  if (typeof u.rawOutput === "string") texts.push(u.rawOutput);
  else if (u.rawOutput && typeof u.rawOutput === "object")
    texts.push(JSON.stringify(u.rawOutput));
  for (const item of u.content || []) {
    if (typeof item?.text === "string") texts.push(item.text);
    if (typeof item?.content?.text === "string") texts.push(item.content.text);
  }
  return texts.join("\n");
}

function normalizeTranscriptArgs(args: any): Record<string, any> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string") {
      try {
        out[k] = JSON.parse(v);
      } catch {
        out[k] = v;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

function extractImagePaths(u: any): string[] {
  const joined = toolOutputText(u);
  if (!joined) return [];
  const found = new Set<string>();
  const patterns = [
    /(?:[A-Za-z]:[\\/]|\/)[^"'`\r\n<>|?*]+?\.(?:png|jpe?g|webp|gif)/gi,
    /(?:[A-Za-z]:[\\/]|\/)[^\s"'`<>|?*]+\.(?:png|jpe?g|webp|gif)/gi,
  ];
  for (const pattern of patterns) {
    for (const m of joined.matchAll(pattern)) {
      const candidate = m[0].trim();
      if (existsSync(candidate)) found.add(resolve(candidate));
    }
  }
  return [...found];
}

function acpModeId(mode: Task["mode"], session?: any) {
  const wanted =
    mode === "plan" ? "plan" : mode === "bypass" ? "bypass" : "accept-edits";
  const available: any[] | undefined = session?.modes?.availableModes;
  return wanted === "bypass" &&
    available?.length &&
    !available.some((m) => m?.id === "bypass")
    ? "accept-edits"
    : wanted;
}

// Antigravity CLI (`agy acp`) over the Agent Client Protocol, combined with
// Codebit's ephemeral plugin for HTTP/stdio MCPs, rules and the
// PreToolUse hook (which keeps DeleteGuard active even in Bypass).
export class AntigravitySession implements AgentSession {
  private channel: Channel;
  private ready: Promise<void>;
  private sessionId = "";
  private sessionMeta: any;
  private legacyWorkspace?: ReturnType<typeof linkLegacyWorkspace>;
  private profileDir: string;
  private appDataDir: string;
  private currentMode: Task["mode"];
  private loading = false;
  private seen = new Set<string>();
  private tools = new Map<
    string,
    { name: string; rawInput: any; files?: string[]; completed?: boolean }
  >();
  private reply = "";
  private contextSize = 0;
  private planFile = "";
  private asks = new Map<string, (d: HookDecision) => void>();
  private acpRequests = new Map<string, any>();
  private sequence = 0;
  private failure = "";
  private answered = false;
  private gated: boolean;
  private closed = false;
  private interrupted = false;
  private activeTurn = false;
  private backgroundItems = new Set<string>();
  private standbyHold = false;
  private emittedBackground = 0;
  private wakeupTurn = false;
  private lastWakeupStepContent = "";
  private acpWakeupStreamed = false;
  private transcriptFile = "";
  private transcriptOffset = 0;
  private transcriptStep = -1;
  private transcriptBaselineReady = false;
  private pendingTranscriptTools: string[] = [];
  private standbyTimer?: ReturnType<typeof setInterval>;
  private hooklessWakeupTimer?: ReturnType<typeof setTimeout>;
  private transcriptChain: Promise<void> = Promise.resolve();
  constructor(
    i: Installation,
    private task: Task,
    private mcp: Record<string, any>,
    private emit: (event: AgentEvent) => void,
    private guidelines = "",
    private inspect: InspectCommand | undefined,
    private host: AntigravityHost,
  ) {
    const hook = host.hook;
    this.gated = !!hook?.command;
    this.currentMode = task.mode;
    const source = resolve(
      i.env?.ANTIGRAVITY_GEMINI_DIR ||
        process.env.ANTIGRAVITY_GEMINI_DIR ||
        join(homedir(), ".gemini"),
    );
    this.profileDir = host.dir;
    try {
      const { profile, appData } = prepareAntigravityProfile(source, host.dir);
      this.profileDir = profile;
      this.appDataDir = appData;
      writePlugin(host.dir, task, mcp, guidelines, hook);
    } catch {
      this.releaseProfile();
      throw new Error(
        "Não foi possível preparar o perfil do Antigravity para esta sessão.",
      );
    }
    const args = [
      "acp",
      "--gemini-dir",
      this.profileDir,
      "--app-data-dir",
      relative(this.profileDir, this.appDataDir),
    ];
    // With the hook active, the CLI's own prompts are disabled so Codebit's
    // PreToolUse hook is the single permission gate across Plan, Execute and
    // Bypass. Without the hook, ACP's own permissions stand outside Bypass.
    if (task.mode === "bypass" || this.gated)
      args.push("--dangerously-skip-permissions");
    this.channel = new Channel(
      {
        ...i,
        env: {
          ...i.env,
          ...(hook?.command
            ? {
                CODEBIT_HOOK_NODE: hook.command,
                CODEBIT_HOOK_SCRIPT: hook.args?.[0] ?? "",
                CODEBIT_HOOK_URL: hook.env?.CODEBIT_TOOL_URL ?? "",
                CODEBIT_HOOK_TOKEN: hook.env?.CODEBIT_TOOL_TOKEN ?? "",
              }
            : {
                CODEBIT_HOOK_NODE: "",
                CODEBIT_HOOK_SCRIPT: "",
                CODEBIT_HOOK_URL: "",
                CODEBIT_HOOK_TOKEN: "",
              }),
        },
      },
      args,
      task.cwd,
      "acp",
      (msg) => this.receive(msg),
      (e) => {
        this.stopStandbyWatch();
        if (!this.closed && !this.interrupted && !this.activeTurn) {
          const text = this.failure || e.message;
          const quotaExceeded = quotaFailure(text);
          emit({
            type: "error",
            text,
            ...(quotaExceeded ? { quotaExceeded: true } : {}),
          });
        }
      },
    );
    this.channel.child.stderr.on("data", (chunk) => {
      const m = /AGY_ERROR: (\{.*\})/.exec(String(chunk));
      try {
        if (m) this.failure = JSON.parse(m[1]).short_error || this.failure;
      } catch {}
    });
    this.ready = this.init();
    this.ready.catch(() => {});
  }

  private async init() {
    const init = await this.channel.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "codebit", title: "Codebit", version: appVersion },
    });
    // MCP servers (including HTTP ones) are already loaded from the plugin.
    const params = { cwd: this.task.cwd, mcpServers: [] };
    let session: any;
    if (this.task.nativeId) {
      const caps = init?.agentCapabilities;
      const sessionCaps = caps?.sessionCapabilities ?? caps?.session_capabilities;
      if (sessionCaps?.list)
        await this.restoreLegacyWorkspace(this.task.nativeId);
      // Codebit already has the chat history. In agy 1.5.12, session/load
      // also starts a second stream whose completion can end the next prompt.
      const method = sessionCaps?.resume ? "session/resume" : "session/load";
      this.loading = method === "session/load";
      try {
        session = await this.channel.request(method, {
          ...params,
          sessionId: this.task.nativeId,
        });
      } finally {
        this.loading = false;
      }
      this.sessionId = session?.sessionId || this.task.nativeId;
    } else {
      session = await this.channel.request("session/new", params);
      this.sessionId = session?.sessionId || "";
      if (this.sessionId) this.emit({ type: "native", id: this.sessionId });
    }
    this.sessionMeta = session;
    const modelOptions: any[] =
      session?.configOptions?.find((o: any) => o.id === "model")?.options || [];
    let effort = this.task.effort || "";
    if (this.task.model) {
      const exact = modelOptions.find((o) => o.value === this.task.model);
      const variant = !exact ? antigravityVariant(this.task.model) : undefined;
      const family =
        variant && modelOptions.find((o) => o.value === variant.family);
      if (modelOptions.length && !exact && !family)
        throw new Error(
          `O modelo "${this.task.model}" não está disponível no Antigravity ACP. Atualize a lista e selecione outro modelo.`,
        );
      const modelValue = exact?.value ?? family?.value ?? this.task.model;
      if (!effort && family && variant) effort = variant.effort;
      session = await this.channel.request("session/set_config_option", {
        sessionId: this.sessionId,
        configId: "model",
        value: modelValue,
      });
    }
    if (effort) {
      const thinking = session?.configOptions?.find(
        (o: any) => o.id === "thought_level",
      );
      if (
        !thinking?.options?.length ||
        thinking.options.some((o: any) => o.value === effort)
      ) {
        await this.channel.request("session/set_config_option", {
          sessionId: this.sessionId,
          configId: "thought_level",
          value: effort,
        });
      } else if (this.task.effort) {
        throw new Error(
          `O nível de raciocínio "${effort}" não está disponível para "${this.task.model || "o modelo padrão"}" no Antigravity.`,
        );
      }
    }
    await this.channel.request("session/set_mode", {
      sessionId: this.sessionId,
      modeId: acpModeId(this.currentMode, this.sessionMeta),
    });
  }

  private async restoreLegacyWorkspace(sessionId: string) {
    let cursor: string | undefined;
    do {
      // An unavailable session list should not stop ACP from loading history.
      const page = await this.channel
        .request("session/list", { cursor }, 5000)
        .catch(() => undefined);
      if (this.closed) return;
      const session = page?.sessions?.find(
        (item: any) => item.sessionId === sessionId,
      );
      if (session) {
        this.legacyWorkspace = linkLegacyWorkspace(
          session.cwd,
          this.host.dir,
          this.task.cwd,
        );
        return;
      }
      const next = page?.nextCursor ?? page?.next_cursor;
      if (next === cursor) return;
      cursor = next;
    } while (cursor);
  }

  private receive(msg: any) {
    if (this.closed || this.interrupted) return;
    const p = msg.params || {};
    if (msg.id != null && msg.method) {
      const id = String(msg.id);
      if (msg.method === "session/request_permission") {
        this.acpRequests.set(id, msg);
        const raw = p.toolCall?.rawInput || {};
        const command = raw.CommandLine ?? raw.command;
        const cwd = typeof raw.cwd === "string" && raw.cwd ? raw.cwd : undefined;
        void (
          typeof command === "string" && this.inspect
            ? this.inspect(command, true, ...(cwd ? [cwd] : [])).catch(
                () => undefined,
              )
            : Promise.resolve(undefined)
        ).then((blast) => {
          if (this.closed || this.interrupted) return;
          this.emit({
            type: "request",
            request: {
              id,
              kind: "approval",
              title: p.toolCall?.title
                ? `Permitir ${p.toolCall.title}?`
                : "Permitir ação?",
              detail: JSON.stringify(
                p.toolCall?.rawInput ?? p.toolCall,
                null,
                2,
              ),
              choices: ["decline", "accept"],
              ...(blast ? { blast } : {}),
            },
          });
        });
      } else {
        this.channel.send({
          id: msg.id,
          error: {
            code: -32601,
            message: "Solicitação ainda não suportada pelo Codebit.",
          },
        });
      }
      return;
    }
    if (msg.method !== "session/update" || this.loading) return;
    const u = p.update || {};
    if (
      !this.activeTurn &&
      (u.sessionUpdate === "agent_message_chunk" ||
        u.sessionUpdate === "agent_thought_chunk" ||
        u.sessionUpdate === "tool_call")
    ) {
      this.acpWakeupStreamed = true;
      this.beginWakeupTurn();
    }
    if (
      u.sessionUpdate === "agent_message_chunk" &&
      u.content?.type === "text" &&
      u.content.text
    ) {
      this.reply += u.content.text;
      this.answered = !!this.reply.trim();
      this.emit({ type: "text", text: u.content.text });
      return;
    }
    if (
      u.sessionUpdate === "agent_thought_chunk" &&
      u.content?.type === "text" &&
      u.content.text
    ) {
      this.emit({ type: "thought", text: u.content.text });
      return;
    }
    if (u.sessionUpdate === "tool_call") {
      this.answered = false;
      const id = String(u.toolCallId ?? ++this.sequence);
      const files = toolFiles(u);
      const rawInput = u.rawInput || {};
      const name = String(u.name || u.title || "");
      this.tools.set(id, { name, rawInput, files });
      if (!this.seen.has(id)) {
        this.seen.add(id);
        this.emit({
          type: "activity",
          id,
          text: describeTool(u),
          files,
          key: `${u.kind || name} ${JSON.stringify({
            ...rawInput,
            toolSummary: undefined,
            WaitMsBeforeAsync: undefined,
            description: undefined,
          })} ${(files || []).join(",")}`,
        });
      }
      if (u.status === "completed" || u.status === "failed")
        this.finishTool(id, u);
      return;
    }
    if (
      u.sessionUpdate === "tool_call_update" &&
      (u.status === "completed" || u.status === "failed")
    ) {
      const id = String(u.toolCallId ?? "");
      if (id) this.finishTool(id, u);
      return;
    }
    if (u.sessionUpdate === "usage_update" && typeof u.used === "number") {
      if (typeof u.size === "number" && u.size > 0) this.contextSize = u.size;
      if (u.used > 0)
        this.emit({
          type: "usage",
          used: u.used,
          size: u.size || this.contextSize || undefined,
        });
      return;
    }
    if (u.sessionUpdate === "available_commands_update") {
      this.emit({
        type: "commands",
        commands: (u.availableCommands || [])
          .filter((c: any) => typeof c?.name === "string")
          .map((c: any) => ({
            name: c.name,
            description: c.description || "",
            kind: "command",
            hint: c.input?.hint || undefined,
          })),
      });
    }
  }

  private finishTool(id: string, u: any) {
    const tracked = this.tools.get(id);
    if (tracked?.completed) return;
    const rawInput = { ...tracked?.rawInput, ...u.rawInput };
    const name = tracked?.name || String(u.name || u.title || "");
    const files = toolFiles({ ...u, name, rawInput }) ?? tracked?.files;
    this.tools.set(id, { name, rawInput, files, completed: true });
    const ok = u.status === "completed";
    this.emit({ type: "outcome", ok, id });
    this.updateBackgroundFromTool(id, name, rawInput, u, ok);
    if (!ok) return;
    // In plan mode the plan is a .md file in the conversation's brain folder.
    if (this.currentMode === "plan") {
      const candidate = files?.[0] ?? rawInput?.Path;
      if (
        typeof candidate === "string" &&
        /\.md$/i.test(candidate) &&
        inside(this.brain(), candidate)
      )
        this.planFile = resolve(candidate);
    }
    // Images saved by Antigravity's built-in image-generator subagent enter
    // the task's gallery automatically.
    if (
      (name === "invoke_subagent" || rawInput?.TypeName) &&
      rawInput?.TypeName === "image-generator"
    ) {
      for (const path of extractImagePaths(u))
        this.emit({
          type: "image",
          prompt:
            typeof rawInput.Prompt === "string" && rawInput.Prompt.trim()
              ? rawInput.Prompt.trim()
              : "Imagem gerada pelo Antigravity",
          path,
        });
    }
  }

  private backgroundCount() {
    return Math.max(this.backgroundItems.size, this.standbyHold ? 1 : 0);
  }

  private publishBackground() {
    const count = this.backgroundCount();
    if (count !== this.emittedBackground) {
      this.emittedBackground = count;
      this.emit({ type: "background", count });
    }
    if (!this.gated && this.wakeupTurn && count === 0) {
      if (this.hooklessWakeupTimer) clearTimeout(this.hooklessWakeupTimer);
      this.hooklessWakeupTimer = setTimeout(() => {
        this.hooklessWakeupTimer = undefined;
        if (this.closed || this.interrupted || this.activeTurn || !this.wakeupTurn)
          return;
        this.wakeupTurn = false;
        this.lastWakeupStepContent = "";
        this.acpWakeupStreamed = false;
        this.stopStandbyWatch();
        void this.emitPlanIfNeeded().then(() => {
          if (!this.closed && !this.interrupted) this.emit({ type: "done" });
        });
      }, 25);
      this.hooklessWakeupTimer.unref?.();
    }
  }

  private beginWakeupTurn() {
    if (this.wakeupTurn) return;
    this.wakeupTurn = true;
    this.lastWakeupStepContent = "";
    this.reply = "";
    this.planFile = "";
    this.emit({ type: "turn" });
  }

  private updateBackgroundFromTool(
    id: string,
    name: string,
    rawInput: any,
    u: any,
    ok: boolean,
  ) {
    const out = toolOutputText(u);
    const bgTask =
      /Tool is running as a background task with task id:\s*([^\s"'`]+)/i.exec(
        out,
      )?.[1];
    if (bgTask) this.backgroundItems.add(`task:${bgTask}`);
    else if (ok && name === "run_command" && rawInput?.IsDaemon === true)
      this.backgroundItems.add(`task:${id}`);
    if (ok && name === "manage_task") {
      const action = String(rawInput?.Action || "");
      const taskId =
        typeof rawInput?.TaskId === "string" ? rawInput.TaskId : "";
      if (action === "kill" && taskId)
        this.backgroundItems.delete(`task:${taskId}`);
      else if (
        action === "status" &&
        taskId &&
        /\bStatus:\s*(?!RUNNING\b)[A-Z_]+/i.test(out)
      )
        this.backgroundItems.delete(`task:${taskId}`);
      else if (action === "list" && /no (?:running )?background tasks/i.test(out))
        for (const item of [...this.backgroundItems])
          if (item.startsWith("task:")) this.backgroundItems.delete(item);
    }
    if (
      ok &&
      (name === "invoke_subagent" || typeof rawInput?.TypeName === "string") &&
      rawInput?.TypeName !== "image-generator"
    ) {
      const subId =
        /"conversationId"\s*:\s*"([^"]+)"/.exec(out)?.[1] ||
        /\bconversation[_\s]?id[:=\s]+"?([0-9a-f-]{8,}|[^\s"',}]+)/i.exec(
          out,
        )?.[1] ||
        id;
      this.backgroundItems.add(`subagent:${subId}`);
    }
    if (ok && name === "manage_subagents") {
      const action = String(rawInput?.Action || "");
      if (action === "kill_all") {
        for (const item of [...this.backgroundItems])
          if (item.startsWith("subagent:")) this.backgroundItems.delete(item);
      } else if (
        action === "kill" &&
        Array.isArray(rawInput?.ConversationIds)
      ) {
        for (const cid of rawInput.ConversationIds)
          if (typeof cid === "string")
            this.backgroundItems.delete(`subagent:${cid}`);
      }
    }
    if (ok && name === "schedule" && rawInput?.IsDaemon !== true && !bgTask)
      this.backgroundItems.add(`schedule:${id}`);
    if (ok && name === "swarm") {
      const action = String(rawInput?.action || "");
      const worker =
        typeof rawInput?.name === "string" && rawInput.name
          ? rawInput.name
          : "";
      if (action === "add") {
        if (worker && Array.isArray(rawInput?.tasks) && rawInput.tasks.length) {
          for (let i = 1; i <= rawInput.tasks.length; i++)
            this.backgroundItems.add(`swarm:${worker}-${i}`);
        } else if (
          worker &&
          typeof rawInput?.n === "number" &&
          rawInput.n > 1
        ) {
          for (let i = 1; i <= rawInput.n; i++)
            this.backgroundItems.add(`swarm:${worker}-${i}`);
        } else {
          this.backgroundItems.add(`swarm:${worker || id}`);
        }
      } else if (action === "kill" && worker) {
        this.backgroundItems.delete(`swarm:${worker}`);
      }
    }
    this.publishBackground();
  }

  private resolvedTranscriptPath(hint?: string) {
    if (typeof hint === "string" && hint) this.transcriptFile = hint;
    if (this.transcriptFile) return this.transcriptFile;
    const conv = this.sessionId || this.task.nativeId || "";
    return conv
      ? join(this.brain(conv), ".system_generated", "logs", "transcript_full.jsonl")
      : "";
  }

  private enqueueTranscript<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.transcriptChain.then(fn, fn);
    this.transcriptChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private captureTranscriptBaseline(hint?: string) {
    return this.enqueueTranscript(async () => {
      const file = this.resolvedTranscriptPath(hint);
      this.pendingTranscriptTools = [];
      if (!file) {
        this.transcriptOffset = 0;
        this.transcriptStep = -1;
        return;
      }
      const buf = await readFile(file).catch(() => null);
      if (!buf) {
        this.transcriptOffset = 0;
        this.transcriptStep = -1;
        return;
      }
      const lastNewline = buf.lastIndexOf(0x0a);
      const end = lastNewline >= 0 ? lastNewline + 1 : 0;
      const chunk = buf.subarray(0, end).toString("utf8");
      let maxStep = -1;
      for (const line of chunk.split("\n")) {
        if (!line.trim()) continue;
        try {
          const step = JSON.parse(line);
          if (typeof step?.step_index === "number" && step.step_index > maxStep)
            maxStep = step.step_index;
        } catch {}
      }
      this.transcriptOffset = end;
      this.transcriptStep = maxStep;
    });
  }

  private syncTranscript(hint?: string) {
    return this.enqueueTranscript(async () => {
      if (this.closed || this.interrupted || this.activeTurn) return;
      const file = this.resolvedTranscriptPath(hint);
      if (!file) return;
      const buf = await readFile(file).catch(() => null);
      if (!buf || buf.length <= this.transcriptOffset) return;
      const slice = buf.subarray(this.transcriptOffset);
      const lastNewline = slice.lastIndexOf(0x0a);
      if (lastNewline < 0) return;
      const consumed = lastNewline + 1;
      const text = slice.subarray(0, consumed).toString("utf8");
      this.transcriptOffset += consumed;
      for (const rawLine of text.split("\n")) {
        if (this.closed || this.interrupted || this.activeTurn) return;
        const line = rawLine.trim();
        if (!line) continue;
        let step: any;
        try {
          step = JSON.parse(line);
        } catch {
          continue;
        }
        const stepIndex =
          typeof step?.step_index === "number" ? step.step_index : undefined;
        if (stepIndex !== undefined) {
          if (stepIndex <= this.transcriptStep) continue;
          this.transcriptStep = stepIndex;
        }
        if (this.acpWakeupStreamed) continue;
        if (step?.type === "PLANNER_RESPONSE") {
          if (typeof step.thinking === "string" && step.thinking.trim()) {
            this.beginWakeupTurn();
            this.emit({ type: "thought", text: step.thinking });
          }
          if (typeof step.content === "string" && step.content) {
            this.beginWakeupTurn();
            this.lastWakeupStepContent = step.content;
            this.reply += step.content;
            this.answered = !!this.reply.trim();
            this.emit({ type: "text", text: step.content });
          }
          if (Array.isArray(step.tool_calls) && step.tool_calls.length) {
            if (!(typeof step.content === "string" && step.content))
              this.lastWakeupStepContent = "";
            for (const [idx, tc] of step.tool_calls.entries()) {
              this.beginWakeupTurn();
              this.answered = false;
              const id = String(
                tc?.id ?? `tx-${stepIndex ?? 0}-${idx}-${++this.sequence}`,
              );
              const name = String(tc?.name || "");
              const rawInput = normalizeTranscriptArgs(tc?.args);
              const u = { toolCallId: id, name, rawInput };
              const files = toolFiles(u);
              this.tools.set(id, { name, rawInput, files });
              if (!this.seen.has(id)) {
                this.seen.add(id);
                this.emit({
                  type: "activity",
                  id,
                  text: describeTool(u),
                  files,
                  key: `${name} ${JSON.stringify({
                    ...rawInput,
                    toolSummary: undefined,
                    WaitMsBeforeAsync: undefined,
                    description: undefined,
                  })} ${(files || []).join(",")}`,
                });
              }
              this.pendingTranscriptTools.push(id);
            }
          }
        } else if (
          step?.type === "GENERIC" &&
          this.pendingTranscriptTools.length
        ) {
          const id = this.pendingTranscriptTools.shift()!;
          const status =
            step.status === "ERROR" || step.status === "FAILED"
              ? "failed"
              : "completed";
          this.finishTool(id, {
            toolCallId: id,
            status,
            rawOutput: typeof step.content === "string" ? step.content : "",
          });
        }
      }
    });
  }

  private startStandbyWatch() {
    if (this.standbyTimer || this.closed || this.interrupted) return;
    this.standbyTimer = setInterval(() => {
      if (this.closed || this.interrupted || this.activeTurn) return;
      void this.syncTranscript();
    }, 200);
    this.standbyTimer.unref?.();
  }

  private stopStandbyWatch() {
    if (this.hooklessWakeupTimer) {
      clearTimeout(this.hooklessWakeupTimer);
      this.hooklessWakeupTimer = undefined;
    }
    if (!this.standbyTimer) return;
    clearInterval(this.standbyTimer);
    this.standbyTimer = undefined;
  }

  private async emitPlanIfNeeded() {
    if (this.currentMode !== "plan") return;
    const text = this.planFile
      ? await readFile(this.planFile, "utf8").catch(() => "")
      : "";
    if (text.trim()) this.emit({ type: "plan", text, path: this.planFile });
    else if (this.reply.trim()) this.emit({ type: "plan", text: this.reply });
  }

  private brain(conversation = this.sessionId || this.task.nativeId || "") {
    return join(this.appDataDir, "brain", conversation);
  }

  // Asked by the hook before a gated tool step runs or when a turn stops.
  async hook(input: any): Promise<HookDecision> {
    const allow: HookDecision = { decision: "allow" };
    const rootId = this.sessionId || this.task.nativeId || "";
    const isChildConversation = Boolean(
      rootId &&
        typeof input?.conversationId === "string" &&
        input.conversationId &&
        input.conversationId !== rootId,
    );
    if (input?.hookEventName === "Stop") {
      if (isChildConversation || this.closed || this.interrupted) return allow;
      const canceledOrErrored =
        input.terminationReason === "USER_CANCELED" ||
        input.terminationReason === "ERROR";
      const isFullyIdle = input.fullyIdle === true || canceledOrErrored;
      if (this.activeTurn) {
        await this.captureTranscriptBaseline(input.transcriptPath);
        this.transcriptBaselineReady = true;
        if (isFullyIdle) {
          this.standbyHold = false;
          this.backgroundItems.clear();
        } else {
          this.standbyHold = true;
        }
        this.publishBackground();
        return allow;
      }
      await this.syncTranscript(input.transcriptPath);
      if (this.closed || this.interrupted || this.activeTurn) return allow;
      const finalText =
        typeof input.finalModelOutput === "string" ? input.finalModelOutput : "";
      if (
        finalText.trim() &&
        !this.acpWakeupStreamed &&
        this.lastWakeupStepContent.trim() !== finalText.trim()
      ) {
        this.beginWakeupTurn();
        this.lastWakeupStepContent = finalText;
        this.reply += finalText;
        this.answered = true;
        this.emit({ type: "text", text: finalText });
      }
      if (isFullyIdle) {
        this.standbyHold = false;
        this.backgroundItems.clear();
        this.stopStandbyWatch();
        this.publishBackground();
      } else {
        this.standbyHold = true;
        this.startStandbyWatch();
        this.publishBackground();
      }
      const stopError =
        input.terminationReason === "ERROR" &&
        typeof input.error === "string" &&
        input.error.trim()
          ? input.error.trim()
          : "";
      if (stopError) {
        this.wakeupTurn = false;
        this.lastWakeupStepContent = "";
        this.acpWakeupStreamed = false;
        const quotaExceeded = quotaFailure(stopError);
        this.emit({
          type: "error",
          text: stopError,
          ...(quotaExceeded ? { quotaExceeded: true } : {}),
        });
      } else if (this.wakeupTurn) {
        this.wakeupTurn = false;
        this.lastWakeupStepContent = "";
        this.acpWakeupStreamed = false;
        await this.emitPlanIfNeeded();
        if (!this.closed && !this.interrupted) this.emit({ type: "done" });
      }
      return allow;
    }
    if (!this.activeTurn && !isChildConversation)
      await this.syncTranscript(input?.transcriptPath);
    const name = String(input?.toolCall?.name || "");
    const args = input?.toolCall?.args || {};
    const path =
      typeof args.Path === "string" && args.Path
        ? resolve(this.task.cwd, args.Path)
        : "";
    if (path && (inside(this.host.dir, path) || inside(this.profileDir, path)))
      return {
        decision: "deny",
        reason: `Essa pasta é do Codebit. Trabalhe em ${this.task.cwd}.`,
      };
    if (
      this.task.nativeSubagents === false &&
      (name === "invoke_subagent" || name === "swarm")
    )
      return {
        decision: "deny",
        reason:
          "Sub-agentes do CLI estão desativados nesta conversa no Codebit. Execute o trabalho nesta sessão.",
      };
    const command =
      typeof args.CommandLine === "string" ? args.CommandLine : "";
    const reportedCwd =
      typeof input?.cwd === "string" && input.cwd ? input.cwd : undefined;
    const commandCwd =
      this.legacyWorkspace &&
      reportedCwd &&
      relative(this.legacyWorkspace.path, reportedCwd) === ""
        ? this.task.cwd
        : reportedCwd;
    const inspectArgs = (asking: boolean): [string, boolean, ...string[]] =>
      commandCwd ? [command, asking, commandCwd] : [command, asking];
    // Planning writes only the plan, in the conversation's own folder.
    if (this.currentMode === "plan" && editTools.includes(name)) {
      const artifacts = input?.artifactDirectoryPath;
      const conversation =
        this.sessionId ||
        this.task.nativeId ||
        (typeof input?.conversationId === "string" ? input.conversationId : "");
      return !path ||
        (conversation && inside(this.brain(conversation), path)) ||
        (typeof artifacts === "string" && artifacts && inside(artifacts, path))
        ? allow
        : {
            decision: "deny",
            reason: this.task.orchestratorParentId
              ? "Sub-sessão somente leitura: não altere arquivos. Publique sua análise ou parecer diretamente em texto, sem pedir aprovação humana."
              : "Modo Planejar: não altere arquivos. Escreva o plano e espere a aprovação do usuário.",
          };
    }
    if (this.currentMode === "bypass") {
      // Only commands that delete files from before the conversation stop.
      const blast =
        name === "run_command" && command
          ? await this.inspect?.(...inspectArgs(false)).catch(() => undefined)
          : undefined;
      if (!blast) return allow;
      return this.ask(
        {
          kind: "approval",
          title: "Confirmar comando que apaga arquivos?",
          detail: command,
          choices: ["decline", "accept"],
          tool: name,
          blast,
        },
        `O usuário viu o alcance no Codebit (${blast.summary}) e cancelou. Não tente apagar isso por outro caminho: explique o que pretendia e pergunte como seguir.`,
      );
    }
    // Execute and Plan: edits in the task folder and Codebit's own tools go
    // ahead; commands and other tools ask.
    if (editTools.includes(name))
      return !path || inside(this.task.cwd, path)
        ? allow
        : this.ask({
            kind: "approval",
            title: "Permitir alterar arquivo fora da pasta da tarefa?",
            detail: path,
            choices: ["decline", "accept"],
            tool: name,
          });
    if (name === "call_mcp_tool" && internalServers.includes(args.ServerName))
      return allow;
    if (name === "run_command") {
      const blast = await this.inspect?.(...inspectArgs(true)).catch(
        () => undefined,
      );
      return this.ask({
        kind: "approval",
        title: "Permitir Terminal?",
        detail: command,
        choices: ["decline", "accept"],
        tool: name,
        ...(blast ? { blast } : {}),
      });
    }
    return this.ask({
      kind: "approval",
      title:
        name === "call_mcp_tool"
          ? `Permitir ${args.ServerName} · ${args.ToolName}?`
          : `Permitir ${name}?`,
      detail: JSON.stringify(
        name === "call_mcp_tool" ? (args.Arguments ?? {}) : args,
        null,
        2,
      ),
      choices: ["decline", "accept"],
      tool: name,
    });
  }

  private ask(
    request: Omit<RequestPrompt, "id">,
    declined = "Ação recusada pelo usuário no Codebit.",
  ) {
    const id = `agy-${++this.sequence}`;
    return new Promise<HookDecision>((done) => {
      this.asks.set(id, (d) =>
        done(
          d.decision === "deny" && !d.reason ? { ...d, reason: declined } : d,
        ),
      );
      this.emit({ type: "request", request: { id, ...request } });
    });
  }

  async setMode(mode: Task["mode"]) {
    this.currentMode = mode;
    writePlugin(
      this.host.dir,
      { ...this.task, mode },
      this.mcp,
      this.guidelines,
      this.host.hook,
    );
    await this.ready;
    await this.channel.request("session/set_mode", {
      sessionId: this.sessionId,
      modeId: acpModeId(mode, this.sessionMeta),
    });
  }

  async send(text: string, attachments: string[]) {
    this.stopStandbyWatch();
    this.wakeupTurn = false;
    this.lastWakeupStepContent = "";
    this.acpWakeupStreamed = false;
    this.transcriptBaselineReady = false;
    this.reply = "";
    this.planFile = "";
    this.failure = "";
    this.answered = false;
    this.activeTurn = true;
    try {
      await this.ready;
    } catch (e) {
      this.activeTurn = false;
      throw e;
    }
    await this.captureTranscriptBaseline();
    const notes = attachments.map((path) =>
      imageMimeTypes[extname(path).toLowerCase()]
        ? `Imagem anexada pelo usuário: ${path}. Abra o arquivo para vê-la; para editá-la com codebit_images, use esse caminho.`
        : `Arquivo anexado pelo usuário: ${path}`,
    );
    const prompt: any[] = [
      {
        type: "text",
        text: [text, ...notes].join("\n\n"),
      },
    ];
    for (const path of attachments) {
      const mimeType = imageMimeTypes[extname(path).toLowerCase()];
      if (!mimeType) continue;
      const bytes = await readFile(path).catch(() => null);
      if (bytes)
        prompt.push({
          type: "image",
          mimeType,
          data: bytes.toString("base64"),
        });
    }
    this.channel
      .request(
        "session/prompt",
        { sessionId: this.sessionId, prompt },
        24 * 3_600_000,
      )
      .then(
        (r) => void this.finishTurn(r),
        (e) => void this.failTurn(e),
      );
  }

  private async finishTurn(r: any) {
    this.activeTurn = false;
    if (this.closed || this.interrupted || r?.stopReason === "cancelled")
      return;
    if (r?.stopReason === "refusal") {
      this.emit({ type: "error", text: "O modelo recusou a solicitação." });
      return;
    }
    await this.emitPlanIfNeeded();
    if (this.closed || this.interrupted) return;
    if (this.backgroundCount() > 0) {
      if (!this.transcriptBaselineReady) await this.captureTranscriptBaseline();
      this.startStandbyWatch();
    } else {
      this.stopStandbyWatch();
    }
    this.emit({ type: "done" });
  }

  private async failTurn(e: Error & { quotaExceeded?: boolean }) {
    this.activeTurn = false;
    if (this.closed || this.interrupted) return;
    // If the CLI answered the turn and only repeated a retried error at exit,
    // keep the completed answer instead of failing the turn.
    if (this.answered && /UNAVAILABLE \(code 503\)/i.test(e.message)) {
      await this.finishTurn({ stopReason: "end_turn" });
      return;
    }
    if (!this.failure) await new Promise((ok) => setTimeout(ok, 120));
    if (this.closed || this.interrupted) return;
    const text = this.failure || e.message;
    const quotaExceeded = e.quotaExceeded || quotaFailure(text);
    this.emit({
      type: "error",
      text,
      ...(quotaExceeded ? { quotaExceeded: true } : {}),
    });
  }

  respond(id: string, value: any) {
    const answer = this.asks.get(id);
    if (answer) {
      this.asks.delete(id);
      answer(
        value?.decision === "accept"
          ? { decision: "allow" }
          : { decision: "deny", reason: value?.message || undefined },
      );
      return;
    }
    const acp = this.acpRequests.get(id);
    if (!acp) throw new Error("Esta solicitação não está mais ativa.");
    const allow = value?.decision === "accept";
    const options: any[] = acp.params?.options || [];
    const option =
      options.find((o) => o.kind === (allow ? "allow_once" : "reject_once")) ||
      options.find((o) =>
        String(o.kind).startsWith(allow ? "allow" : "reject"),
      );
    this.channel.send({
      id: acp.id,
      result: {
        outcome: option
          ? { outcome: "selected", optionId: option.optionId }
          : { outcome: "cancelled" },
      },
    });
    this.acpRequests.delete(id);
  }

  async models(): Promise<Model[]> {
    return [];
  }

  async interrupt() {
    this.interrupted = true;
    if (this.sessionId && !this.closed) {
      try {
        this.channel.send({
          method: "session/cancel",
          params: { sessionId: this.sessionId },
        });
        await new Promise((ok) => setTimeout(ok, 60));
      } catch {}
    }
    this.close();
    killTree(this.channel.child);
  }

  close() {
    this.stopStandbyWatch();
    for (const answer of this.asks.values())
      answer({
        decision: "deny",
        reason: "A sessão foi encerrada no Codebit.",
      });
    this.asks.clear();
    this.acpRequests.clear();
    if (this.closed) return;
    this.closed = true;
    this.channel.close();
    // The plugin goes once the CLI is gone; leftovers go when Codebit starts.
    const cleanup = () => this.releaseProfile();
    const child = this.channel.child;
    if (child.exitCode !== null || child.signalCode) cleanup();
    else child.once("close", cleanup);
  }

  private releaseProfile() {
    this.legacyWorkspace?.release();
    for (const dir of new Set([this.profileDir, this.host.dir])) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
    this.host.release?.();
  }
}
