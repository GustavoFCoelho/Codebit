import {
  agentIds,
  agentNames,
  type AgentId,
  type AgentInfo,
  type Entry,
  type Task,
  type TaskMode,
} from "../shared/types";

export const MAX_ORCHESTRATOR_CONCURRENT = 4;
export const DEFAULT_WAIT_SEC = 90;
export const MAX_WAIT_SEC = 120;
export const DEFAULT_READ_MAX_CHARS = 12_000;
export const MAX_READ_MAX_CHARS = 40_000;

export const orchestratorToolNames = [
  "session_spawn",
  "session_send",
  "session_status",
  "session_read",
  "session_wait",
  "session_stop",
] as const;

export type OrchestratorToolName = (typeof orchestratorToolNames)[number];

export const orchestratorTools = [
  {
    name: "session_spawn",
    description:
      "Cria uma sub-sessão real na barra lateral do Codebit vinculada a esta conversa orquestradora, usando qualquer agente instalado (ex.: codex, claude, antigravity, devin, deepseek, venice, local), dispara o prompt inicial em paralelo e devolve o taskId imediatamente. Use em vez de abrir CLIs via terminal.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Título curto e claro exibido na barra lateral (até 120 caracteres).",
        },
        role: {
          type: "string",
          description:
            "Papel curto opcional desta sub-sessão (ex.: Construtor Blender, Revisor, Testes).",
        },
        agent: {
          type: "string",
          enum: [...agentIds],
          description:
            "Agente/CLI da sub-sessão. Se omitido, usa o mesmo agente da sessão orquestradora.",
        },
        model: {
          type: "string",
          description:
            "ID de modelo opcional. Se omitido, usa o modelo padrão configurado para o agente.",
        },
        effort: {
          type: "string",
          description: "Nível de esforço opcional compatível com o modelo escolhido.",
        },
        mode: {
          type: "string",
          enum: ["plan", "execute", "bypass"],
          description:
            "Modo de permissão da sub-sessão. Se omitido, herda o modo da conversa orquestradora. Use 'plan' apenas para revisão estritamente somente leitura (sem edição e sem comandos de escrita); se o subagente precisar rodar comandos sem interromper o usuário, herde o modo do orquestrador.",
        },
        prompt: {
          type: "string",
          description:
            "Instrução completa e autossuficiente para o primeiro turno da sub-sessão.",
        },
        skillIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 50,
          description:
            "Opcional: lista exata de IDs de skills do Codebit para esta sub-sessão (use [] para rodar sem skills; omita para herdar as do projeto).",
        },
        worktree: {
          type: "boolean",
          description:
            "Em projetos Git, cria um worktree isolado para esta sub-sessão evitar conflito de arquivos em paralelo.",
        },
      },
      required: ["title", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "session_send",
    description:
      "Envia uma nova mensagem, correção ou pedido de continuação para uma sub-sessão já criada por este orquestrador (retomando a sessão nativa dela).",
    inputSchema: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "ID da sub-sessão retornado por session_spawn.",
        },
        message: {
          type: "string",
          description: "Mensagem a enviar no próximo turno da sub-sessão.",
        },
      },
      required: ["taskId", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "session_status",
    description:
      "Mostra o estado atual de todas as sub-sessões desta conversa orquestradora (ou de uma específica): status, agente, modelo, última atividade, arquivos tocados e se aguarda aprovação do usuário.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "Opcional: filtra para uma única sub-sessão.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_read",
    description:
      "Lê a resposta mais recente (ou os últimos turnos) de uma sub-sessão junto com os arquivos alterados, erro e eventuais pedidos de aprovação pendentes, com limite de tamanho para preservar o contexto do orquestrador.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "ID da sub-sessão.",
        },
        turns: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Quantas respostas recentes do assistente incluir (padrão 1).",
        },
        maxChars: {
          type: "integer",
          minimum: 500,
          maximum: MAX_READ_MAX_CHARS,
          description: `Limite máximo de caracteres do texto retornado (padrão ${DEFAULT_READ_MAX_CHARS}).`,
        },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "session_wait",
    description:
      "Aguarda até que uma ('any', padrão) ou todas ('all') as sub-sessões concluam o turno ou peçam aprovação humana, sem polling manual. Retorna mais cedo em caso de aprovação pendente ou quando atingir timeoutSec (máx. 120 s).",
    inputSchema: {
      type: "object",
      properties: {
        taskIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description:
            "IDs das sub-sessões a observar. Se omitido, observa todas as sub-sessões ativas desta orquestração.",
        },
        mode: {
          type: "string",
          enum: ["any", "all"],
          description:
            "'any' (padrão) retorna assim que qualquer sub-sessão terminar ou precisar de aprovação; 'all' espera todas terminarem.",
        },
        timeoutSec: {
          type: "integer",
          minimum: 1,
          maximum: MAX_WAIT_SEC,
          description: `Tempo máximo de espera nesta chamada em segundos (padrão ${DEFAULT_WAIT_SEC}, máximo ${MAX_WAIT_SEC}).`,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "session_stop",
    description:
      "Interrompe graciosamente uma sub-sessão que está rodando ou aguardando.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "ID da sub-sessão a interromper.",
        },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
];

