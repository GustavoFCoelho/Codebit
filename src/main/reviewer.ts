import { z } from "zod";
import { agentIds, type AgentEvent, type AgentSession } from "../shared/types";

export const reviewerOptionsSchema = z.object({
  enabled: z.boolean(),
  agent: z.enum(agentIds),
  model: z.string().max(200),
  effort: z.string().max(50),
  instructions: z.string().max(8000).optional(),
});

// A single read-only pass. No planner, task graph, JSON contract or retry loop.
export function reviewSession({
  create,
  prompt,
  attachments,
  signal,
  receive,
  quietMs,
}: {
  create: (emit: (event: AgentEvent) => void) => AgentSession;
  prompt: string;
  attachments: string[];
  signal: AbortSignal;
  receive: (event: AgentEvent) => void;
  quietMs: number;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let session: AgentSession | undefined;
    let finished = false,
      background = 0,
      ended = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      session?.close();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => done(new Error("Revisão interrompida."));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      session = create((e) => {
        if (finished) return;
        if (e.type === "request" && e.request.tool === "ExitPlanMode") {
          session!.respond(e.request.id, {
            decision: "decline",
            message:
              "Esta etapa é apenas de revisão. Não altere arquivos nem saia do modo de planejamento. Publique seu parecer em texto.",
          });
          return;
        }
        receive(e);
        if (e.type === "turn") {
          ended = false;
          clearTimeout(timer);
        } else if (e.type === "background") {
          background = e.count;
          if (!background && ended) timer = setTimeout(() => done(), quietMs);
        } else if (e.type === "done") {
          ended = true;
          if (!background) done();
        } else if (e.type === "error") done(new Error(e.text));
      });
      if (!finished) session.send(prompt, attachments).catch((e) => done(e));
      else session.close();
    } catch (e) {
      done(e as Error);
    }
  });
}
