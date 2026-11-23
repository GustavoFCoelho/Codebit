import type {
  Entry,
  ManagedSkill,
  SkillTestProposal,
  SkillTestSideSummary,
  Task,
} from "../shared/types";

// Deliberately blind to the body of SKILL.md so the third-party proposer cannot
// "teach to the test" by mirroring internal checklists or exact phrasing.
export function buildProposalPrompt(
  skill: Pick<ManagedSkill, "id" | "name" | "group" | "description" | "hasScripts">,
  projectName?: string,
) {
  const envLine = projectName
    ? `Ambiente do teste: duas worktrees isoladas do projeto "${projectName}". Proponha tarefas realistas que façam sentido nesse projeto ou numa pasta temporária de demonstração.`
    : "Ambiente do teste: duas pastas temporárias vazias e isoladas (sem projeto pré-existente). Proponha desafios autocontidos que produzam arquivos ou artefatos verificáveis.";
  return [
    "Você é uma IA avaliadora imparcial criando um teste A/B justo para descobrir se uma skill realmente melhora um modelo de fronteira ou se o limita.",
    "Você receberá APENAS o domínio e a descrição curta da skill — nunca o conteúdo interno dela — para não enviesar o desafio a favor da skill.",
    `Nome da skill: ${skill.name}`,
    `Grupo: ${skill.group}`,
    `Descrição curta: ${skill.description || "Sem descrição informada."}`,
    `Possui scripts locais: ${skill.hasScripts ? "sim" : "não"}`,
    envLine,
    "Gere DOIS prompts de desafio em português do Brasil, prontos para enviar diretamente a um agente de desenvolvimento:",
    "1. mainPrompt: uma tarefa prática e realista típica desse domínio, onde uma boa skill deveria ajudar sem precisar ser citada pelo nome.",
    "2. edgePrompt: uma variação ligeiramente fora do roteiro comum ou com restrição incomum, onde skills rígidas/prolixas costumam atrapalhar e modelos de fronteira brilham livres.",
    "3. criteria: lista de 3 a 4 critérios curtos e objetivos para um humano comparar os dois resultados (lado sem skill vs. lado com skill).",
    "IMPORTANTE: Nunca mencione o nome da skill nem diga ao agente para usar ou não usar skills. Não use ferramentas nem altere arquivos.",
    'Responda APENAS com um JSON válido no formato: {"mainPrompt":"...","edgePrompt":"...","criteria":["...","...","..."]}',
  ].join("\n\n");
}

function extractJsonBlock(raw: string): string | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced?.[1]) return fenced[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) return raw.slice(start, end + 1);
  return undefined;
}

export function parseProposalReply(raw: string): SkillTestProposal {
  const cleaned = raw.trim();
  const jsonText = extractJsonBlock(cleaned);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText);
      const mainPrompt = String(parsed.mainPrompt ?? "").trim();
      const edgePrompt = String(parsed.edgePrompt ?? "").trim();
      const criteria = Array.isArray(parsed.criteria)
        ? parsed.criteria.map((c: unknown) => String(c).trim()).filter(Boolean).slice(0, 6)
        : [];
      if (mainPrompt) {
        return {
          mainPrompt,
          edgePrompt: edgePrompt || mainPrompt,
          criteria,
        };
      }
    } catch {
      // Fall through to plain-text fallback below.
    }
  }
  return {
    mainPrompt: cleaned || "Execute uma tarefa prática demonstrando sua abordagem neste domínio e valide o resultado.",
    edgePrompt: "",
    criteria: [],
  };
}

