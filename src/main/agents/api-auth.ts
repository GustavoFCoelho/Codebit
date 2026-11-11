import type { Installation } from "../../shared/types";
import type { AccessMode } from "./subscription-fallback";
import { veniceBase } from "../venice";

export function agentSessionEnv(
  agent: Installation["agent"],
  values: Record<string, string>,
  mode: AccessMode,
) {
  const env = { ...values };
  if (agent === "codex")
    env.CODEX_API_KEY = mode === "api" ? values.CODEX_API_KEY || "" : "";
  if (agent === "claude") {
    env.CLAUDE_API_KEY = mode === "api" ? values.CLAUDE_API_KEY || "" : "";
    env.ANTHROPIC_API_KEY = env.CLAUDE_API_KEY;
    // A bearer API token must not override the local subscription or saved API key.
    env.ANTHROPIC_AUTH_TOKEN = "";
    if (mode === "api") env.CLAUDE_CODE_OAUTH_TOKEN = "";
  }
  return env;
}

// Only an explicitly registered agent key selects API billing. Keys for
// project scripts/images do not replace the user's existing CLI login.
export function apiAuthArgs(i: Installation): string[] {
  // The Venice agent: the Codex CLI with Venice's Responses API as the
  // model provider, keyed by the VENICE_API_KEY secret.
  if (i.agent === "venice")
    return [
      'model_provider="codebit_venice"',
      'model_providers.codebit_venice.name="Venice"',
      `model_providers.codebit_venice.base_url=${JSON.stringify(veniceBase())}`,
      'model_providers.codebit_venice.env_key="VENICE_API_KEY"',
      'model_providers.codebit_venice.wire_api="responses"',
      "model_providers.codebit_venice.requires_openai_auth=false",
    ].flatMap((value) => ["-c", value]);
  if (i.agent !== "codex" || !i.env?.CODEX_API_KEY) return [];
  return [
    'model_provider="codebit_api"',
    'model_providers.codebit_api.name="OpenAI API"',
    'model_providers.codebit_api.base_url="https://api.openai.com/v1"',
    'model_providers.codebit_api.env_key="CODEX_API_KEY"',
    'model_providers.codebit_api.wire_api="responses"',
    "model_providers.codebit_api.requires_openai_auth=false",
  ].flatMap((value) => ["-c", value]);
}
