import type {
  AgentEvent,
  AgentSession,
  Installation,
  Task,
  InspectCommand,
} from "../../shared/types";
import type { LocalModels } from "../local-models";
import { CodexSession } from "./codex";

// The CLI supplies the existing tool/permission protocol. Only inference is local.
export class LocalSession implements AgentSession {
  private session?: CodexSession;
  private ready: Promise<void>;
  private closed = false;
  private release?: () => void;
  private abort = new AbortController();
  constructor(
    private manager: LocalModels,
    installation: Installation,
    task: Task,
    mcp: Record<string, any>,
    emit: (event: AgentEvent) => void,
    guidelines: string,
    inspect?: InspectCommand,
  ) {
    this.ready = (async () => {
      const lease = await manager.acquire(task.model, this.abort.signal);
      if (this.closed) {
        lease.release();
        return;
      }
      this.release = lease.release;
      try {
        this.session = new CodexSession(
          {
            ...installation,
            env: {
              ...installation.env,
              CODEX_API_KEY: "",
              CODEBIT_LOCAL_URL: lease.url,
              CODEBIT_LOCAL_TOKEN: lease.key,
              CODEBIT_LOCAL_CONTEXT: String(lease.context),
            },
          },
          { ...task, nativeSubagents: false },
          mcp,
          emit,
          guidelines,
          inspect,
        );
      } catch (e) {
        this.release();
        this.release = undefined;
        throw e;
      }
    })();
    this.ready.catch(() => {});
  }
  async send(text: string, attachments: string[]) {
    if (attachments.some((path) => /\.(png|jpe?g|webp|gif)$/i.test(path)))
      throw new Error(
        "O agente local aceita texto nesta versão. Inclua caminhos de imagens no pedido para acessá-las por ferramentas.",
      );
    await this.ready;
    if (this.closed || !this.session)
      throw new Error("Sessão local encerrada.");
    return this.session.send(text, attachments);
  }
  async steer(text: string, attachments: string[]) {
    await this.ready;
    if (!this.session || this.closed)
      throw new Error("Sessão local encerrada.");
    if (attachments.some((path) => /\.(png|jpe?g|webp|gif)$/i.test(path)))
      throw new Error("O agente local aceita anexos de texto nesta versão.");
    return this.session.steer(text, attachments);
  }
  respond(id: string, value: any) {
    this.session?.respond(id, value);
  }
  async interrupt() {
    this.close();
  }
  close() {
    this.closed = true;
    this.abort.abort();
    this.session?.close();
    this.session = undefined;
    this.release?.();
    this.release = undefined;
  }
  async models() {
    return this.manager.catalog();
  }
}
