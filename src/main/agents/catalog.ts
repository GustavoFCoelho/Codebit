import type { AgentCommand, Installation, Model } from "../../shared/types";
import { Channel } from "./protocol";
import { nativeModels } from "./models";
import { capture } from "../process";
import { appVersion } from "../../shared/types";
import { deepseekModels } from "./deepseek-api";
import { veniceTextModels } from "../venice";
import { codexCli } from "../../shared/types";
// Short-lived CLI process used only to query catalogs, without a conversation.
async function probe<T>(
  installation: Installation,
  cwd: string,
  signal: AbortSignal | undefined,
  use: (channel: Channel, init: any) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted();
  const isCodex = codexCli(installation.agent);
  const channel = new Channel(
    installation,
    isCodex
      ? ["app-server", "--listen", "stdio://"]
      : [
          "--print",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
          "--setting-sources",
          "user,project,local",
          "--mcp-config",
          '{"mcpServers":{}}',
          "--strict-mcp-config",
        ],
    cwd,
    isCodex ? "codex" : "claude",
    () => {},
    () => {},
  );
  const cancel = () => channel.close();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const init = await channel.request(
      "initialize",
      isCodex
        ? {
            clientInfo: {
              name: "codebit",
              title: "Codebit",
              version: appVersion,
            },
            capabilities: { experimentalApi: true },
          }
        : { hooks: {} },
    );
    if (isCodex) channel.send({ method: "initialized" });
    return await use(channel, init);
  } finally {
    signal?.removeEventListener("abort", cancel);
    channel.close();
  }
}
async function devin(installation: Installation, cwd: string, args: string[]) {
  const r = await capture(
    installation.command,
    [...installation.args, ...args],
    cwd,
    30000,
  );
  if (r.code !== 0)
    throw new Error(r.stderr.trim() || "O Devin CLI não respondeu.");
  return r.stdout;
}
// `agy models` prints one "id<TAB>name" line per variant. Families with
// multiple thinking variants (Gemini 4 Argon Low/Medium/High/XHigh) are grouped
// into a single model with `efforts`, matching `agy acp` configOptions.
export function antigravityModels(text: string): Model[] {
  const parsed = [...text.matchAll(/^(\S+)\t(.+)$/gm)].map(([, value, raw]) => {
    const name = raw.trim();
    const idMatch = /^(.*)-(low|medium|high|xhigh|max)$/.exec(value);
    const nameMatch = /^(.*?)\s+\((?:Low|Medium|High|XHigh|Extra|Max)\)$/i.exec(
      name,
    );
    return {
      value,
      name,
      family: idMatch && nameMatch ? idMatch[1] : undefined,
      familyName: idMatch && nameMatch ? nameMatch[1].trim() : undefined,
      effort: idMatch && nameMatch ? idMatch[2] : undefined,
    };
  });
  const counts = new Map<string, number>();
  for (const row of parsed)
    if (row.family) counts.set(row.family, (counts.get(row.family) ?? 0) + 1);
  const grouped = new Map<
    string,
    {
      value: string;
      name: string;
      supportedEffortLevels: string[];
      defaultEffort?: string;
      contextWindow?: number;
    }
  >();
  const rows: any[] = [];
  const contextOf = (id: string) =>
    /^gemini-(?:4|3\.8|pro-orchestrator)/.test(id) ? 1_048_576 : undefined;
  for (const row of parsed) {
    if (row.family && row.effort && (counts.get(row.family) ?? 0) > 1) {
      let entry = grouped.get(row.family);
      if (!entry) {
        entry = {
          value: row.family,
          name: row.familyName || row.name,
          supportedEffortLevels: [],
          defaultEffort: row.effort,
          contextWindow: contextOf(row.family),
        };
        grouped.set(row.family, entry);
        rows.push(entry);
      }
      if (!entry.supportedEffortLevels.includes(row.effort))
        entry.supportedEffortLevels.push(row.effort);
      entry.defaultEffort = entry.supportedEffortLevels.includes("high")
        ? "high"
        : entry.supportedEffortLevels.includes("medium")
          ? "medium"
          : entry.supportedEffortLevels.at(-1);
    } else {
      rows.push({
        value: row.value,
        name: row.name,
        contextWindow: contextOf(row.value),
      });
    }
  }
  return nativeModels("antigravity", rows);
}
export async function probeModels(
  installation: Installation,
  cwd: string,
  signal?: AbortSignal,
): Promise<Model[]> {
  signal?.throwIfAborted();
  if (installation.agent === "local") return [];
  if (installation.agent === "deepseek")
    return deepseekModels(
      installation.env?.DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY,
      signal,
    );
  if (installation.agent === "venice")
    return veniceTextModels(
      installation.env?.VENICE_API_KEY || process.env.VENICE_API_KEY,
      signal,
    );
  if (installation.agent === "antigravity") {
    const r = await capture(
      installation.command,
      [...installation.args, "models"],
      cwd,
      30000,
      installation.env ? { env: installation.env } : undefined,
    );
    if (r.code !== 0)
      throw new Error(r.stderr.trim() || "O Antigravity CLI não respondeu.");
    return antigravityModels(r.stdout);
  }
  // Opening an ACP session would start MCP servers; the CLI lists models directly.
  if (installation.agent === "devin")
    return nativeModels(
      "devin",
      (
        JSON.parse(
          await devin(installation, cwd, [
            "models",
            "list",
            "--format",
            "json",
          ]),
        ).families || []
      ).flatMap((f: any) =>
        (f.variants || []).map((v: any) => ({
          value: v.model_uid,
          name: v.label,
          contextWindow: v.max_context_tokens,
          description: [v.description, v.cost_summary || v.cost_tier]
            .filter(Boolean)
            .join(" · "),
        })),
      ),
    );
  return probe(installation, cwd, signal, async (channel, init) => {
    if (installation.agent === "claude")
      return nativeModels("claude", init.models || [], {
        ...process.env,
        ...installation.env,
      });
    let cursor: string | null = null;
    const all: Model[] = [];
    do {
      const r: any = await channel.request("model/list", {
        limit: 100,
        cursor,
        includeHidden: false,
      });
      all.push(...nativeModels("codex", r.data || []));
      cursor = r.nextCursor;
    } while (cursor);
    return all;
  });
}
export async function codexSkills(
  channel: Channel,
  cwd: string,
): Promise<AgentCommand[]> {
  const r = await channel.request("skills/list", { cwds: [cwd] });
  return (r.data || [])
    .flatMap((entry: any) => entry.skills || [])
    .filter((s: any) => s.enabled !== false)
    .map((s: any) => ({
      name: s.name,
      description:
        s.interface?.shortDescription || s.shortDescription || s.description,
      kind: "skill",
      path: s.path,
    }));
}
async function antigravityCommands(
  installation: Installation,
  cwd: string,
): Promise<AgentCommand[]> {
  let resolveCommands!: (commands: AgentCommand[]) => void;
  const updated = new Promise<AgentCommand[]>((r) => (resolveCommands = r));
  const channel = new Channel(
    installation,
    ["acp"],
    cwd,
    "acp",
    (msg) => {
      const u = msg.method === "session/update" ? msg.params?.update : undefined;
      if (u?.sessionUpdate === "available_commands_update")
        resolveCommands(
          (u.availableCommands || [])
            .filter((c: any) => typeof c?.name === "string")
            .map((c: any) => ({
              name: c.name,
              description: c.description || "",
              kind: "command" as const,
              hint: c.input?.hint || undefined,
            })),
        );
    },
    () => resolveCommands([]),
  );
  let timer: NodeJS.Timeout | undefined;
  let sessionId = "";
  try {
    await channel.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "codebit", title: "Codebit", version: appVersion },
    });
    const session = await channel.request("session/new", {
      cwd,
      mcpServers: [],
    });
    sessionId = session?.sessionId || "";
    return await Promise.race([
      updated,
      new Promise<AgentCommand[]>((r) => {
        timer = setTimeout(() => r([]), 1500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (sessionId)
      await channel
        .request("session/close", { sessionId }, 1500)
        .catch(() => {});
    channel.close();
  }
}
// Commands and skills the CLI accepts for a folder, including project ones.
export async function probeCommands(
  installation: Installation,
  cwd: string,
): Promise<AgentCommand[]> {
  if (installation.agent === "deepseek") return [];
  if (installation.agent === "antigravity")
    return antigravityCommands(installation, cwd);
  if (installation.agent === "devin") {
    // Lines look like "  /name [user] (path) - description"; skills without
    // the slash can only be triggered by the model.
    const text = await devin(installation, cwd, ["skills", "list"]);
    return [...text.matchAll(/^\s+\/(\S+) \[[^\]]*\] \([^)]*\) - (.*)$/gm)].map(
      ([, name, description]) => ({
        name,
        description: description.trim(),
        kind: "skill" as const,
      }),
    );
  }
  return probe(installation, cwd, undefined, (channel, init) =>
    codexCli(installation.agent)
      ? codexSkills(channel, cwd)
      : Promise.resolve(claudeCommands(init.commands)),
  );
}
export function claudeCommands(rows: any[] = []): AgentCommand[] {
  return rows
    .filter((c) => typeof c?.name === "string")
    .map((c) => ({
      name: c.name,
      description: c.description || "",
      kind: "command" as const,
      hint: c.argumentHint || undefined,
    }));
}
