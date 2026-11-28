import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { capture } from "./process";
import { agentIds } from "../shared/types";
import type {
  AgentId,
  AgentInfo,
  Installation,
  Settings,
} from "../shared/types";
const agentTitles: Record<AgentId, string> = {
  codex: "Codex CLI",
  claude: "Claude Code",
  devin: "Devin CLI",
  antigravity: "Antigravity CLI",
  deepseek: "DeepSeek Harness",
  venice: "Venice · Codex CLI",
  local: "Local · llama.cpp",
};
// Antigravity CLI's executable is agy.
const binaries: Record<AgentId, string> = {
  codex: "codex",
  claude: "claude",
  devin: "devin",
  antigravity: "agy",
  deepseek: "dsh",
  // The Venice agent is the Codex CLI pointed at Venice's API.
  venice: "codex",
  local: "codex",
};
// Runs `--version`; undefined when the CLI does not answer.
export async function readVersion(spec: { command: string; args: string[] }) {
  const r = await capture(spec.command, [...spec.args, "--version"]);
  if (r.code !== 0) return;
  return r.stdout.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0] || "desconhecida";
}
export function executable(path: string): { command: string; args: string[] } {
  if (/\.exe$/i.test(path) || process.platform !== "win32")
    return { command: path, args: [] };
  if (/dsh\.(cmd|ps1)$/i.test(path)) {
    const script = join(
      dirname(path),
      "node_modules",
      "@deepseek-ai",
      "dsh",
      "lib",
      "bin.js",
    );
    if (existsSync(script)) {
      const tools = join(
        process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
        "Codebit",
        "tools",
      );
      let node: string | undefined;
      try {
        node = readdirSync(tools)
          .filter((n) => /^node-v[\d.]+-win-x64$/.test(n))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .map((n) => join(tools, n, "node.exe"))
          .find(existsSync);
      } catch {}
      return {
        command: process.env.CODEBIT_DSH_NODE_PATH || node || "node.exe",
        args: [script],
      };
    }
  }
  if (/codex\.(cmd|ps1)$/i.test(path)) {
    const script = join(
      dirname(path),
      "node_modules",
      "@openai",
      "codex",
      "bin",
      "codex.js",
    );
    if (existsSync(script))
      return {
        command: process.env.CODEBIT_NODE_PATH || "node.exe",
        args: [script],
      };
  }
  throw new Error(
    "Selecione o executável nativo .exe. Scripts npm do Codex e DeepSeek Harness também são suportados.",
  );
}
function candidates(agent: AgentId, override?: string) {
  const roots = (process.env.PATH || "")
    .split(process.platform === "win32" ? ";" : ":")
    .filter(Boolean);
  if (process.env.CODEBIT_EXTRA_BIN_DIRS)
    roots.push(
      ...process.env.CODEBIT_EXTRA_BIN_DIRS.split(
        process.platform === "win32" ? ";" : ":",
      ).filter(Boolean),
    );
  roots.push(
    join(homedir(), ".local", "bin"),
    join(homedir(), ".cargo", "bin"),
  );
  if (process.platform === "win32") {
    roots.push(
      join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "npm"),
    );
  } else {
    roots.push(
      "/usr/local/bin",
      "/usr/bin",
      "/tools/node/bin",
      "/opt/conda/bin",
      join(homedir(), ".npm-global", "bin"),
      join(homedir(), ".bun", "bin"),
      join(homedir(), ".agy", "bin"),
      join(homedir(), ".local", "share", "agy", "bin"),
    );
  }
  if (agent === "codex" || agent === "venice" || agent === "local") {
    const bundled = join(
      process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
      "OpenAI",
      "Codex",
      "bin",
    );
    try {
      roots.push(...readdirSync(bundled).map((n) => join(bundled, n)));
    } catch {}
  }
  // Devin Desktop bundles the CLI inside its Windsurf extension.
  if (agent === "devin")
    roots.push(
      join(
        process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
        "Programs",
        "Devin",
        "resources",
        "app",
        "extensions",
        "windsurf",
        "devin",
        "bin",
      ),
    );
  // Its installer puts agy in its own folder, on the PATH of new terminals.
  if (agent === "antigravity")
    roots.push(
      join(
        process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
        "agy",
        "bin",
      ),
    );
  const paths = [
    override,
    ...roots.flatMap((r) =>
      (process.platform === "win32" ? [".exe", ".cmd", ".ps1"] : [""]).map(
        (ext) => join(r, binaries[agent] + ext),
      ),
    ),
  ];
  return [
    ...new Set(
      paths
        .filter((p): p is string => !!p && existsSync(p))
        .map((p) => resolve(p)),
    ),
  ];
}
export async function discover(settings: Settings): Promise<AgentInfo[]> {
  return Promise.all(
    agentIds.map(async (agent) => {
      const seen = new Set<string>();
      const installations: Installation[] = [];
      for (const path of candidates(agent, settings.cliPaths[agent] || (agent === "local" ? settings.cliPaths.codex : undefined))) {
        try {
          const spec = executable(path),
            key = JSON.stringify(spec).toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          const version = await readVersion(spec);
          if (!version) continue;
          installations.push({ agent, path, ...spec, version });
        } catch {}
      }
      return {
        id: agent,
        name: agentTitles[agent],
        installations,
        selected:
          installations.find(
            (i) =>
              i.path.toLowerCase() === settings.cliPaths[agent]?.toLowerCase(),
          ) || installations[0],
        auth: "unknown",
        models: [],
      };
    }),
  );
}
export async function checkAuth(agent: AgentInfo, env?: Record<string, string>): Promise<AgentInfo> {
  if (!agent.selected)
    return {
      ...agent,
      auth: "missing",
      authMessage:
        "CLI não encontrado. Selecione o executável nas configurações.",
    };
  const i = agent.selected;
  try {
    if (agent.id === "local") return { ...agent, auth: "ready", authMessage: "Inferência local; não exige login na OpenAI." };
    if (agent.id === "deepseek")
      return {
        ...agent,
        auth: "unknown",
        authMessage:
          "O Codebit verifica a chave DeepSeek consultando o catálogo oficial.",
      };
    if (agent.id === "venice")
      return {
        ...agent,
        auth: "unknown",
        authMessage: "O Codebit verifica a chave da Venice consultando a API.",
      };
    // Antigravity CLI has no status command; listing models needs the login.
    if (agent.id === "antigravity") {
      const r = await capture(
        i.command,
        [...i.args, "models"],
        process.cwd(),
        30000,
      );
      const ready = r.code === 0 && /^\S+\t/m.test(r.stdout);
      return {
        ...agent,
        auth: ready ? "ready" : "missing",
        authMessage: ready
          ? "Acesso configurado no CLI."
          : "Abra o agy no terminal e entre com a sua conta Google.",
      };
    }
    const r = await capture(
      i.command,
      [
        ...i.args,
        ...{
          codex: ["login", "status"],
          claude: ["auth", "status", "--json"],
          devin: ["auth", "status"],
        }[agent.id as "codex" | "claude" | "devin"],
      ],
      process.cwd(),
      15000,
      { env },
    );
    if (agent.id === "claude") {
      const data = JSON.parse(r.stdout);
      const ready = data.loggedIn === true;
      return {
        ...agent,
        auth: ready ? "ready" : "missing",
        authMessage: ready
          ? "Acesso configurado no CLI."
          : "Entre com claude auth login no terminal.",
      };
    }
    const output = r.stdout + r.stderr;
    const ready = r.code === 0 && /logged in/i.test(output);
    return {
      ...agent,
      auth: ready ? "ready" : "missing",
      authMessage: ready
        ? "Acesso configurado no CLI."
        : /home directory/i.test(output)
          ? "O CLI não localizou a pasta do usuário. Verifique USERPROFILE e CODEX_HOME."
          : agent.id === "devin"
            ? "Entre com devin auth login no terminal."
            : "Entre com codex login no terminal.",
    };
  } catch (e) {
    return { ...agent, auth: "error", authMessage: (e as Error).message };
  }
}
