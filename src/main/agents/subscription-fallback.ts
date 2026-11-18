import { randomUUID } from "node:crypto";
import {
  agentNames,
  type AgentEvent,
  type AgentSession,
  type Task,
} from "../../shared/types";

export type AccessMode = "subscription" | "api";
type Failure = Extract<AgentEvent, { type: "error" }>;

// A plain HTTP 429 can be a transient rate limit. Only explicit usage/quota
// exhaustion messages (or the provider's structured signal) switch billing.
export function quotaFailure(text: string, detail?: unknown): boolean {
  if (detail === "usageLimitExceeded") return true;
  return /usage[_ ]limit[_ ](?:exceeded|reached)|you(?:'ve| have) (?:hit|reached) your (?:usage )?limit|quota[_ ](?:exceeded|exhausted)|terminalquotaerror|exhausted your (?:capacity|quota)|(?:weekly|session|subscription) (?:usage )?limit (?:reached|exceeded)|(?:cota|limite de uso).{0,30}(?:esgotad|atingid|excedid)/i.test(
    text,
  );
}

// One subscription-to-API transition per session. Keep the native conversation
// and ignore late events from the process that was replaced.
export class SubscriptionFallback implements AgentSession {
  private session?: AgentSession;
  private generation = 0;
  private closed = false;
  private switched = false;
  private switching?: Promise<void>;
  private job?: { text: string; attachments: string[] };
  private progressed = false;
  private background = 0;
  private nativeId?: string;
  private mode: AccessMode;
  private permissionMode: Task["mode"];
  // The question on screen about continuing with the API, and the failure
  // that raised it.
  private asking?: { id: string; error: Failure };
  constructor(
    private options: {
      task: Task;
      mode: AccessMode;
      hasKey: () => boolean;
      create: (
        mode: AccessMode,
        task: Task,
        emit: (event: AgentEvent) => void,
      ) => AgentSession;
      emit: (event: AgentEvent) => void;
      exhausted: (resetsAt?: number) => void;
      changed: () => void;
    },
  ) {
    this.mode = options.mode;
    this.nativeId = options.task.nativeId;
    this.permissionMode = options.task.mode;
  }
  private open() {
    const token = ++this.generation;
    this.session = this.options.create(
      this.mode,
      {
        ...this.options.task,
        nativeId: this.nativeId,
        mode: this.permissionMode,
      },
      (event) => {
        if (this.closed || token !== this.generation) return;
        if (event.type === "native") this.nativeId = event.id;
        if (event.type === "background") this.background = event.count;
        if (
          event.type === "text" ||
          event.type === "activity" ||
          event.type === "outcome"
        )
          this.progressed = true;
        if (event.type === "error" && this.fallback(event)) return;
        // API rate limits must not overwrite the subscription's quota display.
        if (event.type === "quota" && this.mode === "api") return;
        if (
          (event.type === "done" && !this.background) ||
          event.type === "error"
        )
          this.job = undefined;
        this.options.emit(event);
      },
    );
  }
  private fallback(error: Failure): boolean {
    if (
      this.closed ||
      this.mode !== "subscription" ||
      this.switched ||
      !(error.quotaExceeded || quotaFailure(error.text))
    )
      return false;
    if (!this.options.hasKey()) {
      this.options.exhausted(error.resetsAt);
      this.options.emit({
        ...error,
        text: `${error.text}\nCadastre a chave de API deste agente em Configurações → Agentes para continuar quando a cota da assinatura acabar.`,
      });
      this.job = undefined;
      return true;
    }
    if (!this.job) return false;
    // The process that hit the limit has nothing more to say. Invalidate
    // before close(): close can reject pending requests immediately.
    ++this.generation;
    this.session?.close();
    this.session = undefined;
    this.options.emit({ type: "background", count: 0 });
    // Paid use starts only when the user says so: a long conversation
    // rereads its whole context on every action.
    this.asking = { id: `api-fallback-${randomUUID()}`, error };
    this.options.emit({
      type: "request",
      request: {
        id: this.asking.id,
        kind: "approval",
        title: "Continuar pela API?",
        detail: `A cota da assinatura do ${agentNames[this.options.task.agent]} acabou.\n\nAceitar continua esta resposta pela API, com cobrança por consumo: cada ação relê o contexto inteiro da conversa. As próximas mensagens deste agente também vão pela API até a cota voltar.\n\nRecusar encerra esta resposta.`,
        choices: ["decline", "accept"],
      },
    });
    return true;
  }
  private continueWithApi(error: Failure) {
    const job = this.job;
    if (this.closed || !job) return;
    this.options.exhausted(error.resetsAt);
    this.switched = true;
    this.mode = "api";
    const text = this.progressed
      ? `[Codebit] A cota da assinatura acabou. Continue a solicitação abaixo usando o contexto desta conversa. Confira o que já foi concluído e os resultados das ferramentas antes de agir; não repita ações concluídas.\n\n${job.text}`
      : job.text;
    this.options.changed();
    this.options.emit({
      type: "activity",
      text: "Cota da assinatura esgotada. Continuando pela API, com cobrança por consumo.",
    });
    this.switching = Promise.resolve()
      .then(async () => {
        if (this.closed) return;
        this.open();
        await this.session!.send(text, job.attachments);
      })
      .catch((e: Error) => {
        if (!this.closed) this.options.emit({ type: "error", text: e.message });
      })
      .finally(() => {
        this.switching = undefined;
      });
  }
  async send(text: string, attachments: string[]) {
    if (this.closed) throw new Error("Sessão encerrada.");
    if (this.mode === "api" && !this.options.hasKey())
      throw new Error("Cadastre a chave deste agente em Configurações → Agentes ou desmarque Priorizar API.");
    this.job = { text, attachments };
    this.progressed = false;
    if (!this.session) this.open();
    const token = this.generation;
    try {
      await this.session!.send(text, attachments);
    } catch (e) {
      if (this.closed || token !== this.generation) return;
      const error = e as Error & { quotaExceeded?: boolean };
      if (
        !this.fallback({
          type: "error",
          text: error.message,
          quotaExceeded: error.quotaExceeded,
        })
      )
        throw e;
    }
  }
  async steer(text: string, attachments: string[]) {
    if (this.switching || !this.session?.steer)
      throw new Error("Aguarde a troca de acesso.");
    await this.session.steer(text, attachments);
    if (this.job) {
      this.job.text += `\n\nInstrução adicional do usuário:\n${text}`;
      this.job.attachments = [
        ...new Set([...this.job.attachments, ...attachments]),
      ];
    }
  }
  async setMode(mode: Task["mode"]) {
    this.permissionMode = mode;
    await this.session?.setMode?.(mode);
  }
  respond(id: string, value: any) {
    const asking = this.asking;
    if (!asking || id !== asking.id) {
      this.session?.respond(id, value);
      return;
    }
    this.asking = undefined;
    if (value?.decision === "accept") {
      this.continueWithApi(asking.error);
      return;
    }
    this.job = undefined;
    // After the caller has recorded the answer: the error ends the turn.
    queueMicrotask(() => {
      if (!this.closed)
        this.options.emit({
          ...asking.error,
          text: `${asking.error.text}\nA resposta parou: a cota da assinatura acabou e a continuação pela API foi recusada.`,
        });
    });
  }
  // Stops the turn in the CLI before the session is closed, so the agent
  // does not go on working. Nothing that still arrives from it may reach
  // the conversation or start the switch to the API.
  async interrupt() {
    const session = this.session;
    this.closed = true;
    this.asking = undefined;
    ++this.generation;
    await session?.interrupt();
  }
  close() {
    this.closed = true;
    this.asking = undefined;
    ++this.generation;
    this.session?.close();
  }
  async models() {
    await this.switching;
    return this.closed ? [] : (this.session?.models() ?? []);
  }
}