export function validateOrchestratorCall(payload: any) {
  const tool = payload?.tool;
  const a = payload?.args ?? {};
  if (
    !orchestratorToolNames.includes(tool) ||
    typeof a !== "object" ||
    Array.isArray(a)
  )
    throw new Error("Chamada do orquestrador inválida.");

  const str = (v: unknown, max: number) =>
    v === undefined || (typeof v === "string" && v.length <= max);

  if (tool === "session_spawn") {
    if (
      typeof a.title !== "string" ||
      !a.title.trim() ||
      a.title.length > 150 ||
      typeof a.prompt !== "string" ||
      !a.prompt.trim() ||
      a.prompt.length > 100_000 ||
      !str(a.role, 60) ||
      (a.agent !== undefined && !agentIds.includes(a.agent)) ||
      !str(a.model, 200) ||
      !str(a.effort, 50) ||
      (a.mode !== undefined && !["plan", "execute", "bypass"].includes(a.mode)) ||
      (a.worktree !== undefined && typeof a.worktree !== "boolean") ||
      (a.skillIds !== undefined &&
        (!Array.isArray(a.skillIds) ||
          a.skillIds.length > 50 ||
          a.skillIds.some(
            (s: unknown) => typeof s !== "string" || s.length > 120,
          )))
    )
      throw new Error("Parâmetros de session_spawn inválidos.");
    return;
  }
  if (tool === "session_send") {
    if (
      typeof a.taskId !== "string" ||
      !a.taskId.trim() ||
      a.taskId.length > 200 ||
      typeof a.message !== "string" ||
      !a.message.trim() ||
      a.message.length > 100_000
    )
      throw new Error("Parâmetros de session_send inválidos.");
    return;
  }
  if (tool === "session_status") {
    if (!str(a.taskId, 200))
      throw new Error("Parâmetros de session_status inválidos.");
    return;
  }
  if (tool === "session_read") {
    if (
      typeof a.taskId !== "string" ||
      !a.taskId.trim() ||
      a.taskId.length > 200 ||
      (a.turns !== undefined &&
        (!Number.isInteger(a.turns) || a.turns < 1 || a.turns > 10)) ||
      (a.maxChars !== undefined &&
        (!Number.isInteger(a.maxChars) ||
          a.maxChars < 500 ||
          a.maxChars > MAX_READ_MAX_CHARS))
    )
      throw new Error("Parâmetros de session_read inválidos.");
    return;
  }
  if (tool === "session_wait") {
    if (
      (a.taskIds !== undefined &&
        (!Array.isArray(a.taskIds) ||
          a.taskIds.length > 20 ||
          a.taskIds.some(
            (x: unknown) => typeof x !== "string" || !x.trim() || x.length > 200,
          ))) ||
      (a.mode !== undefined && !["any", "all"].includes(a.mode)) ||
      (a.timeoutSec !== undefined &&
        (!Number.isInteger(a.timeoutSec) ||
          a.timeoutSec < 1 ||
          a.timeoutSec > MAX_WAIT_SEC))
    )
      throw new Error("Parâmetros de session_wait inválidos.");
    return;
  }
  if (tool === "session_stop") {
    if (
      typeof a.taskId !== "string" ||
      !a.taskId.trim() ||
      a.taskId.length > 200
    )
      throw new Error("Parâmetros de session_stop inválidos.");
  }
}

