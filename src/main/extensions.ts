import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { parse } from "smol-toml";
import type {
  AgentId,
  McpConfig,
  SkillInfo,
} from "../shared/types";
import { agentNames, codexCli } from "../shared/types";
export async function skills(cwd?: string): Promise<SkillInfo[]> {
  const result: SkillInfo[] = [];
  const seen = new Set<string>();
  const pluginSkillRoots = async (pluginsDir: string) => {
    try {
      const entries = await readdir(pluginsDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory())
        .map((e) => join(pluginsDir, e.name, "skills"));
    } catch {
      return [];
    }
  };
  const agyPluginRoots = [
    ...(await pluginSkillRoots(join(homedir(), ".gemini", "config", "plugins"))),
    ...(await pluginSkillRoots(
      join(homedir(), ".gemini", "antigravity-cli", "plugins"),
    )),
  ];
  for (const agent of ["codex", "claude", "antigravity"] as AgentId[]) {
    const roots =
      agent === "antigravity"
        ? [
            join(homedir(), ".gemini", "config", "skills"),
            join(homedir(), ".gemini", "antigravity-cli", "skills"),
            ...agyPluginRoots,
            ...(cwd ? [join(cwd, ".agents", "skills")] : []),
          ]
        : [
            join(homedir(), `.${agent}`, "skills"),
            ...(cwd
              ? [
                  join(cwd, `.${agent}`, "skills"),
                  ...(agent === "codex" ? [join(cwd, ".agents", "skills")] : []),
                ]
              : []),
          ];
    async function walk(root: string, depth = 0) {
      if (depth > 2) return;
      try {
        for (const entry of await readdir(root, { withFileTypes: true }))
          if (entry.isDirectory()) {
            const folder = join(root, entry.name),
              path = join(folder, "SKILL.md");
            try {
              const text = await readFile(path, "utf8");
              const key = `${agent}:${path}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const desc =
                /^description:\s*["']?(.*)$/m
                  .exec(text)?.[1]
                  ?.replace(/["']$/, "") || "";
              result.push({
                name:
                  /^name:\s*["']?([^\r\n"']+)/m.exec(text)?.[1] || entry.name,
                description: desc,
                path,
                agent,
                source: root.startsWith(homedir()) ? "Usuário" : "Projeto",
              });
            } catch {
              if (entry.name.startsWith(".")) await walk(folder, depth + 1);
            }
          }
      } catch {}
    }
    for (const root of roots) await walk(root);
  }
  return result;
}
export async function nativeMcp(cwd?: string) {
  const rows: { name: string; agent: string; source: string }[] = [];
  for (const [path, agent, toml] of [
    [
      join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"),
      "codex",
      true,
    ],
    [join(homedir(), ".claude.json"), "claude", false],
    [
      join(homedir(), ".gemini", "config", "mcp_config.json"),
      "antigravity",
      false,
    ],
    [
      join(homedir(), ".gemini", "antigravity-cli", "mcp_config.json"),
      "antigravity",
      false,
    ],
    ...(cwd
      ? [
          [join(cwd, ".mcp.json"), "claude", false],
          [join(cwd, ".agents", "mcp_config.json"), "antigravity", false],
        ]
      : []),
  ] as [string, string, boolean][]) {
    try {
      const raw = await readFile(path, "utf8");
      // Antigravity accepts files saved with a byte order mark.
      const text = raw.replace(/^﻿/, "");
      const config: any = toml ? parse(text) : JSON.parse(text);
      for (const name of Object.keys(
        config.mcp_servers || config.mcpServers || {},
      ))
        rows.push({ name, agent, source: path });
    } catch {}
  }
  return rows;
}
// delegation: whether the CLI's own sub-agents are allowed in this session.
export function codebitInstructions(
  mcp: Record<string, any>,
  guidelines = "",
  delegation = false,
) {
  return (
    "Você está no Codebit. Responda em português do Brasil." +
    (mcp.codebit_images
      ? " Use o MCP codebit_images para gerar ou editar imagens; ele utiliza o provedor e modelo escolhidos na tarefa. Ele aceita formato, fundo transparente, várias imagens de referência (inclusive arquivos da pasta) e saveAs para salvar no projeto. Para animações, use outputFormat gif, frameCount (2–16) e frameDurationMs (20–2000, múltiplos de 10), com saveAs .gif; requer suporte do provedor e modelo selecionados."
      : "") +
    (mcp.codebit_social
      ? " Para publicar nas redes sociais deste projeto, use o MCP codebit_social (social_accounts, instagram_publish, linkedin_publish, patreon_publish). Cada publicação mostra a prévia exata e espera a aprovação do usuário; nunca publique por outro meio, como scripts, navegador ou APIs chamadas por você. O LinkedIn nesta versão publica somente no perfil pessoal, não em páginas empresariais."
      : "") +
    (mcp.codebit_discord
      ? " Para gerenciar os servidores do Discord deste projeto, use o MCP codebit_discord: comece por discord_servers e discord_server para ver a estrutura e os IDs antes de alterar. O token do bot fica no Codebit; nunca peça o token nem use outro meio, como scripts ou bibliotecas de bot. Leituras são livres; alterações seguem o modo da tarefa; apagar, banir, expulsar, silenciar, conceder Administrador e pingar @everyone pedem a aprovação do usuário. Informe reason nas alterações: ele vai para o log de auditoria do servidor."
      : "") +
    (mcp.codebit_skills
      ? " Esta tarefa tem skills gerenciadas pelo Codebit via MCP codebit_skills (skills_list, skill_read, skill_file). Leia uma skill sob demanda apenas quando ela ajudar na tarefa atual; a pasta da skill é somente leitura."
      : "") +
    (mcp.codebit_orchestrator
      ? " Esta conversa está em Modo Orquestrador via MCP codebit_orchestrator (session_spawn, session_send, session_status, session_read, session_wait, session_stop). Abra e coordene sub-sessões reais do Codebit por este MCP em vez de lançar CLIs pelo terminal."
      : "") +
    (mcp.codebit_browser
      ? " Você tem acesso ao Navegador interno do Codebit via MCP codebit_browser (browser_open, browser_state, browser_read, browser_click, browser_type, browser_press, browser_scroll, browser_screenshot, browser_request_human). Use-o para abrir páginas web, inspecionar interfaces e realizar ações autorizadas; sempre que um site pedir login, OAuth, 2FA, pagamento ou CAPTCHA/verificação humana, chame browser_request_human imediatamente para o usuário assumir o controle — nunca tente burlar CAPTCHAs ou proteções anti-bot."
      : "") +
    (mcp.codebit_project
      ? " Esta conversa pertence a um projeto de entregas: a pasta do projeto só recebe arquivos finais, pelo MCP codebit_project (project_deliver, project_deliveries). Trabalhe na pasta desta conversa e nunca grave direto na pasta do projeto."
      : "") +
    guidelinesText(guidelines) +
    (delegation || mcp.codebit_orchestrator ? "" : singleAgentInstructions())
  );
}
// For conversations where the user turned the CLI's own sub-agents off, and
// for sessions that never delegate (the Revisor, DeepSeek).
export function singleAgentInstructions() {
  return "\n\nExecute o trabalho nesta sessão. Não use subagentes, equipes ou ferramentas de delegação.";
}
// User guidelines from Settings, sent to every agent.
export function guidelinesText(guidelines = "") {
  return guidelines.trim()
    ? `\n\nDiretrizes do usuário para este workspace:\n${guidelines.trim()}`
    : "";
}
// Ephemeral cloud VM storage policy: heavy intermediate artifacts stay in
// $CODEBIT_SCRATCH (local NVMe, auto-cleaned) and never bloat persistent disk.
export function ephemeralVmNotes(
  scratchDir?: string,
  deliverablesDir?: string,
) {
  if (process.env.CODEBIT_EPHEMERAL_VM !== "1" || !scratchDir) return "";
  const assetsDir = process.env.CODEBIT_ASSETS_DIR?.trim();
  const bodyref = process.env.CODEBIT_BODYREF?.trim();
  const erGameDir = process.env.CODEBIT_ER_GAME_DIR?.trim();
  const smithboxDir = process.env.SMITHBOX_DIR?.trim();
  const videoWorksDir =
    process.env.CODEBIT_VIDEO_WORKS?.trim() ||
    process.env.CODEBIT_STUDIO_DIR?.trim();
  const generatedAssetsDir = process.env.CODEBIT_GENERATED_ASSETS_DIR?.trim();
  return [
    "Ambiente efêmero na VM Colab G4 (gestão de disco, referências no Drive e toolchain):",
    `- Crie TODOS os arquivos temporários e intermediários pesados (.blend temporários, scripts descartáveis, bakes, frames de vídeo, caches) exclusivamente em $CODEBIT_SCRATCH (${scratchDir}).`,
    deliverablesDir
      ? `- Salve em $CODEBIT_DELIVERABLES (${deliverablesDir}) ou no repositório Git os artefatos finais prontos para entrega (ex.: .dcx final do mod, .jar do Minecraft, .glb/.fbx final, vídeo .mp4 final).`
      : "- Salve no projeto/repositório Git SOMENTE os artefatos finais prontos para entrega.",
    "- Assim que a entrega final estiver pronta e validada, remova os arquivos pesados temporários de $CODEBIT_SCRATCH que não forem mais necessários (apagar dentro de $CODEBIT_SCRATCH é livre e não pede aprovação). O Codebit também limpa essa pasta automaticamente ao arquivar, excluir a tarefa ou desligar a VM.",
    "- Ferramentas disponíveis na VM: blender (5.2 Cycles OptiX/CUDA; nunca use --factory-startup), blockbench-headless (xvfb-run), run-trellis2.sh (geração 3D PBR gratuita com TRELLIS.2-4B na RTX PRO 6000), Java 25/21/17 (eval $(use-java 25|21|17); Gradle detecta todos via ORG_GRADLE_JAVA_INSTALLATIONS_PATHS), dotnet (.NET 9), wine, ffmpeg, yt-dlp e venv Python em $CODEBIT_ER_VENV.",
    ...(assetsDir
      ? [
          `- Assets de referência somente leitura em $CODEBIT_ASSETS_DIR (${assetsDir})${bodyref ? `; Bodyref v003 em $CODEBIT_BODYREF (${bodyref})` : ""}.`,
        ]
      : []),
    ...(erGameDir
      ? [
          `- Descompactados de Elden Ring (somente leitura, direto do Google Drive via VFS) em $CODEBIT_ER_GAME_DIR (${erGameDir})${smithboxDir ? ` e Smithbox (Defs/EMEDF/TAE/DLLs) em $SMITHBOX_DIR (${smithboxDir})` : ""}. Nunca grave nem modifique arquivos dentro dessas pastas; copie o que precisar editar para $CODEBIT_SCRATCH ou para o projeto.`,
        ]
      : []),
    ...(videoWorksDir
      ? [
          `- Assets reutilizáveis do Estúdio de Vídeo / Quadro (montados direto no Google Drive com persistência automática em ~1s) em $CODEBIT_VIDEO_WORKS (${videoWorksDir}). Sempre que regras de canal citarem "D:\\Video Works\\<pasta>", use "${videoWorksDir}/<pasta>". Salve novos assets reutilizáveis de canais/séries (sprites, elenco, vinhetas, fontes, scripts, bíblias) dentro de ${videoWorksDir} para que nunca se percam.`,
        ]
      : []),
    ...(generatedAssetsDir
      ? [
          `- Novos assets reutilizáveis gerais (modelos 3D aprovados, texturas, rigs, referências de mods) devem ser salvos em $CODEBIT_GENERATED_ASSETS_DIR (${generatedAssetsDir}), que grava automaticamente no Google Drive (MyDrive/CodebitCloud/generated-assets) para nunca se perderem.`,
        ]
      : []),
  ].join("\n");
}
// What a conversation of a delivery project is told about where it works and
// how a result enters the project.
export function projectDeliveryNotes(
  project: { name: string; path: string },
  workdir: string,
) {
  return [
    `Projeto de entregas "${project.name}" ($CODEBIT_PROJECT_DIR = ${project.path}):`,
    `- Você trabalha em ${workdir}, a pasta desta conversa. Arquivos intermediários, scripts específicos desta tarefa, bakes, caches e versões de teste ficam nela (ou em $CODEBIT_SCRATCH, quando existir), nunca na pasta do projeto.`,
    "- A pasta do projeto guarda só entregas e não deve ser escrita diretamente. Quando um resultado estiver pronto e validado, entregue com codebit_project → project_deliver: file (o arquivo final), name (nome estável da entrega, sem versão) e kind (entrega = resultado principal, como o .blend final; peca = parte reutilizável, como o .glb de uma peça; script = script genérico que vale reaproveitar).",
    "- Entregar de novo com o mesmo name cria a próxima versão. O projeto mantém a versão atual e exatamente uma anterior; a versão atual só sai do lugar quando a nova já entrou.",
    "- Entregue um arquivo por vez e apenas o final: arquivos de construção (.blend1, .tmp, .log, caches) são recusados, e scripts usados uma única vez não são entregas.",
    "- Para alterar algo já entregue, consulte project_deliveries, copie a versão atual da pasta do projeto para a sua pasta de trabalho, edite a cópia e entregue de novo.",
  ].join("\n");
}
// Internal servers (codebit_images, codebit_social,
// codebit_discord) come from the task bridge.
// vars: the user's secrets, which ${NAME} in a server's env can refer to.
export function mcpFor(
  agent: AgentId,
  configs: McpConfig[],
  internal: Record<string, any>,
  vars: Record<string, string> = {},
) {
  const servers: Record<string, any> = {};
  for (const [name, server] of Object.entries(internal))
    servers[name] =
      // Image generation and approved publications may take several minutes.
      codexCli(agent)
        ? { ...server, tool_timeout_sec: 3600 }
        : // Claude Code defers MCP tools behind its tool search, showing the
          // model only their names; Codebit's own tools stay loaded.
          agent === "claude"
          ? { ...server, alwaysLoad: true }
          : server;
  for (const c of configs.filter(
    (c) => c.enabled && (c.agent === agent || c.agent === "both"),
  )) {
    const name = "codebit_" + c.name.replace(/[^\w-]/g, "_");
    if (
      [
        "codebit_images",
        "codebit_social",
        "codebit_discord",
        "codebit_skills",
        "codebit_orchestrator",
        "codebit_browser",
        "codebit_project",
      ].includes(name)
    )
      throw new Error(
        "Os nomes images, social, discord, skills, orchestrator, browser e project são reservados.",
      );
    if (c.transport === "stdio")
      servers[name] = {
        command: c.command,
        args: c.args || [],
        env: Object.fromEntries(
          Object.entries(c.env || {}).map(([key, value]) => {
            const ref = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
            if (ref) {
              const found = vars[ref[1]] ?? process.env[ref[1]];
              if (!found)
                throw new Error(
                  `Variável de ambiente ausente para MCP ${c.name}: ${ref[1]}`,
                );
              return [key, found];
            }
            return [key, value];
          }),
        ),
      };
    // Devin CLI does not accept HTTP MCP servers over ACP.
    else if (agent !== "devin")
      servers[name] =
        codexCli(agent) || agent === "antigravity"
          ? { url: c.url }
          : { type: "http", url: c.url };
  }
  return servers;
}
