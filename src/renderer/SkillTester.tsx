import { useEffect, useMemo, useState } from "react";
import {
  Archive,
  Check,
  CircleAlert,
  ExternalLink,
  FileCode2,
  FileText,
  FlaskConical,
  LoaderCircle,
  Play,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import type {
  AgentId,
  ManagedSkill,
  SkillTestDetail,
  SkillTestOutcome,
  SkillTestProposal,
  SkillTestRun,
  SkillTestSideSummary,
  Snapshot,
  TaskMode,
} from "../shared/types";
import { agentIds, agentNames } from "../shared/types";
import { api, onAppEvent } from "./api";
import { formatTokens, RequestCard } from "./parts";
import { MarkdownRenderer } from "./MarkdownView";
import { tr, useLanguage } from "./i18n";

function formatDuration(ms: number) {
  if (!ms || ms < 1000) return "< 1s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

const outcomeText = (outcome: SkillTestOutcome) =>
  outcome === "approved"
    ? tr("Aprovada")
    : outcome === "extracted"
      ? tr("Trecho extraído")
      : outcome === "rejected"
        ? tr("Recusada")
        : tr("Pendente");

const statusBadge = (status: SkillTestSideSummary["status"]) =>
  status === "running"
    ? tr("Trabalhando")
    : status === "waiting"
      ? tr("Aguardando você")
      : status === "queued"
        ? tr("Na fila")
        : status === "failed"
          ? tr("Falha na execução")
          : status === "interrupted"
            ? tr("Interrompido")
            : tr("Pronto");

export function SkillTester({
  snapshot,
  initialSkillId,
  onClearInitialSkill,
  run,
  onOpenTask,
  onOpenMarkdown,
  onOpenPath,
}: {
  snapshot: Snapshot;
  initialSkillId?: string;
  onClearInitialSkill: () => void;
  run: any;
  onOpenTask: (taskId: string) => void;
  onOpenMarkdown: (path: string) => Promise<void>;
  onOpenPath: (path: string, base: { id: string }) => Promise<void>;
}) {
  useLanguage();
  const skills = snapshot.skills ?? [];
  const tests = snapshot.skillTests ?? [];
  const availableAgents = snapshot.agents.filter((a) => a.selected);
  const defaultAgent = availableAgents[0]?.id ?? "codex";

  // Sort skills with "testing" first so new candidates are ready immediately.
  const orderedSkills = useMemo(() => {
    const rank = { testing: 0, library: 1, archived: 2 };
    return [...skills].sort(
      (a, b) =>
        rank[a.status] - rank[b.status] ||
        a.group.localeCompare(b.group, "pt-BR") ||
        a.name.localeCompare(b.name, "pt-BR"),
    );
  }, [skills]);

  const gitProjects = useMemo(
    () => snapshot.projects.filter((p) => p.git && p.trusted),
    [snapshot.projects],
  );

  const [skillId, setSkillId] = useState(
    () => initialSkillId || orderedSkills[0]?.id || "",
  );
  const [projectId, setProjectId] = useState("");
  const [agent, setAgent] = useState<AgentId>(defaultAgent);
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const [mode, setMode] = useState<TaskMode>("bypass");

  // Third-party AI (blind proposer + partial extractor).
  const [proposerAgent, setProposerAgent] = useState<AgentId>(
    availableAgents[1]?.id ?? defaultAgent,
  );
  const [proposerModel, setProposerModel] = useState("");
  const [proposing, setProposing] = useState(false);
  const [proposal, setProposal] = useState<SkillTestProposal>();
  const [scenarioKind, setScenarioKind] = useState<"main" | "edge" | "custom">(
    "custom",
  );
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);

  // Active comparison & verdict.
  const [selectedTestId, setSelectedTestId] = useState<string>(
    () => tests[0]?.id ?? "",
  );
  const [detail, setDetail] = useState<SkillTestDetail>();
  const [sideTab, setSideTab] = useState<{
    control: "reply" | "files";
    skill: "reply" | "files";
  }>({ control: "reply", skill: "reply" });
  const [verdictNote, setVerdictNote] = useState("");
  const [extractOpen, setExtractOpen] = useState(false);
  const [extractFocus, setExtractFocus] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftDesc, setDraftDesc] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [archiveOriginal, setArchiveOriginal] = useState(true);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!initialSkillId) return;
    setSkillId(initialSkillId);
    setProposal(undefined);
    onClearInitialSkill();
  }, [initialSkillId]);

  useEffect(() => {
    if (!skillId && orderedSkills.length) setSkillId(orderedSkills[0].id);
  }, [orderedSkills.length]);

  useEffect(() => {
    if (!selectedTestId && tests.length) setSelectedTestId(tests[0].id);
    if (selectedTestId && !tests.some((t) => t.id === selectedTestId))
      setSelectedTestId(tests[0]?.id ?? "");
  }, [tests.map((t) => t.id).join(",")]);

  const selectedSkill = skills.find((s) => s.id === skillId);
  const agentInfo = snapshot.agents.find((a) => a.id === agent);
  const proposerInfo = snapshot.agents.find((a) => a.id === proposerAgent);
  const selectedModel = agentInfo?.models.find(
    (m) => m.id === (model || snapshot.settings.defaultModels[agent]),
  );

  // Load and live-refresh the selected test's two sides.
  useEffect(() => {
    if (!selectedTestId) {
      setDetail(undefined);
      return;
    }
    let alive = true;
    const load = () => {
      void api<SkillTestDetail>("skillTest.read", { id: selectedTestId })
        .then((d) => alive && setDetail(d))
        .catch(() => {});
    };
    load();
    const off = onAppEvent((e) => {
      if (e.type === "refresh") load();
    });
    const timer = setInterval(load, 2500);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [selectedTestId]);

  useEffect(() => {
    setVerdictNote(detail?.run.note ?? "");
    setExtractOpen(false);
    setExtractFocus("");
    setDraftName("");
    setDraftDesc("");
    setDraftContent("");
  }, [detail?.run.id]);

  async function propose() {
    if (!skillId) return;
    setProposing(true);
    setNotice("");
    try {
      const res = await api<SkillTestProposal>("skillTest.propose", {
        skillId,
        proposerAgent,
        ...(proposerModel ? { proposerModel } : {}),
        ...(projectId ? { projectId } : {}),
      });
      setProposal(res);
      setScenarioKind("main");
      setPrompt(res.mainPrompt);
    } finally {
      setProposing(false);
    }
  }

  async function start() {
    if (!skillId || !prompt.trim()) return;
    setStarting(true);
    setNotice("");
    try {
      const created = await api<SkillTestRun>("skillTest.start", {
        skillId,
        prompt,
        scenarioKind,
        agent,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        mode,
        ...(projectId ? { projectId } : {}),
      });
      setSelectedTestId(created.id);
      setNotice(tr("Teste A/B iniciado em duas sessões isoladas."));
    } finally {
      setStarting(false);
    }
  }

  async function generateExtract() {
    if (!detail || !extractFocus.trim()) return;
    setExtracting(true);
    try {
      const draft = await api<{
        name: string;
        description: string;
        content: string;
      }>("skillTest.extract", {
        testId: detail.run.id,
        focus: extractFocus,
        proposerAgent,
        ...(proposerModel ? { proposerModel } : {}),
      });
      setDraftName(draft.name);
      setDraftDesc(draft.description);
      setDraftContent(draft.content);
    } finally {
      setExtracting(false);
    }
  }

  async function decide(
    outcome: Exclude<SkillTestOutcome, "pending">,
    extra?: {
      name: string;
      description: string;
      content: string;
      archiveOriginal: boolean;
    },
  ) {
    if (!detail) return;
    const updated = await api<SkillTestRun>("skillTest.decide", {
      id: detail.run.id,
      outcome,
      note: verdictNote,
      ...(extra
        ? {
            archiveOriginal: extra.archiveOriginal,
            extracted: {
              name: extra.name,
              description: extra.description,
              group: detail.run.skillGroup,
              content: extra.content,
            },
          }
        : {}),
    });
    const refreshed = await api<SkillTestDetail>("skillTest.read", {
      id: updated.id,
    });
    setDetail(refreshed);
    setExtractOpen(false);
    if (outcome === "approved")
      setNotice(tr("Skill aprovada e movida para a Biblioteca."));
    else if (outcome === "rejected")
      setNotice(tr("Skill recusada e arquivada com sua observação."));
    else if (outcome === "extracted" && updated.extractedSkillId) {
      setSkillId(updated.extractedSkillId);
      setNotice(
        tr(
          "Mini-skill “{id}” salva em Em teste e selecionada acima para re-teste.",
          { id: updated.extractedSkillId },
        ),
      );
    }
  }

  const running =
    detail &&
    (["running", "waiting", "queued"].includes(detail.control.status) ||
      ["running", "waiting", "queued"].includes(detail.withSkill.status));

  return (
    <div className="settings-content skill-tester">
      <div className="settings-heading">
        <div>
          <h2>Skill Tester</h2>
          <p>
            {tr(
              "Compare o mesmo modelo sem skill vs. com skill em duas sessões isoladas. Aprove na biblioteca, extraia apenas um detalhe vencedor ou recuse.",
            )}
          </p>
        </div>
        <button
          className="quiet compact"
          onClick={() =>
            void run(async () => {
              const imported = await api<ManagedSkill[]>(
                "skills.importFolder",
                { status: "testing" },
              );
              if (imported.length) {
                setSkillId(imported[0].id);
                setNotice(
                  tr("Skill “{name}” importada para Em teste.", {
                    name: imported[0].name,
                  }),
                );
              }
            })
          }
        >
          <Upload size={14} />
          {tr("Importar skill para testar…")}
        </button>
      </div>

      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}

      <section className="settings-card tester-setup">
        <div className="tester-grid">
          <div className="tester-col">
            <h3>{tr("1. Skill e ambiente")}</h3>
            <label>
              {tr("Skill sob teste")}
              <div className="field-row">
                <select
                  aria-label={tr("Skill sob teste")}
                  value={skillId}
                  onChange={(e) => {
                    setSkillId(e.target.value);
                    setProposal(undefined);
                  }}
                >
                  {!orderedSkills.length && (
                    <option value="">{tr("Nenhuma skill no cofre")}</option>
                  )}
                  {orderedSkills.map((s) => (
                    <option key={s.id} value={s.id}>
                      [{s.status === "testing" ? tr("Em teste") : s.status === "library" ? tr("Biblioteca") : tr("Arquivada")}]{" "}
                      {s.name} ({s.group} · ~{s.tokens}t)
                    </option>
                  ))}
                </select>
                {selectedSkill && (
                  <button
                    type="button"
                    className="quiet compact"
                    title={tr("Abrir SKILL.md no leitor")}
                    onClick={() => void run(() => onOpenMarkdown(selectedSkill.path))}
                  >
                    <FileText size={13} />
                    {tr("Ver .md")}
                  </button>
                )}
              </div>
            </label>
            {selectedSkill && (
              <p className="help tester-skill-meta">
                {selectedSkill.description || tr("Sem descrição no cabeçalho do SKILL.md.")}
                {selectedSkill.tokens > 2500 && (
                  <span className="tester-warn">
                    {" "}
                    · <TriangleAlert size={12} />{" "}
                    {tr("Skill longa (~{tokens}t): observe se limita o modelo.", {
                      tokens: selectedSkill.tokens,
                    })}
                  </span>
                )}
              </p>
            )}
            <label>
              {tr("Ambiente isolado")}
              <select
                aria-label={tr("Ambiente isolado")}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                <option value="">
                  {tr("Pasta temporária vazia (2 pastas isoladas)")}
                </option>
                {gitProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {tr("Projeto Git: {name} (2 worktrees do mesmo commit)", {
                      name: p.name,
                    })}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="tester-col">
            <h3>{tr("2. Modelo avaliado (igual em A e B)")}</h3>
            <div className="tester-row-2">
              <label>
                {tr("Agente")}
                <select
                  aria-label={tr("Agente avaliado")}
                  value={agent}
                  onChange={(e) => {
                    setAgent(e.target.value as AgentId);
                    setModel("");
                    setEffort("");
                  }}
                >
                  {agentIds.map((id) => (
                    <option key={id} value={id}>
                      {agentNames[id]}
                      {!availableAgents.some((a) => a.id === id)
                        ? ` · ${tr("indisponível")}`
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr("Modo")}
                <select
                  aria-label={tr("Modo do teste")}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as TaskMode)}
                >
                  <option value="bypass">Bypass</option>
                  <option value="execute">{tr("Executar")}</option>
                  <option value="plan">{tr("Planejar")}</option>
                </select>
              </label>
            </div>
            <div className="tester-row-2">
              <label>
                {tr("Modelo")}
                <select
                  aria-label={tr("Modelo avaliado")}
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    setEffort("");
                  }}
                >
                  <option value="">{tr("Padrão do CLI")}</option>
                  {(agentInfo?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr("Esforço")}
                <select
                  aria-label={tr("Esforço avaliado")}
                  value={effort}
                  onChange={(e) => setEffort(e.target.value)}
                >
                  <option value="">
                    {selectedModel?.defaultEffort
                      ? tr("Padrão · {effort}", {
                          effort: selectedModel.defaultEffort,
                        })
                      : tr("Padrão do CLI")}
                  </option>
                  {(selectedModel?.efforts ?? []).map((ef) => (
                    <option key={ef} value={ef}>
                      {ef}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </div>

        <div className="tester-proposer">
          <div className="tester-proposer-head">
            <div>
              <strong>{tr("3. Desafio do teste (IA terceira ou prompt manual)")}</strong>
              <small>
                {tr(
                  "A IA terceira vê apenas nome e descrição curta — nunca o corpo da skill — para evitar viés.",
                )}
              </small>
            </div>
            <div className="tester-proposer-controls">
              <select
                aria-label={tr("IA terceira")}
                value={proposerAgent}
                onChange={(e) => {
                  setProposerAgent(e.target.value as AgentId);
                  setProposerModel("");
                }}
              >
                {agentIds.map((id) => (
                  <option key={id} value={id}>
                    {agentNames[id]}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr("Modelo da IA terceira")}
                value={proposerModel}
                onChange={(e) => setProposerModel(e.target.value)}
              >
                <option value="">{tr("Padrão do CLI")}</option>
                {(proposerInfo?.models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="quiet compact"
                disabled={proposing || !skillId || !proposerInfo?.selected}
                onClick={() => void run(propose)}
              >
                {proposing ? (
                  <LoaderCircle size={13} className="spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                {proposing ? tr("Propondo…") : tr("Propor desafios")}
              </button>
            </div>
          </div>

          {proposal && (
            <div className="tester-proposal-bar">
              <div className="mode-toggle">
                <button
                  type="button"
                  className={scenarioKind === "main" ? "selected" : ""}
                  onClick={() => {
                    setScenarioKind("main");
                    setPrompt(proposal.mainPrompt);
                  }}
                >
                  {tr("Cenário principal")}
                </button>
                {proposal.edgePrompt && (
                  <button
                    type="button"
                    className={scenarioKind === "edge" ? "selected" : ""}
                    onClick={() => {
                      setScenarioKind("edge");
                      setPrompt(proposal.edgePrompt);
                    }}
                  >
                    {tr("Fora do script (edge-case)")}
                  </button>
                )}
              </div>
              {proposal.criteria.length > 0 && (
                <div className="tester-criteria">
                  <strong>{tr("O que observar:")}</strong>
                  <ul>
                    {proposal.criteria.map((c, i) => (
                      <li key={i}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <textarea
            className="tester-prompt"
            aria-label={tr("Prompt do teste A/B")}
            placeholder={tr(
              "Clique em Propor desafios ou escreva aqui uma tarefa real para comparar Sem skill vs. Com skill…",
            )}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (!proposal) setScenarioKind("custom");
            }}
          />

          <div className="tester-launch">
            <span className="help">
              {tr(
                "Sessão A roda com skillIds=[] (controle limpo). Sessão B roda somente com a skill selecionada via codebit_skills.",
              )}
            </span>
            <button
              type="button"
              className="primary"
              disabled={
                starting ||
                !skillId ||
                !prompt.trim() ||
                !agentInfo?.selected
              }
              onClick={() => void run(start)}
            >
              {starting ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Play size={15} />
              )}
              {tr("Iniciar teste A/B (2 sessões)")}
            </button>
          </div>
        </div>
      </section>

      {tests.length > 0 && (
        <section className="tester-history">
          <div className="tester-history-strip" role="tablist">
            {tests.map((t) => (
              <div
                key={t.id}
                className={`tester-run-pill ${t.id === selectedTestId ? "selected" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedTestId(t.id)}
                >
                  <FlaskConical size={12} />
                  <strong>{t.skillName}</strong>
                  <span>{agentNames[t.agent]}</span>
                  <span className={`badge outcome-${t.outcome}`}>
                    {outcomeText(t.outcome)}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon"
                  title={tr("Excluir teste e sessões")}
                  aria-label={tr("Excluir teste")}
                  onClick={() =>
                    void run(() => api("skillTest.delete", { id: t.id }))
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {detail && (
        <section className="tester-compare-wrap">
          <div className="tester-compare-prompt">
            <div>
              <span className="badge">{detail.run.skillName}</span>
              <span className="badge">
                {agentNames[detail.run.agent]}
                {detail.run.model ? ` · ${detail.run.model}` : ""}
              </span>
              <span className={`badge outcome-${detail.run.outcome}`}>
                {outcomeText(detail.run.outcome)}
              </span>
            </div>
            <p>{detail.run.prompt}</p>
          </div>

          <div className="tester-compare-grid">
            {(
              [
                ["control", tr("A · Sem skill (Controle)"), detail.control],
                [
                  "skill",
                  `${tr("B · Com skill")} (${detail.run.skillName})`,
                  detail.withSkill,
                ],
              ] as const
            ).map(([key, label, side]) => {
              const active = ["running", "waiting", "queued"].includes(
                side.status,
              );
              const currentTab = sideTab[key];
              return (
                <article
                  key={key}
                  className={`tester-side ${key === "skill" ? "with-skill" : ""}`}
                >
                  <header className="tester-side-head">
                    <div className="tester-side-title">
                      <span
                        className={`status-dot ${
                          side.status === "waiting"
                            ? "amber"
                            : side.status === "failed"
                              ? "red"
                              : active
                                ? ""
                                : "muted-dot"
                        }`}
                      />
                      <strong>{label}</strong>
                      <span className="tester-status-text">
                        {statusBadge(side.status)}
                      </span>
                    </div>
                    <div className="row-actions">
                      {active && (
                        <button
                          type="button"
                          className="icon"
                          title={tr("Interromper")}
                          onClick={() =>
                            void run(() =>
                              api("task.interrupt", { id: side.taskId }),
                            )
                          }
                        >
                          <Square size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="quiet compact"
                        onClick={() => onOpenTask(side.taskId)}
                      >
                        <ExternalLink size={12} />
                        {tr("Abrir conversa")}
                      </button>
                    </div>
                  </header>

                  <div className="tester-metrics">
                    <span>{formatDuration(side.durationMs)}</span>
                    <span>
                      {side.tokensUsed
                        ? `${formatTokens(side.tokensUsed)} tokens`
                        : tr("sem dados")}
                    </span>
                    <span>
                      {tr("{count} ações", { count: side.toolCalls })}
                    </span>
                    <span className={side.toolErrors ? "metric-err" : ""}>
                      {tr("{count} erros", { count: side.toolErrors })}
                    </span>
                    {key === "skill" && (
                      <span
                        className={`badge ${side.skillReadCalled ? "success" : "skill-testing"}`}
                        title={
                          side.skillReadCalled
                            ? tr("O agente chamou codebit_skills nesta sessão.")
                            : tr(
                                "O agente não chamou skill_read até agora (pode ter ignorado a skill).",
                              )
                        }
                      >
                        {side.skillReadCalled
                          ? tr("Skill lida")
                          : tr("Skill não lida")}
                      </span>
                    )}
                  </div>

                  <div className="tester-side-tabs">
                    <button
                      type="button"
                      className={currentTab === "reply" ? "selected" : ""}
                      onClick={() =>
                        setSideTab((s) => ({ ...s, [key]: "reply" }))
                      }
                    >
                      {tr("Resposta")}
                    </button>
                    <button
                      type="button"
                      className={currentTab === "files" ? "selected" : ""}
                      onClick={() =>
                        setSideTab((s) => ({ ...s, [key]: "files" }))
                      }
                    >
                      <FileCode2 size={12} />
                      {tr("Arquivos ({count})", { count: side.files.length })}
                    </button>
                  </div>

                  <div className="tester-side-body">
                    {side.pendingRequest && (
                      <RequestCard
                        entry={side.pendingRequest}
                        taskId={side.taskId}
                        run={run}
                      />
                    )}
                    {side.error && (
                      <div className="error-card">
                        <CircleAlert size={16} />
                        <div>
                          <strong>{tr("Falha na execução")}</strong>
                          <p>{side.error}</p>
                        </div>
                      </div>
                    )}
                    {currentTab === "reply" ? (
                      side.reply ? (
                        <MarkdownRenderer
                          text={side.reply}
                          base={{ id: side.taskId }}
                          taskId={side.taskId}
                          run={run}
                          onOpenPath={(p) =>
                            void run(() => onOpenPath(p, { id: side.taskId }))
                          }
                        />
                      ) : active ? (
                        <div className="working">
                          <LoaderCircle size={15} className="spin" />
                          {tr("O agente está trabalhando…")}
                        </div>
                      ) : (
                        <p className="help">{tr("Sem resposta em texto.")}</p>
                      )
                    ) : (
                      <div className="tester-files">
                        {!side.files.length ? (
                          <p className="help">
                            {tr("Nenhum arquivo criado ou alterado.")}
                          </p>
                        ) : (
                          <ul className="tester-file-list">
                            {side.files.map((f) => (
                              <li key={f}>
                                <button
                                  type="button"
                                  className="text-button"
                                  onClick={() =>
                                    void run(() =>
                                      onOpenPath(f, { id: side.taskId }),
                                    )
                                  }
                                >
                                  {f}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {side.gitDiff && (
                          <pre className="tester-diff">{side.gitDiff}</pre>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          <div className="settings-card tester-verdict">
            <div className="tester-verdict-head">
              <h3>{tr("Veredito humano")}</h3>
              {running && (
                <small>
                  {tr("As sessões ainda estão rodando; aguarde terminar para comparar com calma.")}
                </small>
              )}
            </div>
            <label>
              {tr("Observação ou motivo (salvo na skill e no histórico)")}
              <input
                value={verdictNote}
                onChange={(e) => setVerdictNote(e.target.value)}
                placeholder={tr(
                  "Ex.: Sem skill foi melhor no geral, mas com skill validou melhor os casos de borda",
                )}
              />
            </label>
            <div className="row-actions tester-verdict-actions">
              <button
                type="button"
                className="primary"
                onClick={() => void run(() => decide("approved"))}
              >
                <Check size={14} />
                {tr("Aprovar na biblioteca")}
              </button>
              <button
                type="button"
                className={`quiet ${extractOpen ? "toggled" : ""}`}
                onClick={() => setExtractOpen((o) => !o)}
              >
                <Scissors size={14} />
                {tr("Extrair trecho parcial")}
              </button>
              <button
                type="button"
                className="quiet danger"
                onClick={() => void run(() => decide("rejected"))}
              >
                <Archive size={14} />
                {tr("Recusar e arquivar")}
              </button>
            </div>

            {extractOpen && (
              <div className="tester-extract-box">
                <p className="help">
                  {tr(
                    "Descreva exatamente qual detalhe ficou melhor no lado com skill. A IA terceira cria uma mini-skill enxuta (< 45 linhas) só com isso, salva em Em teste para você confirmar em um re-teste.",
                  )}
                </p>
                <div className="field-row">
                  <input
                    value={extractFocus}
                    onChange={(e) => setExtractFocus(e.target.value)}
                    placeholder={tr(
                      "Ex.: A checklist de contraste e hierarquia tipográfica, sem o resto do template",
                    )}
                  />
                  <button
                    type="button"
                    className="quiet compact"
                    disabled={
                      extracting ||
                      !extractFocus.trim() ||
                      !proposerInfo?.selected
                    }
                    onClick={() => void run(generateExtract)}
                  >
                    {extracting ? (
                      <LoaderCircle size={13} className="spin" />
                    ) : (
                      <Sparkles size={13} />
                    )}
                    {extracting
                      ? tr("Extraindo…")
                      : tr("Gerar mini-skill")}
                  </button>
                </div>

                {(draftContent || draftName) && (
                  <div className="tester-extract-draft">
                    <div className="skill-modal-row">
                      <label>
                        {tr("Nome da mini-skill")}
                        <input
                          value={draftName}
                          onChange={(e) => setDraftName(e.target.value)}
                        />
                      </label>
                      <label>
                        {tr("Descrição curta")}
                        <input
                          value={draftDesc}
                          onChange={(e) => setDraftDesc(e.target.value)}
                        />
                      </label>
                    </div>
                    <label>
                      SKILL.md ({draftContent.split(/\r?\n/).length}L)
                      <textarea
                        className="skill-content-editor"
                        value={draftContent}
                        onChange={(e) => setDraftContent(e.target.value)}
                      />
                    </label>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        checked={archiveOriginal}
                        onChange={(e) => setArchiveOriginal(e.target.checked)}
                      />
                      {tr("Arquivar a skill original após extrair este trecho")}
                    </label>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="primary compact"
                        disabled={!draftName.trim() || !draftContent.trim()}
                        onClick={() =>
                          void run(() =>
                            decide("extracted", {
                              name: draftName,
                              description: draftDesc,
                              content: draftContent,
                              archiveOriginal,
                            }),
                          )
                        }
                      >
                        <Check size={13} />
                        {tr("Salvar mini-skill em Em teste")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