export function orchestratorPromptNotes(agents: AgentInfo[]) {
  const ready = agents
    .filter((a) => a.selected)
    .map((a) => `${a.id} (${agentNames[a.id]})`);
  const list = ready.length ? ready.join(", ") : "nenhum CLI detectado ainda";
  return [
    "Modo Orquestrador ativo nesta conversa (MCP codebit_orchestrator):",
    `- Agentes instalados disponíveis para sub-sessões: ${list}.`,
    "- Use session_spawn / session_send / session_wait / session_read / session_status / session_stop para delegar trabalho a sub-sessões reais na barra lateral do Codebit em vez de executar CLIs de agentes via terminal.",
    "- Sub-sessões devem rodar de forma autônoma, sem intervenção humana: nunca instrua subagentes (inclusive críticos/revisores) a entrarem em modo de planejamento ou pedirem aprovação de plano — oriente-os a devolver a análise/parecer diretamente em texto. Prefira omitir 'mode' para herdar o modo desta conversa, usando mode: 'plan' apenas quando precisar garantir estritamente somente leitura.",
    "- Evite editar os mesmos arquivos em paralelo (use worktree: true em projetos Git ou separe por pasta/arquivo). Limite de até " +
      MAX_ORCHESTRATOR_CONCURRENT +
      " sub-sessões ativas simultâneas.",
  ].join("\n");
}

export interface OrchestratorHost {
  task(id: string): Task;
  childrenOf(parentId: string): Task[];
  entries(taskId: string): Entry[];
  openRequests(taskId: string): Entry[];
  agents(): AgentInfo[];
  spawnChild(
    parent: Task,
    opts: {
      title: string;
      role?: string;
      agent: AgentId;
      model?: string;
      effort?: string;
      mode?: TaskMode;
      skillIds?: string[];
      worktree?: boolean;
    },
  ): Promise<Task>;
  send(taskId: string, text: string): Promise<void>;
  interrupt(taskId: string): Promise<void>;
  isParentBusy(parentId: string): boolean;
  pollMs?: number;
}

const isBusyStatus = (t: Task) =>
  ["running", "waiting", "queued"].includes(t.status) || !!t.background;

function touchedFiles(entries: Entry[]): string[] {
  const set = new Set<string>();
  for (const e of entries) {
    if (e.kind !== "activity") continue;
    const m =
      /^(?:Edit|Write|MultiEdit|NotebookEdit|edit_file|write_file|create_file|Alterou|Criou|Editou|Apagou)\s*·\s*(.+)$/i.exec(
        e.text.trim(),
      );
    if (m?.[1]) set.add(m[1].trim());
  }
  return [...set].slice(-40);
}

export function summarizeChildSession(
  task: Task,
  entries: Entry[],
  openRequests: Entry[],
) {
  const lastActivity = entries
    .filter((e) => e.kind === "activity")
    .at(-1)?.text;
  const lastError = entries.filter((e) => e.kind === "error").at(-1)?.text;
  const assistantTurns = entries.filter((e) => e.kind === "assistant").length;
  const pending = openRequests.at(-1)?.request;
  return {
    taskId: task.id,
    title: task.title,
    ...(task.orchestratorRole ? { role: task.orchestratorRole } : {}),
    agent: task.agent,
    model: task.model || undefined,
    effort: task.effort || undefined,
    mode: task.mode,
    status: task.status,
    busy: isBusyStatus(task),
    worktree: task.worktree,
    cwd: task.cwd,
    turns: assistantTurns,
    updatedAt: task.updatedAt,
    ...(lastActivity ? { lastActivity: lastActivity.slice(0, 240) } : {}),
    ...(pending
      ? {
          waitingApproval: {
            kind: pending.kind,
            title: pending.title,
            tool: pending.tool,
          },
        }
      : {}),
    ...(lastError && task.status === "failed"
      ? { error: lastError.slice(0, 500) }
      : {}),
    filesTouched: touchedFiles(entries),
  };
}