export function buildExtractPrompt(input: {
  skillName: string;
  skillGroup: string;
  skillContent: string;
  userFocus: string;
  prompt: string;
  controlReply: string;
  skillReply: string;
}) {
  return [
    "Você está destilando uma skill para modelos de fronteira (Claude Opus, GPT Astra, Gemini 4).",
    "Em um teste A/B, o usuário decidiu NÃO adotar a skill inteira, mas identificou um detalhe específico onde o lado com skill foi superior.",
    `Skill original: ${input.skillName} (grupo: ${input.skillGroup})`,
    `Detalhe que o usuário quer extrair:\n${input.userFocus}`,
    `Prompt do teste A/B:\n${input.prompt.slice(0, 2000)}`,
    `SKILL.md original (referência — NÃO copie o arquivo inteiro):\n${input.skillContent.slice(0, 12000)}`,
    input.controlReply
      ? `Resumo da resposta SEM skill:\n${input.controlReply.slice(0, 3000)}`
      : "",
    input.skillReply
      ? `Resumo da resposta COM skill:\n${input.skillReply.slice(0, 3000)}`
      : "",
    "Crie uma mini-skill enxuta e cirúrgica contendo APENAS o que gera esse benefício específico:",
    "- Máximo de 45 linhas no SKILL.md (quanto mais concisa e verificável, melhor).",
    "- Não inclua regras genéricas que modelos de fronteira já seguem por padrão.",
    "- Comece com frontmatter YAML válido (`name` e `description` de 1 linha).",
    "- Não use ferramentas nem altere arquivos. Responda APENAS com o JSON:",
    '{"name":"slug-curto","description":"Descrição de 1 linha","content":"---\\nname: ...\\ndescription: ...\\n---\\n\\n# ..."}',
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function parseExtractedDraft(
  raw: string,
  fallbackName: string,
): { name: string; description: string; content: string } {
  const cleaned = raw.trim();
  const jsonText = extractJsonBlock(cleaned);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText);
      const name = String(parsed.name ?? "").trim() || `${fallbackName}-essencial`;
      const description = String(parsed.description ?? "").trim();
      const content = String(parsed.content ?? "").trim();
      if (content) return { name, description, content };
    } catch {
      // Fall back to raw markdown.
    }
  }
  const mdFence = /```(?:markdown|md)?\s*([\s\S]*?)```/i.exec(cleaned);
  const content = (mdFence?.[1] ?? cleaned).trim();
  const nameMatch = /^name:\s*["']?([^\r\n"']+)/m.exec(content);
  const descMatch = /^description:\s*["']?([^\r\n"']+)/m.exec(content);
  return {
    name: nameMatch?.[1]?.trim() || `${fallbackName}-essencial`,
    description: descMatch?.[1]?.trim() || "",
    content,
  };
}

export function summarizeTaskMetrics(
  task: Task,
  entries: Entry[],
  files: string[] = [],
  gitDiff?: string,
): SkillTestSideSummary {
  const firstUser = entries.find((e) => e.kind === "user");
  const lastEntry = entries.at(-1);
  const startMs = firstUser ? Date.parse(firstUser.createdAt) : Date.parse(task.createdAt);
  const endMs =
    ["running", "waiting", "queued"].includes(task.status)
      ? Date.now()
      : lastEntry
        ? Date.parse(lastEntry.createdAt)
        : Date.parse(task.updatedAt);
  const durationMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? endMs - startMs
      : 0;

  let toolCalls = 0;
  let toolErrors = 0;
  let skillReadCalled = false;
  let lastError: string | undefined;
  const replies: string[] = [];

  for (const e of entries) {
    if (e.kind === "activity") {
      toolCalls++;
      if (e.ok === false) toolErrors++;
      if (/\b(skill_read|skill_file|codebit_skills)\b/i.test(e.text))
        skillReadCalled = true;
    } else if (e.kind === "error") {
      toolErrors++;
      lastError = e.text;
    } else if (e.kind === "assistant" && !e.contextCommand && e.text.trim()) {
      replies.push(e.text);
    }
  }

  const pendingRequest = entries.findLast(
    (e) => e.kind === "request" && !e.resolved,
  );

  return {
    taskId: task.id,
    status: task.status,
    durationMs,
    tokensUsed: task.context?.used,
    toolCalls,
    toolErrors,
    skillReadCalled,
    reply: replies.join("\n\n"),
    files,
    gitDiff,
    pendingRequest,
    error: lastError,
  };
}
