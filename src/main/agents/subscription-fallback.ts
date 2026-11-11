import type { AgentEvent, AgentSession, Task } from "../../shared/types";

export type AccessMode = "subscription" | "api";
type Failure = Extract<AgentEvent, { type: "error" }>;

// A plain HTTP 429 can be a transient rate limit. Only explicit usage/quota
// exhaustion messages (or the provider's structured signal) switch billing.
export function quotaFailure(text: string, detail?: unknown): boolean {
  if (detail === "usageLimitExceeded") return true;
  return /usage[_ ]limit[_ ](?:exceeded|reached)|you(?:'ve| have) (?:hit|reached) your (?:usage )?limit|quota (?:exceeded|exhausted)|(?:weekly|session|subscription) (?:usage )?limit (?:reached|exceeded)|(?:cota|limite de uso).{0,30}(?:esgotad|atingid|excedid)/i.test(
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
    this.options.exhausted(error.resetsAt);
    if (!this.options.hasKey()) {
      this.options.emit({
        ...error,
        text: `${error.text}\nCadastre a chave de API deste agente em Configurações → Agentes para continuar quando a cota da assinatura acabar.`,
      });
      this.job = undefined;
      return true;
    }
    if (!this.job) return false;
    this.switched = true;
    this.mode = "api";
    const job = this.job;
    const text = this.progressed
      ? `[Codebit] A cota da assinatura acabou. Continue a solicitação abaixo usando o contexto desta conversa. Confira o que já foi concluído e os resultados das ferramentas antes de agir; não repita ações concluídas.\n\n${job.text}`
      : job.text;
    // Invalidate before close(): close can reject pending requests immediately.
    ++this.generation;
    this.session?.close();
    this.session = undefined;
    this.options.changed();
    this.options.emit({ type: "background", count: 0 });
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
    return true;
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
    this.session?.respond(id, value);
  }
  async interrupt() {
    this.close();
  }
  close() {
    this.closed = true;
    ++this.generation;
    this.session?.close();
  }
  async models() {
    await this.switching;
    return this.closed ? [] : (this.session?.models() ?? []);
  }
}
