import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  agentIds,
  agentNames,
  type AgentId,
  type AgentInfo,
  type Task,
  type Settings,
} from "../shared/types";
import {
  reviewerFor,
  type ReviewRun,
  type ReviewerOptions,
} from "../shared/reviewer";
import { api } from "./api";
import { Switch } from "./parts";
import { markdownUrl } from "./mentions";

export function ReviewerForm({
  value,
  agents,
  disabled,
  onChange,
}: {
  value: ReviewerOptions;
  agents: AgentInfo[];
  disabled?: boolean;
  onChange: (value: ReviewerOptions) => void;
}) {
  const models = agents.find((a) => a.id === value.agent)?.models ?? [];
  const model = models.find((m) => m.id === value.model);
  const patch = (p: Partial<ReviewerOptions>) => onChange({ ...value, ...p });
  return (
    <div className="reviewer-form">
      <Switch
        checked={value.enabled}
        disabled={disabled}
        onChange={(enabled) => patch({ enabled })}
      >
        Revisar ao concluir a execução
      </Switch>
      <p className="help">
        Uma revisão independente, em modo de leitura, depois de cada entrega
        que alterou arquivos. O
        resultado aparece no parecer.
      </p>
      <div className="reviewer-fields">
        <label>
          Agente
          <select
            aria-label="Agente do Revisor"
            value={value.agent}
            disabled={disabled}
            onChange={(e) =>
              patch({ agent: e.target.value as AgentId, model: "", effort: "" })
            }
          >
            {agentIds.map((id) => (
              <option
                key={id}
                value={id}
                disabled={!agents.find((a) => a.id === id)?.selected}
              >
                {agentNames[id]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Modelo
          <select
            aria-label="Modelo do Revisor"
            value={value.model}
            disabled={disabled}
            onChange={(e) => patch({ model: e.target.value, effort: "" })}
          >
            <option value="">Padrão do CLI</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            {value.model && !model && (
              <option value={value.model}>{value.model} · salvo</option>
            )}
          </select>
        </label>
        {!!model?.efforts?.length && (
          <label>
            Esforço
            <select
              aria-label="Esforço do Revisor"
              value={value.effort}
              disabled={disabled}
              onChange={(e) => patch({ effort: e.target.value })}
            >
              <option value="">Padrão do modelo</option>
              {model.efforts.map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label>
        Critérios adicionais
        <textarea
          key={value.agent + ":" + (value.enabled ? "on" : "off")}
          aria-label="Critérios adicionais da revisão"
          defaultValue={value.instructions ?? ""}
          disabled={disabled}
          maxLength={8000}
          placeholder="Ex.: verificar regressões, testes e atendimento ao pedido."
          onBlur={(e) => {
            if (e.target.value !== (value.instructions ?? ""))
              patch({ instructions: e.target.value });
          }}
        />
      </label>
      <p className="help">
        A revisão automática ocorre fora do modo Planejar. Para revisar uma
        proposta ou repetir a avaliação, use Revisar entrega na aba Revisor.
      </p>
    </div>
  );
}
export function ReviewerControl({
  task,
  agents,
  settings,
  disabled,
  onChange,
  onShow,
}: {
  task: Task;
  agents: AgentInfo[];
  settings?: Settings;
  disabled?: boolean;
  onChange: (value: ReviewerOptions) => void;
  onShow: () => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [task.id]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const value = reviewerFor(
    task,
    settings,
    agents.filter((a) => a.selected).map((a) => a.id),
  );
  return (
    <div className="chip-wrap" ref={container}>
      <button
        className={`chip compactable ${value.enabled ? "on" : ""}`}
        aria-label="Configurar Revisor"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="Revisor"
      >
        <ShieldCheck size={15} />
        <span className="truncate">Revisor</span>
      </button>
      {open && (
        <div
          className="popover reviewer-popover"
          role="dialog"
          aria-label="Revisor"
        >
          <h3>Revisor</h3>
          <ReviewerForm
            value={value}
            agents={agents}
            disabled={disabled}
            onChange={onChange}
          />
          <button
            className="quiet compact"
            onClick={() => {
              setOpen(false);
              onShow();
            }}
          >
            Ver pareceres
          </button>
        </div>
      )}
    </div>
  );
}
export function ReviewerPanel({
  task,
  run,
}: {
  task: Task;
  run: (action: () => Promise<unknown>) => unknown;
}) {
  const [history, setHistory] = useState<ReviewRun[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setHistory([]);
    setError("");
    api<ReviewRun[]>("review.list", { id: task.id })
      .then((rows) => {
        if (live) setHistory(rows);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [task.id, task.review?.id, task.review?.endedAt]);
  useEffect(() => setSelected(""), [task.id]);
  const rows = history.map((r) => (r.id === task.review?.id ? task.review : r));
  if (task.review && !rows.some((r) => r.id === task.review!.id))
    rows.push(task.review);
  const current =
    rows.find((r) => r.id === selected) ?? task.review ?? rows.at(-1);
  const active =
    ["running", "waiting", "queued"].includes(task.status) || !!task.background;
  const status = {
    running: "Revisando",
    completed: "Parecer concluído",
    failed: "Revisão falhou",
    interrupted: "Revisão interrompida",
  };
  return (
    <div className="reviewer-panel">
      <div className="row-actions">
        <strong>Revisor</strong>
        <button
          className="quiet compact"
          disabled={active}
          onClick={() => void run(() => api("review.start", { id: task.id }))}
        >
          Revisar entrega
        </button>
      </div>
      <p className="help">
        Validação independente da entrega. Os achados ficam neste parecer e na
        conversa; as correções podem ser pedidas ao agente principal.
      </p>
      {rows.length > 0 && (
        <label>
          Parecer
          <select
            aria-label="Histórico de pareceres"
            value={current?.id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {[...rows].reverse().map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.startedAt).toLocaleString("pt-BR")} ·{" "}
                {status[r.status]}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p className="notice">{error}</p>}
      {current ? (
        <>
          <strong role="status">{status[current.status]}</strong>
          <small>
            {agentNames[current.config.agent]} ·{" "}
            {current.config.model || "padrão"}
          </small>
          {current.error && <p className="notice">{current.error}</p>}
          <div className="markdown reviewer-report">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={markdownUrl}
            >
              {current.text || "Aguardando o parecer do Revisor."}
            </ReactMarkdown>
          </div>
        </>
      ) : (
        <p>
          Nenhum parecer ainda. Configure o Revisor abaixo da mensagem ou clique
          em Revisar entrega após concluir uma tarefa.
        </p>
      )}
    </div>
  );
}
