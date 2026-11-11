import type { AgentId, Task, Settings } from "./types";

export interface ReviewerOptions {
  enabled: boolean;
  agent: AgentId;
  model: string;
  effort: string;
  instructions?: string;
}
export interface ReviewRun {
  id: string;
  taskId: string;
  sourceEntryId: string;
  replyEntryId: string;
  config: ReviewerOptions;
  status: "running" | "completed" | "failed" | "interrupted";
  text: string;
  error?: string;
  startedAt: string;
  endedAt?: string;
}
// available: the agents installed. With nothing configured, the suggestion
// is an agent of another vendor, with its default model: the same model
// tends to approve what it wrote itself.
export function reviewerFor(
  task: Pick<Task, "reviewer" | "agent" | "model" | "effort">,
  settings: Pick<Settings, "defaultReviewer"> = {},
  available: AgentId[] = [],
): ReviewerOptions {
  if (task.reviewer) return task.reviewer;
  if (settings.defaultReviewer) return settings.defaultReviewer;
  const other = (["claude", "codex"] as AgentId[]).find(
    (id) =>
      id !== task.agent &&
      // Venice runs on the Codex CLI, with other models.
      !(id === "codex" && task.agent === "venice") &&
      available.includes(id),
  );
  return other
    ? { enabled: false, agent: other, model: "", effort: "" }
    : {
        enabled: false,
        agent: task.agent,
        model: task.model,
        effort: task.effort ?? "",
      };
}