export function readChildSession(
  task: Task,
  entries: Entry[],
  openRequests: Entry[],
  opts: { turns?: number; maxChars?: number } = {},
) {
  const turnCount = opts.turns ?? 1;
  const maxChars = Math.min(
    MAX_READ_MAX_CHARS,
    Math.max(500, opts.maxChars ?? DEFAULT_READ_MAX_CHARS),
  );
  const replies = entries
    .filter((e) => e.kind === "assistant" && e.text.trim())
    .slice(-turnCount)
    .map((e) => e.text.trim());
  const joined = replies.join("\n\n---\n\n");
  const truncated = joined.length > maxChars;
  const text = truncated
    ? `${joined.slice(0, maxChars)}\n\n[… truncado em ${maxChars} caracteres de ${joined.length}]`
    : joined;
  return {
    ...summarizeChildSession(task, entries, openRequests),
    reply: text,
    truncated,
  };
}

function ownedChild(host: OrchestratorHost, parentId: string, taskId: string): Task {
  let child: Task;
  try {
    child = host.task(taskId);
  } catch {
    throw new Error(`Sub-sessão não encontrada: ${taskId}`);
  }
  if (child.orchestratorParentId !== parentId) {
    throw new Error(
      `A tarefa ${taskId} não pertence a esta conversa orquestradora.`,
    );
  }
  return child;
}

