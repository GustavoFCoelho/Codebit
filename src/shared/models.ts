import type { Model, Task } from "./types";

export function antigravityVariant(id: string) {
  const m = /^(.*)-(low|medium|high|xhigh|max)$/.exec(id);
  return m ? { family: m[1], effort: m[2] } : undefined;
}

// Saved metadata keeps an explicit selection recognizable while catalogs reload
// or stop advertising it. It is not a claim of current account availability.
export function selectedTaskModel(
  task: Pick<Task, "model" | "modelInfo">,
  models: Model[] = [],
) {
  const exact = models.find((m) => m.id === task.model);
  if (exact) return exact;
  const variant = antigravityVariant(task.model);
  const grouped =
    variant &&
    models.find(
      (m) => m.id === variant.family && m.efforts?.includes(variant.effort),
    );
  if (grouped) return grouped;
  return task.modelInfo?.id === task.model
    ? { ...task.modelInfo, verified: false }
    : undefined;
}

export const isClaudeModelAlias = (id: string) =>
  /^(fable|opus|sonnet|haiku|best)(\[1m\])?$/.test(id);

export function pinnedClaudeModel(model: Model): string {
  if (!isClaudeModelAlias(model.id)) return model.id;
  if (!model.resolvedModel) return model.id;
  const suffix =
    model.id.endsWith("[1m]") && !model.resolvedModel.endsWith("[1m]")
      ? "[1m]"
      : "";
  return model.resolvedModel + suffix;
}

export const effortLabels: Record<string, string> = {
  none: "Nenhum",
  minimal: "Mínimo",
  low: "Baixo",
  medium: "Médio",
  high: "Alto",
  xhigh: "Muito alto",
  max: "Máximo",
  ultra: "Ultra",
};
export function effortLabel(value: string) {
  return effortLabels[value] || value;
}
