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
  if (agent === "antigravity") {
    env.ANTIGRAVITY_API_KEY =
      mode === "api" ? values.ANTIGRAVITY_API_KEY || "" : "";
    // GEMINI_API_KEY switches Antigravity CLI from the Google login to API billing.
    env.GEMINI_API_KEY = env.ANTIGRAVITY_API_KEY;
  }
  return env;
}

// Only an explicitly registered agent key selects API billing. Keys for
// project scripts/images do not replace the user's existing CLI login.
export function apiAuthArgs(i: Installation): string[] {
  if (i.agent === "local") {
    const url = i.env?.CODEBIT_LOCAL_URL || "http://127.0.0.1:1/v1";
    if (!/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(url)) throw new Error("Endpoint local inválido.");
    return [
      'model_provider="codebit_local"',
      'model_providers.codebit_local.name="Local"',
      `model_providers.codebit_local.base_url=${JSON.stringify(url)}`,
      'model_providers.codebit_local.env_key="CODEBIT_LOCAL_TOKEN"',
      'model_providers.codebit_local.wire_api="responses"',
      "model_providers.codebit_local.requires_openai_auth=false",
      "model_supports_reasoning_summaries=false",
      "features.apply_patch_freeform=false",
      'web_search="disabled"',
      `model_context_window=${Number(i.env?.CODEBIT_LOCAL_CONTEXT) || 16384}`,
      `model_auto_compact_token_limit=${Math.floor((Number(i.env?.CODEBIT_LOCAL_CONTEXT) || 16384) * 0.8)}`,
    ].flatMap(value => ["-c", value]);
  }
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