export async function executeOrchestratorTool(
  host: OrchestratorHost,
  parentTaskId: string,
  call: { tool: OrchestratorToolName; args: any },
) {
  const parent = host.task(parentTaskId);
  if (!parent.orchestrator || parent.orchestratorParentId) {
    throw new Error(
      "O modo Orquestrador não está habilitado nesta conversa (sub-sessões não podem abrir outras sub-sessões).",
    );
  }

  const reply = (value: unknown) => ({
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  });

  const args = call.args ?? {};

  if (call.tool === "session_spawn") {
    const children = host.childrenOf(parentTaskId);
    const active = children.filter(isBusyStatus);
    if (active.length >= MAX_ORCHESTRATOR_CONCURRENT) {
      throw new Error(
        `Limite de ${MAX_ORCHESTRATOR_CONCURRENT} sub-sessões ativas simultâneas atingido (${active.map((c) => c.title).join(", ")}). Use session_wait ou session_stop antes de abrir outra.`,
      );
    }
    const chosenAgent: AgentId = args.agent ?? parent.agent;
    const child = await host.spawnChild(parent, {
      title: String(args.title).trim(),
      role: typeof args.role === "string" ? args.role.trim() || undefined : undefined,
      agent: chosenAgent,
      model: typeof args.model === "string" ? args.model.trim() || undefined : undefined,
      effort: typeof args.effort === "string" ? args.effort.trim() || undefined : undefined,
      mode: args.mode ?? parent.mode,
      skillIds: args.skillIds,
      worktree: !!args.worktree,
    });
    await host.send(child.id, String(args.prompt));
    const fresh = host.task(child.id);
    return reply({
      spawned: true,
      ...summarizeChildSession(
        fresh,
        host.entries(fresh.id),
        host.openRequests(fresh.id),
      ),
    });
  }

  if (call.tool === "session_send") {
    const child = ownedChild(host, parentTaskId, String(args.taskId).trim());
    if (isBusyStatus(child)) {
      throw new Error(
        `A sub-sessão "${child.title}" ainda está em andamento (${child.status}). Use session_wait ou session_stop antes de enviar uma nova mensagem.`,
      );
    }
    await host.send(child.id, String(args.message));
    const fresh = host.task(child.id);
    return reply({
      sent: true,
      ...summarizeChildSession(
        fresh,
        host.entries(fresh.id),
        host.openRequests(fresh.id),
      ),
    });
  }

  if (call.tool === "session_status") {
    const filterId =
      typeof args.taskId === "string" ? args.taskId.trim() : "";
    const list = filterId
      ? [ownedChild(host, parentTaskId, filterId)]
      : host.childrenOf(parentTaskId);
    const sessions = list.map((c) =>
      summarizeChildSession(c, host.entries(c.id), host.openRequests(c.id)),
    );
    const counts = {
      total: sessions.length,
      running: sessions.filter((s) => s.status === "running" || s.status === "queued").length,
      waiting: sessions.filter((s) => s.status === "waiting").length,
      idle: sessions.filter((s) => s.status === "idle").length,
      failed: sessions.filter((s) => s.status === "failed").length,
      interrupted: sessions.filter((s) => s.status === "interrupted").length,
    };
    return reply({
      counts,
      availableAgents: host
        .agents()
        .filter((a) => a.selected)
        .map((a) => ({ id: a.id, name: agentNames[a.id] })),
      sessions,
    });
  }

  if (call.tool === "session_read") {
    const child = ownedChild(host, parentTaskId, String(args.taskId).trim());
    return reply(
      readChildSession(
        child,
        host.entries(child.id),
        host.openRequests(child.id),
        { turns: args.turns, maxChars: args.maxChars },
      ),
    );
  }

  if (call.tool === "session_stop") {
    const child = ownedChild(host, parentTaskId, String(args.taskId).trim());
    await host.interrupt(child.id);
    const fresh = host.task(child.id);
    return reply({
      stopped: true,
      ...summarizeChildSession(
        fresh,
        host.entries(fresh.id),
        host.openRequests(fresh.id),
      ),
    });
  }

  if (call.tool === "session_wait") {
    const mode: "any" | "all" = args.mode === "all" ? "all" : "any";
    const timeoutMs =
      Math.min(MAX_WAIT_SEC, Math.max(1, args.timeoutSec ?? DEFAULT_WAIT_SEC)) *
      1000;
    const requestedIds: string[] = Array.isArray(args.taskIds) && args.taskIds.length
      ? args.taskIds.map((x: string) => x.trim())
      : host.childrenOf(parentTaskId).filter(isBusyStatus).map((c) => c.id);

    if (!requestedIds.length) {
      return reply({
        done: true,
        timedOut: false,
        reason: "no-active-sessions",
        sessions: host
          .childrenOf(parentTaskId)
          .map((c) =>
            summarizeChildSession(c, host.entries(c.id), host.openRequests(c.id)),
          ),
      });
    }

    // Validate ownership up front.
    for (const cid of requestedIds) ownedChild(host, parentTaskId, cid);

    const evaluate = () => {
      const current = requestedIds.map((cid) => host.task(cid));
      const waitingApproval = current.some(
        (c) => c.status === "waiting" || host.openRequests(c.id).length > 0,
      );
      if (waitingApproval) return { ready: true, reason: "waiting-approval", current };
      const finished = current.filter((c) => !isBusyStatus(c));
      if (mode === "any" && finished.length > 0)
        return { ready: true, reason: "session-finished", current };
      if (mode === "all" && finished.length === current.length)
        return { ready: true, reason: "all-finished", current };
      return { ready: false, reason: "still-running", current };
    };

    const started = Date.now();
    const poll = host.pollMs ?? 250;
    let check = evaluate();
    while (!check.ready && Date.now() - started < timeoutMs) {
      const curParent = host.task(parentTaskId);
      if (
        curParent.status === "interrupted" ||
        curParent.status === "failed"
      ) {
        return reply({
          done: false,
          timedOut: false,
          reason: "orchestrator-interrupted",
          sessions: check.current.map((c) =>
            summarizeChildSession(c, host.entries(c.id), host.openRequests(c.id)),
          ),
        });
      }
      await new Promise((r) => setTimeout(r, poll));
      check = evaluate();
    }

    return reply({
      done: check.ready,
      timedOut: !check.ready,
      reason: check.ready ? check.reason : "timeout",
      sessions: check.current.map((c) =>
        summarizeChildSession(c, host.entries(c.id), host.openRequests(c.id)),
      ),
    });
  }

  throw new Error("Ferramenta de orquestração desconhecida.");
}
