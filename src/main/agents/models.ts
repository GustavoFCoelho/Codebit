import type { AgentId, Model } from "../../shared/types";
import { pinnedClaudeModel } from "../../shared/models";

// Capabilities come from the selected CLI and account, never a static model list.
export function nativeModels(
  agent: AgentId,
  rows: any[],
  env: Record<string, string | undefined> = process.env,
): Model[] {
  const models = rows.flatMap((m) => {
    const id = agent === "codex" ? m.model : m.value || m.id;
    if (typeof id !== "string" || !id) return [];
    const efforts =
      agent === "codex"
        ? m.supportedReasoningEfforts?.map((e: any) => e.reasoningEffort)
        : m.supportsEffort === false
          ? []
          : m.supportedEffortLevels;
    return [
      {
        id,
        name: m.displayName || m.display_name || m.name || id,
        verified: true,
        efforts: [
          ...new Set<string>(
            (efforts || []).filter(
              (e: unknown) => typeof e === "string" && e.length > 0,
            ),
          ),
        ],
        defaultEffort:
          agent === "codex" ? m.defaultReasoningEffort : m.defaultEffort,
        description: m.description,
        resolvedModel: m.resolvedModel,
        contextWindow:
          typeof m.contextWindow === "number" ? m.contextWindow : undefined,
      },
    ];
  });
  // Recent Claude catalogs list Fable by its pinned id but still accept
  // --model fable. Recognize saved aliases using capabilities from the account's
  // catalog; Runtime pins the version when the user selects or sends it.
  if (agent === "claude" && !models.some((m) => m.id === "fable")) {
    const pinned = env.ANTHROPIC_DEFAULT_FABLE_MODEL;
    const target = pinned
      ? models.find((m) => m.id === pinned || m.resolvedModel === pinned)
      : models
          .filter((m) => /^claude-fable-\d/.test(m.id))
          .sort((a, b) => b.id.localeCompare(a.id, "en", { numeric: true }))[0];
    if (target)
      models.push({
        ...target,
        id: "fable",
        name: `${target.name} · fable`,
        resolvedModel: target.resolvedModel || target.id,
      });
  }
  // Expose versioned IDs as well as the CLI aliases, so a pinned selection
  // keeps its capabilities and never falls through to a different option.
  if (agent === "claude") {
    for (const model of [...models]) {
      const id = pinnedClaudeModel(model);
      if (id !== model.id && !models.some((m) => m.id === id))
        models.push({ ...model, id });
    }
  }
  return models;
}
