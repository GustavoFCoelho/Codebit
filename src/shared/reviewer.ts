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
export function reviewerFor(
  task: Pick<Task, "reviewer" | "agent" | "model" | "effort">,
  settings: Pick<Settings, "defaultReviewer"> = {},
): ReviewerOptions {
  return (
    task.reviewer ??
    settings.defaultReviewer ?? {
      enabled: false,
      agent: task.agent,
      model: task.model,
      effort: task.effort ?? "",
    }
  );
}
