import { useMemo, useState } from "react";
import {
  Archive,
  Check,
  ChevronDown,
  Code2,
  FileText,
  FlaskConical,
  FolderOpen,
  Globe,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import type {
  ManagedSkill,
  ManagedSkillStatus,
  Project,
  SkillInfo,
  Task,
} from "../shared/types";
import { api } from "./api";
import { tr, useLanguage } from "./i18n";

const statusLabel = (status: ManagedSkillStatus) =>
  status === "library"
    ? tr("Biblioteca")
    : status === "testing"
      ? tr("Em teste")
      : tr("Arquivada");

export function resolveActiveSkills(
  task: Pick<Task, "projectId" | "skillIds">,
  skills: ManagedSkill[],
) {
  if (task.skillIds !== undefined) {
    const wanted = new Set(task.skillIds);
    return skills.filter((s) => wanted.has(s.id));
  }
  return skills.filter(
    (s) =>
      s.status === "library" &&
      (s.global || (!!task.projectId && s.projectIds.includes(task.projectId))),
  );
}

export function SkillsManager({
  skills,
  cliSkills,
  projects,
  run,
  onOpenMarkdown,
  onTestSkill,
  setNotice,
}: {
  skills: ManagedSkill[];
  cliSkills: SkillInfo[];
  projects: Project[];
  run: any;
  onOpenMarkdown?: (path: string) => Promise<void>;
  onTestSkill?: (skillId: string) => void;
  setNotice: (msg: string) => void;
}) {
  useLanguage();
  const [statusFilter, setStatusFilter] = useState<ManagedSkillStatus | "all">(
    "library",
  );
  const [groupFilter, setGroupFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [scopeProjectId, setScopeProjectId] = useState(projects[0]?.id ?? "");
  const [confirmDelete, setConfirmDelete] = useState<string>("");
  const [modal, setModal] = useState<
    | { mode: "create" }
    | { mode: "edit"; skill: ManagedSkill; content: string }
    | null
  >(null);

  const counts = useMemo(() => {
    const c = { library: 0, testing: 0, archived: 0, all: skills.length };
    for (const s of skills) c[s.status]++;
    return c;
  }, [skills]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const s of skills) set.add(s.group);
    return [...set].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [skills]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((s) => {
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (groupFilter !== "all" && s.group !== groupFilter) return false;
      if (
        q &&
        !`${s.name} ${s.id} ${s.description} ${s.group} ${s.note ?? ""}`
          .toLowerCase()
          .includes(q)
      )
        return false;
      return true;
    });
  }, [skills, statusFilter, groupFilter, search]);

  const groupLibraryCount = useMemo(
    () =>
      groupFilter === "all"
        ? 0
        : skills.filter(
            (s) => s.group === groupFilter && s.status === "library",
          ).length,
    [skills, groupFilter],
  );

  async function openEdit(skill: ManagedSkill) {
    const full = await api<{ content: string }>("skills.read", {
      id: skill.id,
    });
    setModal({ mode: "edit", skill, content: full.content });
  }

  async function toggleProject(skill: ManagedSkill, projectId: string) {
    const has = skill.projectIds.includes(projectId);
    const projectIds = has
      ? skill.projectIds.filter((p) => p !== projectId)
      : [...skill.projectIds, projectId];
    await api("skills.update", { id: skill.id, patch: { projectIds } });
  }

  return (
    <section className="skills-manager">
      <div className="section-heading skills-head">
        <div>
          <h3>{tr("Cofre de Skills do Codebit")}</h3>
          <p className="help">
            {tr(
              "Skills ficam centralizadas no Codebit e são entregues sob demanda via MCP codebit_skills em todos os agentes, apenas nos projetos e tarefas onde você habilitar.",
            )}
          </p>
        </div>
        <div className="row-actions skills-top-actions">
          <button
            className="primary compact"
            onClick={() => setModal({ mode: "create" })}
          >
            <Plus size={14} />
            {tr("Nova skill")}
          </button>
          <button
            className="quiet compact"
            onClick={() =>
              void run(async () => {
                const imported = await api<ManagedSkill[]>(
                  "skills.importFolder",
                  { status: "testing" },
                );
                if (imported.length) {
                  setStatusFilter("testing");
                  setNotice(
                    imported.length === 1
                      ? tr("1 skill importada para Em teste.")
                      : tr("{count} skills importadas para Em teste.", {
                          count: imported.length,
                        }),
                  );
                }
              })
            }
          >
            <Upload size={14} />
            {tr("Importar pasta…")}
          </button>
          <button
            className="quiet icon"
            title={tr("Sincronizar pasta do cofre")}
            aria-label={tr("Sincronizar pasta do cofre")}
            onClick={() =>
              void run(async () => {
                await api("skills.sync");
                setNotice(tr("Cofre de skills sincronizado."));
              })
            }
          >
            <RefreshCw size={15} />
          </button>
          <button
            className="quiet icon"
            title={tr("Abrir pasta do cofre")}
            aria-label={tr("Abrir pasta do cofre")}
            onClick={() => void run(() => api("skills.openFolder"))}
          >
            <FolderOpen size={15} />
          </button>
        </div>
      </div>

      <div className="skills-controls">
        <div className="mode-toggle" role="tablist" aria-label={tr("Status das skills")}>
          {(
            [
              ["library", `${tr("Biblioteca")} (${counts.library})`],
              ["testing", `${tr("Em teste")} (${counts.testing})`],
              ["archived", `${tr("Arquivadas")} (${counts.archived})`],
              ["all", `${tr("Todas")} (${counts.all})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={statusFilter === id}
              className={statusFilter === id ? "selected" : ""}
              onClick={() => setStatusFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="skills-filters">
          <select
            aria-label={tr("Filtrar por grupo")}
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
          >
            <option value="all">{tr("Todos os grupos")}</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <label className="search inline">
            <Search size={15} />
            <input
              placeholder={tr("Filtrar skills…")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
      </div>

      {groupFilter !== "all" && groupLibraryCount > 0 && (
        <div className="skills-group-bar">
          <span>
            <strong>{groupFilter}</strong> ·{" "}
            {groupLibraryCount === 1
              ? tr("1 skill na biblioteca")
              : tr("{count} skills na biblioteca", { count: groupLibraryCount })}
          </span>
          {projects.length > 0 && (
            <div className="skills-group-actions">
              <select
                aria-label={tr("Projeto para o grupo")}
                value={scopeProjectId || projects[0]?.id || ""}
                onChange={(e) => setScopeProjectId(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                className="quiet compact"
                onClick={() =>
                  void run(async () => {
                    const pid = scopeProjectId || projects[0]?.id;
                    if (!pid) return;
                    await api("skills.groupScope", {
                      group: groupFilter,
                      projectId: pid,
                      enabled: true,
                    });
                    setNotice(
                      tr("Grupo {group} ativado no projeto.", {
                        group: groupFilter,
                      }),
                    );
                  })
                }
              >
                {tr("Ativar no projeto")}
              </button>
              <button
                className="quiet compact"
                onClick={() =>
                  void run(async () => {
                    const pid = scopeProjectId || projects[0]?.id;
                    if (!pid) return;
                    await api("skills.groupScope", {
                      group: groupFilter,
                      projectId: pid,
                      enabled: false,
                    });
                    setNotice(
                      tr("Grupo {group} desativado no projeto.", {
                        group: groupFilter,
                      }),
                    );
                  })
                }
              >
                {tr("Desativar no projeto")}
              </button>
            </div>
          )}
        </div>
      )}

      {!visible.length && (
        <div className="empty-card">
          {skills.length
            ? tr("Nenhuma skill corresponde aos filtros atuais.")
            : tr(
                "Nenhuma skill no cofre do Codebit ainda. Crie uma nova ou importe uma pasta contendo SKILL.md.",
              )}
        </div>
      )}

      {visible.map((s) => {
        const heavy = s.tokens > 2500;
        const availableProjects = projects.filter(
          (p) => !s.projectIds.includes(p.id),
        );
        return (
          <div className="skill-card" key={s.id}>
            <div className="skill-card-main">
              <div className="skill-card-head">
                <Layers size={16} className="skill-card-icon" />
                <strong>{s.name}</strong>
                <span className="badge">{s.group}</span>
                {s.status !== "library" && (
                  <span
                    className={`badge ${s.status === "testing" ? "skill-testing" : ""}`}
                  >
                    {statusLabel(s.status)}
                  </span>
                )}
                {s.hasScripts && (
                  <span
                    className="badge success"
                    title={tr("Contém scripts locais executáveis")}
                  >
                    <Code2 size={11} />
                    scripts
                  </span>
                )}
                <span
                  className={`skill-metric ${heavy ? "heavy" : ""}`}
                  title={
                    heavy
                      ? tr(
                          "Skill longa: acima de ~2.500 tokens pode reduzir foco em modelos de fronteira.",
                        )
                      : tr("{lines} linhas · ~{tokens} tokens estimados", {
                          lines: s.lines,
                          tokens: s.tokens,
                        })
                  }
                >
                  {heavy && <TriangleAlert size={11} />}~{s.tokens}t · {s.lines}L
                </span>
              </div>
              <p className="skill-card-desc">
                {s.description || tr("Sem descrição no cabeçalho do SKILL.md.")}
              </p>
              {s.note && <small className="skill-card-note">{s.note}</small>}

              {s.status === "library" && (
                <div className="skill-scope-row">
                  <button
                    type="button"
                    className={`skill-scope-pill ${s.global ? "active" : ""}`}
                    title={tr(
                      "Quando ligado, esta skill fica disponível automaticamente em todas as conversas.",
                    )}
                    onClick={() =>
                      void run(() =>
                        api("skills.update", {
                          id: s.id,
                          patch: { global: !s.global },
                        }),
                      )
                    }
                  >
                    <Globe size={11} />
                    {tr("Global")}
                  </button>
                  {s.projectIds.map((pid) => {
                    const p = projects.find((x) => x.id === pid);
                    if (!p) return null;
                    return (
                      <button
                        key={pid}
                        type="button"
                        className="skill-scope-pill active"
                        title={tr("Remover do projeto {name}", { name: p.name })}
                        onClick={() => void run(() => toggleProject(s, pid))}
                      >
                        {p.name}
                        <X size={11} />
                      </button>
                    );
                  })}
                  {availableProjects.length > 0 && (
                    <select
                      className="skill-project-add"
                      aria-label={tr("Vincular skill a um projeto")}
                      value=""
                      onChange={(e) => {
                        if (e.target.value)
                          void run(() => toggleProject(s, e.target.value));
                      }}
                    >
                      <option value="">+ {tr("Projeto…")}</option>
                      {availableProjects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>

            <div className="skill-card-actions">
              {onTestSkill && (
                <button
                  className="quiet compact"
                  title={tr("Abrir no Skill Tester para comparar Sem skill vs. Com skill")}
                  onClick={() => onTestSkill(s.id)}
                >
                  <FlaskConical size={13} />
                  {tr("Testar A/B")}
                </button>
              )}
              {onOpenMarkdown && (
                <button
                  className="quiet compact"
                  onClick={() => void run(() => onOpenMarkdown(s.path))}
                >
                  <FileText size={13} />
                  {tr("Ver .md")}
                </button>
              )}
              <button
                className="icon"
                title={tr("Editar skill")}
                aria-label={tr("Editar skill")}
                onClick={() => void run(() => openEdit(s))}
              >
                <Pencil size={14} />
              </button>
              {s.status !== "library" && (
                <button
                  className="icon"
                  title={tr("Aprovar na biblioteca")}
                  aria-label={tr("Aprovar na biblioteca")}
                  onClick={() =>
                    void run(() =>
                      api("skills.update", {
                        id: s.id,
                        patch: { status: "library" },
                      }),
                    )
                  }
                >
                  <Check size={14} />
                </button>
              )}
              {s.status !== "testing" && (
                <button
                  className="icon"
                  title={tr("Mover para Em teste")}
                  aria-label={tr("Mover para Em teste")}
                  onClick={() =>
                    void run(() =>
                      api("skills.update", {
                        id: s.id,
                        patch: { status: "testing", global: false },
                      }),
                    )
                  }
                >
                  <FlaskConical size={14} />
                </button>
              )}
              {s.status !== "archived" && (
                <button
                  className="icon"
                  title={tr("Arquivar skill")}
                  aria-label={tr("Arquivar skill")}
                  onClick={() =>
                    void run(() =>
                      api("skills.update", {
                        id: s.id,
                        patch: { status: "archived", global: false },
                      }),
                    )
                  }
                >
                  <Archive size={14} />
                </button>
              )}
              <button
                className={`icon ${confirmDelete === s.id ? "danger-icon" : ""}`}
                title={
                  confirmDelete === s.id
                    ? tr("Clique novamente para excluir permanentemente")
                    : tr("Excluir skill do cofre")
                }
                aria-label={tr("Excluir skill do cofre")}
                onClick={() => {
                  if (confirmDelete !== s.id) {
                    setConfirmDelete(s.id);
                    return;
                  }
                  setConfirmDelete("");
                  void run(() => api("skills.delete", { id: s.id }));
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        );
      })}

      {cliSkills.length > 0 && (
        <details className="cli-skills-details">
          <summary>
            {tr("Skills detectadas em projetos ou CLIs ({count})", {
              count: cliSkills.length,
            })}
          </summary>
          <p className="help">
            {tr(
              "Encontradas nas pastas nativas dos CLIs ou na pasta do projeto atual. Você pode copiá-las para o cofre do Codebit.",
            )}
          </p>
          {cliSkills.map((s) => (
            <div className="skill-row" key={s.agent + s.path}>
              <Layers size={18} />
              <div>
                <strong>
                  {s.name}
                  <span className="badge">{s.agent}</span>
                  <span className="badge">{s.source}</span>
                </strong>
                <p>{s.description || tr("Skill local")}</p>
                <code>{s.path}</code>
              </div>
              <div className="row-actions">
                {onOpenMarkdown && (
                  <button
                    className="quiet compact"
                    onClick={() => void run(() => onOpenMarkdown(s.path))}
                  >
                    <FileText size={13} />
                    {tr("Ver .md")}
                  </button>
                )}
                <button
                  className="quiet compact"
                  onClick={() =>
                    void run(async () => {
                      await api("skills.importPath", {
                        path: s.path,
                        status: "library",
                      });
                      setNotice(
                        tr("Skill “{name}” importada para o Codebit.", {
                          name: s.name,
                        }),
                      );
                    })
                  }
                >
                  <Upload size={13} />
                  {tr("Importar para o Codebit")}
                </button>
              </div>
            </div>
          ))}
        </details>
      )}

      {modal && (
        <SkillEditorModal
          modal={modal}
          groups={groups}
          run={run}
          onClose={() => setModal(null)}
          onSaved={(msg) => {
            setModal(null);
            setNotice(msg);
          }}
        />
      )}
    </section>
  );
}

function SkillEditorModal({
  modal,
  groups,
  run,
  onClose,
  onSaved,
}: {
  modal:
    | { mode: "create" }
    | { mode: "edit"; skill: ManagedSkill; content: string };
  groups: string[];
  run: any;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  useLanguage();
  const isEdit = modal.mode === "edit";
  const [name, setName] = useState(isEdit ? modal.skill.name : "");
  const [description, setDescription] = useState(
    isEdit ? modal.skill.description : "",
  );
  const [group, setGroup] = useState(isEdit ? modal.skill.group : "Geral");
  const [status, setStatus] = useState<ManagedSkillStatus>(
    isEdit ? modal.skill.status : "testing",
  );
  const [note, setNote] = useState(isEdit ? (modal.skill.note ?? "") : "");
  const [content, setContent] = useState(
    isEdit
      ? modal.content
      : "",
  );

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        className="modal wide"
        role="dialog"
        aria-label={isEdit ? tr("Editar skill") : tr("Nova skill")}
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            if (isEdit) {
              await api("skills.update", {
                id: modal.skill.id,
                patch: { group, status, note, content },
              });
              onSaved(tr("Skill atualizada."));
            } else {
              await api("skills.create", {
                name,
                description,
                group,
                status,
                note,
                body: content,
              });
              onSaved(tr("Skill criada no cofre."));
            }
          });
        }}
      >
        <div className="modal-header">
          <h2>{isEdit ? `${tr("Editar skill")} · ${modal.skill.id}` : tr("Nova skill")}</h2>
          <button type="button" className="icon" onClick={onClose}>
            <X size={19} />
          </button>
        </div>

        {!isEdit && (
          <>
            <label>
              {tr("Nome")}
              <input
                autoFocus
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="ex.: game-concept-bible"
              />
            </label>
            <label>
              {tr("Descrição curta (1 linha — usada no índice sob demanda)")}
              <input
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr("Quando o agente deve ler esta skill?")}
              />
            </label>
          </>
        )}

        <div className="skill-modal-row">
          <label>
            {tr("Grupo")}
            <input
              list="codebit-skill-groups"
              maxLength={80}
              value={group}
              onChange={(e) => setGroup(e.target.value)}
              placeholder="Geral"
            />
            <datalist id="codebit-skill-groups">
              {["Geral", "Dev", "Blender", "Jogos", "LinkedIn", "Vídeo", ...groups].map(
                (g, i, arr) =>
                  arr.indexOf(g) === i ? <option key={g} value={g} /> : null,
              )}
            </datalist>
          </label>
          <label>
            {tr("Status")}
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ManagedSkillStatus)}
            >
              <option value="testing">{tr("Em teste")}</option>
              <option value="library">{tr("Biblioteca")}</option>
              <option value="archived">{tr("Arquivada")}</option>
            </select>
          </label>
        </div>

        <label>
          {tr("Nota (opcional)")}
          <input
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={tr("Ex.: Aprovada para UI; evitar em tarefas de backend")}
          />
        </label>

        <label>
          {isEdit ? "SKILL.md" : tr("Instruções (Markdown)")}
          <textarea
            className="skill-content-editor"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={tr("Regras objetivas, verificações e comandos…")}
          />
        </label>

        <div className="modal-actions">
          <button type="button" className="quiet" onClick={onClose}>
            {tr("Cancelar")}
          </button>
          <button className="primary" type="submit">
            {tr("Salvar")}
          </button>
        </div>
      </form>
    </div>
  );
}

// Composer chip for enabling/disabling Codebit-managed skills per conversation.
export function SkillsControl({
  task,
  skills,
  open,
  disabled,
  onToggle,
  onChange,
  onManage,
}: {
  task: Task;
  skills: ManagedSkill[];
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onChange: (skillIds: string[] | null) => void;
  onManage: () => void;
}) {
  useLanguage();
  const [search, setSearch] = useState("");
  const active = useMemo(
    () => resolveActiveSkills(task, skills),
    [task.projectId, task.skillIds, skills],
  );
  const activeSet = useMemo(() => new Set(active.map((s) => s.id)), [active]);
  const library = useMemo(
    () => skills.filter((s) => s.status === "library" || activeSet.has(s.id)),
    [skills, activeSet],
  );
  const groups = useMemo(() => {
    const map = new Map<string, ManagedSkill[]>();
    for (const s of library) {
      const arr = map.get(s.group) ?? [];
      arr.push(s);
      map.set(s.group, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], "pt-BR"));
  }, [library]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return library;
    return library.filter((s) =>
      `${s.name} ${s.group} ${s.description}`.toLowerCase().includes(q),
    );
  }, [library, search]);

  const custom = task.skillIds !== undefined;

  function setExact(ids: Set<string>) {
    onChange([...ids]);
  }

  function toggleOne(id: string) {
    const next = new Set(activeSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExact(next);
  }

  function toggleGroup(groupSkills: ManagedSkill[]) {
    const allOn = groupSkills.every((s) => activeSet.has(s.id));
    const next = new Set(activeSet);
    for (const s of groupSkills) {
      if (allOn) next.delete(s.id);
      else next.add(s.id);
    }
    setExact(next);
  }

  return (
    <div className="chip-wrap">
      <button
        type="button"
        className={`chip compactable ${open ? "open" : ""} ${active.length ? "on" : ""}`}
        aria-label={tr("Skills do Codebit")}
        aria-expanded={open}
        title={
          active.length
            ? tr("{count} skills ativas nesta conversa", {
                count: active.length,
              })
            : tr("Nenhuma skill ativa nesta conversa")
        }
        onClick={onToggle}
      >
        <Layers size={13} />
        <span className="truncate">
          {active.length ? `Skills · ${active.length}` : "Skills"}
        </span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div
          className="popover skills-popover"
          role="dialog"
          aria-label={tr("Skills do Codebit")}
        >
          <div className="skills-pop-head">
            <strong className="popover-title">{tr("Skills desta conversa")}</strong>
            {custom && (
              <button
                type="button"
                className="text-button"
                disabled={disabled}
                onClick={() => onChange(null)}
              >
                {tr("Usar padrão")}
              </button>
            )}
          </div>

          {!library.length ? (
            <p className="help">
              {tr("Nenhuma skill aprovada na biblioteca ainda.")}
            </p>
          ) : (
            <>
              {groups.length > 0 && (
                <div className="skills-pop-groups">
                  {groups.map(([groupName, groupSkills]) => {
                    const countOn = groupSkills.filter((s) =>
                      activeSet.has(s.id),
                    ).length;
                    return (
                      <button
                        key={groupName}
                        type="button"
                        disabled={disabled}
                        className={`skill-scope-pill ${countOn === groupSkills.length ? "active" : countOn > 0 ? "partial" : ""}`}
                        onClick={() => toggleGroup(groupSkills)}
                      >
                        {groupName} ({countOn}/{groupSkills.length})
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                className="skills-pop-search"
                placeholder={tr("Filtrar skills…")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />

              <div className="skills-pop-list">
                {filtered.map((s) => (
                  <label className="checkbox skill-pop-item" key={s.id}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={activeSet.has(s.id)}
                      onChange={() => toggleOne(s.id)}
                    />
                    <span className="truncate" title={s.description || s.name}>
                      {s.name}
                    </span>
                    <small>{s.group}</small>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="skills-pop-foot">
            <span className="help">
              {disabled
                ? tr("Bloqueado enquanto o agente trabalha.")
                : custom
                  ? tr("Seleção personalizada para esta conversa.")
                  : tr("Herdando skills do projeto e globais.")}
            </span>
            <button type="button" className="text-button" onClick={onManage}>
              {tr("Gerenciar")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
