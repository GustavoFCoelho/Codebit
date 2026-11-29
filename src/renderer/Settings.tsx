import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Code2,
  FileJson,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Layers,
  MessagesSquare,
  Monitor,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type {
  ImageAssociation,
  ImageModel,
  MarkdownAssociation,
  McpConfig,
  Settings,
  SkillInfo,
  Snapshot,
  Task,
  Workflow,
  ImageProviderId,
} from "../shared/types";
import {
  agentIds,
  agentNames,
  defaultGuidelines,
  defaultDeleteGuard,
} from "../shared/types";
import { api, hasDesktopShell } from "./api";
import { Switch } from "./parts";
import { ReviewerForm } from "./Reviewer";
import { uiLocale, setLanguage, tr } from "./i18n";
import { defaultLanguage, languages, type Language } from "../shared/i18n";
import { SocialSettings } from "./Social";
import { SecretsSettings } from "./Secrets";
import { AgentApiKey } from "./AgentApiKey";
import { GoogleKey } from "./GoogleKey";
import { VeniceKey } from "./VeniceKey";
import { LocalModelsSettings } from "./LocalModels";
import { SkillsManager } from "./SkillsManager";
// Settings sections, in the order of the side navigation. The ids stay in
// Portuguese; the names follow the interface language.
const sections = () => [
  {
    id: "Agentes",
    icon: Bot,
    name: tr("Agentes"),
    title: tr("Agentes e modelos"),
    description: hasDesktopShell()
      ? tr("Use os CLIs instalados neste computador.")
      : tr("Gerencie os CLIs e modelos disponíveis no host conectado."),
  },
  {
    id: "Comportamento",
    icon: SlidersHorizontal,
    name: tr("Comportamento"),
    title: tr("Comportamento dos agentes"),
    description: tr("Como as tarefas começam e são revisadas."),
  },
  {
    id: "Imagens",
    icon: ImageIcon,
    name: tr("Imagens"),
    title: tr("Geração de imagens"),
    description: tr("Conecte seus modelos em nuvem e seus workflows locais."),
  },
  {
    id: "Skills",
    icon: Layers,
    name: "Skills",
    title: "Skills",
    description: tr("Skills locais que os agentes podem usar nas tarefas."),
  },
  {
    id: "MCP",
    icon: Plug,
    name: "MCP",
    title: tr("Conexões MCP"),
    description: tr("Servidores de ferramentas oferecidos aos agentes."),
  },
  {
    id: "Secrets",
    icon: KeyRound,
    name: "Secrets",
    title: "Secrets",
    description: tr(
      "Chaves de API e outros valores que todas as sessões dos agentes recebem.",
    ),
  },
  {
    id: "Redes sociais",
    icon: Share2,
    name: tr("Redes sociais"),
    title: tr("Redes sociais"),
    description: tr(
      "Instagram, perfil pessoal do LinkedIn e Patreon de cada projeto, com aprovação antes de publicar.",
    ),
  },
  {
    id: "Aplicativo",
    icon: Monitor,
    name: tr("Aplicativo"),
    title: tr("Aplicativo"),
    description: tr(
      "Idioma, notificações, atualizações e modo código do Codebit.",
    ),
  },
  {
    id: "Projetos",
    icon: FolderOpen,
    name: tr("Projetos"),
    title: tr("Projetos"),
    description: tr("Escolha quais projetos aparecem na tela principal."),
  },
];
// A setting with its name and explanation on the left, the control on the right.
function SettingRow({
  title,
  help,
  children,
}: {
  title: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <strong>{title}</strong>
        {help && <small>{help}</small>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
export function SettingsView({
  snapshot,
  extensionsOnly,
  task,
  refresh,
  run,
  invokeSkill,
  onOpenMarkdown,
  onOpenImage,
  onTestSkill,
}: {
  snapshot?: Snapshot;
  extensionsOnly: boolean;
  task?: Task;
  refresh: () => Promise<void>;
  run: any;
  invokeSkill: (name: string, path: string) => void;
  onOpenMarkdown?: (path: string) => Promise<void>;
  onOpenImage?: (path: string) => Promise<void>;
  onTestSkill?: (skillId: string) => void;
}) {
  const [tab, setTab] = useState(extensionsOnly ? "Skills" : "Agentes");
  const navRef = useRef<HTMLElement>(null);
  const [navScroll, setNavScroll] = useState({ left: false, right: false });
  const [settings, setSettings] = useState<Settings>();
  const [mdAssoc, setMdAssoc] = useState<MarkdownAssociation>();
  const [imgAssoc, setImgAssoc] = useState<ImageAssociation>();
  const [key, setKey] = useState("");
  const [deepseekKey, setDeepseekKey] = useState("");
  const [imageModels, setImageModels] = useState<ImageModel[]>([]);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const [extensionData, setExtensionData] = useState<{
    skills: SkillInfo[];
    nativeMcp: any[];
  }>({ skills: [], nativeMcp: [] });
  const [filter, setFilter] = useState("");
  const [mcpDraft, setMcpDraft] = useState("");
  const [workflow, setWorkflow] = useState<Workflow>();
  const [bindings, setBindings] = useState("");
  useEffect(() => {
    setSettings(snapshot?.settings);
  }, [JSON.stringify(snapshot?.settings)]);
  useEffect(() => {
    setTab(extensionsOnly ? "Skills" : "Agentes");
  }, [extensionsOnly]);
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const sync = () => {
      setNavScroll({
        left: el.scrollLeft > 4,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
      });
    };
    const active = el.querySelector<HTMLButtonElement>("button.selected");
    active?.scrollIntoView({ inline: "center", block: "nearest" });
    sync();
    const raf = requestAnimationFrame(sync);
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, [tab, !!settings]);
  useEffect(() => {
    if (tab === "Skills" || tab === "MCP")
      void run(async () =>
        setExtensionData(await api("extensions", { taskId: task?.id })),
      );
    if (tab === "Aplicativo")
      void run(async () => {
        const [md, img] = await Promise.all([
          api<MarkdownAssociation>("markdown.association"),
          api<ImageAssociation>("image.association"),
        ]);
        setMdAssoc(md);
        setImgAssoc(img);
      });
  }, [tab, task?.id]);
  if (!settings || !snapshot)
    return (
      <div className="settings-page">
        <p>{tr("Carregando configurações…")}</p>
      </div>
    );
  const deletes = settings.deleteGuard ?? defaultDeleteGuard;
  async function save(value: Settings) {
    await api("settings.save", value);
    setNotice(tr("Configurações salvas."));
    await refresh();
  }
  async function checkImages(provider: ImageProviderId) {
    setChecking(true);
    try {
      // An explicit check reads the provider itself, never a saved list.
      setImageModels(await api("images.models", { provider, fresh: true }));
    } finally {
      setChecking(false);
    }
  }
  const list = sections();
  const section = list.find((s) => s.id === tab) ?? list[0];
  return (
    <div className="settings-page">
      <div
        className={`settings-nav-wrap ${navScroll.left ? "can-left" : ""} ${navScroll.right ? "can-right" : ""}`}
      >
        {navScroll.left && (
          <button
            type="button"
            className="settings-nav-scroll left"
            aria-label={tr("Seções anteriores")}
            onClick={() =>
              navRef.current?.scrollBy({ left: -140, behavior: "smooth" })
            }
          >
            <ChevronLeft size={14} />
          </button>
        )}
        <nav
          ref={navRef}
          className="settings-nav"
          aria-label={tr("Seções das configurações")}
        >
          {list.map((s) => (
            <button
              key={s.id}
              className={tab === s.id ? "selected" : ""}
              aria-current={tab === s.id ? "page" : undefined}
              onClick={() => {
                setTab(s.id);
                setNotice("");
              }}
            >
              <s.icon size={16} />
              {s.name}
            </button>
          ))}
        </nav>
        {navScroll.right && (
          <button
            type="button"
            className="settings-nav-scroll right"
            aria-label={tr("Mais seções")}
            onClick={() =>
              navRef.current?.scrollBy({ left: 140, behavior: "smooth" })
            }
          >
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      <div className="settings-content">
        <div className="settings-heading">
          <div>
            <h2>{section.title}</h2>
            <p>{section.description}</p>
          </div>
          {tab === "Agentes" && (
            <button
              className="quiet"
              onClick={() =>
                void run(async () => {
                  setChecking(true);
                  try {
                    await api("detect");
                  } finally {
                    setChecking(false);
                  }
                })
              }
            >
              <RefreshCw size={16} className={checking ? "spin" : ""} />
              {tr("Verificar novamente")}
            </button>
          )}
        </div>
        {notice && (
          <div className="notice" role="status">
            <Check size={15} />
            {notice}
            <button
              className="icon"
              aria-label={tr("Fechar aviso")}
              onClick={() => setNotice("")}
            >
              <X size={14} />
            </button>
          </div>
        )}
        {tab === "Agentes" && (
          <div className="settings-grid">
            <section>
              {snapshot.agents.map((a) => (
                <div className="provider-card" key={a.id}>
                  <div className="provider-top">
                    <div className={`provider-monogram ${a.id}`}>
                      {a.id === "codex" ? (
                        <Code2 size={30} />
                      ) : (
                        agentNames[a.id][0]
                      )}
                    </div>
                    <div className="provider-identity">
                      <h3>{a.name}</h3>
                      <span>
                        {a.selected
                          ? tr("Versão {version}", {
                              version: a.selected.version,
                            })
                          : tr("Instalação não encontrada")}
                      </span>
                      <code title={a.selected?.path}>
                        {a.selected?.path ||
                          tr("Selecione o executável instalado")}
                      </code>
                    </div>
                    <div className="provider-actions">
                      <button
                        className="quiet compact"
                        onClick={() =>
                          void run(() =>
                            api("settings.cliPath", { agent: a.id }),
                          )
                        }
                      >
                        <FolderOpen size={14} />
                        {tr("Selecionar caminho")}
                      </button>
                      <button
                        className="quiet compact"
                        disabled={!a.selected}
                        onClick={() =>
                          void run(() => api("auth", { agent: a.id }))
                        }
                      >
                        <KeyRound size={14} />
                        {tr("Verificar acesso")}
                      </button>
                    </div>
                  </div>
                  <div className="provider-status">
                    <div>
                      <small>{tr("Instalação")}</small>
                      <span className={a.selected ? "green" : "muted"}>
                        {a.selected ? (
                          <Check size={15} />
                        ) : (
                          <CircleAlert size={15} />
                        )}{" "}
                        {a.selected ? tr("Detectado") : tr("Não encontrado")}
                      </span>
                    </div>
                    <div>
                      <small>{tr("Acesso")}</small>
                      <span
                        className={a.auth === "ready" ? "green" : "amber-text"}
                      >
                        {a.auth === "ready" ? (
                          <Check size={15} />
                        ) : (
                          <CircleAlert size={15} />
                        )}{" "}
                        {a.auth === "ready"
                          ? tr("Configurado")
                          : a.auth === "unknown"
                            ? tr("Verificar login")
                            : a.auth === "missing"
                              ? tr("Login necessário")
                              : tr("Verificar configuração")}
                      </span>
                    </div>
                    <div>
                      <small>{tr("Modelos disponíveis")}</small>
                      <span>
                        {a.catalogStatus === "loading"
                          ? a.id === "deepseek" || a.id === "venice"
                            ? tr("Consultando a API…")
                            : tr("Consultando o CLI…")
                          : a.models.length
                            ? tr("{count} disponíveis", {
                                count: a.models.length,
                              })
                            : a.catalogStatus === "error"
                              ? tr("Catálogo indisponível")
                              : tr("Aguardando descoberta")}
                      </span>
                    </div>
                  </div>
                  {a.authMessage && <p className="help">{a.authMessage}</p>}
                  {a.catalogError && <p className="help">{a.catalogError}</p>}
                  {(a.id === "codex" ||
                    a.id === "claude" ||
                    a.id === "antigravity") && (
                    <AgentApiKey agent={a.id} snapshot={snapshot} run={run} />
                  )}
                  {a.id === "local" && <LocalModelsSettings />}
                  {a.id === "venice" && (
                    <>
                      <VeniceKey snapshot={snapshot} run={run} />
                      <p className="help">
                        O agente Venice é o Codex CLI desta máquina com os
                        modelos de texto da Venice, pela API Responses dela; a
                        lista traz só os modelos com ferramentas. Os modelos
                        openai-* passam direto à OpenAI e são os mais
                        compatíveis com o Codex; nos demais, a Venice acrescenta
                        o próprio prompt de sistema.
                      </p>
                    </>
                  )}
                  {a.id === "deepseek" && (
                    <div className="settings-card">
                      <label>
                        {tr("Chave de API DeepSeek")}
                        <input
                          type="password"
                          autoComplete="new-password"
                          aria-label={tr("Chave de API DeepSeek")}
                          value={deepseekKey}
                          placeholder={
                            snapshot.secrets.some(
                              (s) => s.name === "DEEPSEEK_API_KEY",
                            )
                              ? tr("Chave salva; preencha para substituir")
                              : "DEEPSEEK_API_KEY"
                          }
                          onChange={(e) => setDeepseekKey(e.target.value)}
                        />
                      </label>
                      <p className="help">
                        {tr(
                          "A chave fica cifrada em Secrets. Os modelos, o contexto e os níveis de esforço são consultados na API oficial; o uso é cobrado pelo consumo.",
                        )}
                      </p>
                      <button
                        className="quiet"
                        disabled={!deepseekKey.trim()}
                        onClick={() =>
                          void run(async () => {
                            const existing = snapshot.secrets.find(
                              (s) => s.name === "DEEPSEEK_API_KEY",
                            );
                            await api("secrets.save", {
                              id: existing?.id,
                              name: "DEEPSEEK_API_KEY",
                              value: deepseekKey.trim(),
                              description: "API oficial DeepSeek",
                            });
                            setDeepseekKey("");
                            await api("auth", { agent: "deepseek" });
                          })
                        }
                      >
                        {tr("Salvar chave e consultar modelos")}
                      </button>
                      <p className="help">
                        {tr(
                          "O agente usa o DeepSeek Harness (dsh). Planejar permite ferramentas nativas de leitura; demais ferramentas ficam bloqueadas. Instalação:",
                        )}{" "}
                        <code>npm install -g @deepseek-ai/dsh</code>{" "}
                        {tr("(Node 22.19 ou mais recente).")}
                      </p>
                    </div>
                  )}
                  {a.installations.length > 1 && (
                    <label className="installation-choice">
                      {tr("Instalação selecionada")}
                      <select
                        value={a.selected?.path}
                        onChange={(e) =>
                          void run(async () => {
                            await save({
                              ...settings,
                              cliPaths: {
                                ...settings.cliPaths,
                                [a.id]: e.target.value,
                              },
                            });
                            await api("detect");
                          })
                        }
                      >
                        {a.installations.map((i) => (
                          <option key={i.path} value={i.path}>
                            {i.path} · {i.version}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              ))}
              <div className="settings-card">
                <div className="card-head">
                  <h3>{tr("Modelo padrão por agente")}</h3>
                  <p className="help">
                    {tr(
                      "Deixe vazio para usar o padrão do CLI. Identificadores informados manualmente serão verificados pelo agente ao iniciar uma tarefa.",
                    )}
                  </p>
                </div>
                <div className="form-grid three">
                  {agentIds.map((a) => (
                    <label key={a}>
                      {agentNames[a]}
                      <input
                        aria-label={tr("Modelo padrão {agent}", { agent: a })}
                        value={settings.defaultModels[a]}
                        placeholder={tr("Padrão do CLI")}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            defaultModels: {
                              ...settings.defaultModels,
                              [a]: e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <div className="row-actions">
                  <button
                    className="quiet"
                    onClick={() => void run(() => save(settings))}
                  >
                    {tr("Salvar padrões")}
                  </button>
                </div>
              </div>
            </section>
            <aside className="settings-inspector">
              <h3>{tr("Um fluxo, sete agentes")}</h3>
              <div className="capability-list">
                {[
                  tr("Conversa em streaming"),
                  tr("Retomar tarefas"),
                  tr("Aprovações na conversa"),
                  tr("Skills locais"),
                  tr("Ferramentas MCP"),
                ].map((c) => (
                  <div key={c}>
                    <Check size={15} />
                    {c}
                  </div>
                ))}
              </div>
              <div className="divider" />
              <h3>{tr("Credenciais no CLI")}</h3>
              <p>{tr("O login continua sendo gerenciado pelo agente.")}</p>
              <p className="help">{tr("Se necessário, execute no terminal:")}</p>
              <code className="command">codex login</code>
              <code className="command">claude auth login</code>
              <code className="command">devin auth login</code>
              <code className="command">agy</code>
              <p className="help">
                {tr(
                  "No agy, entre com a sua conta Google. DeepSeek e Venice usam chave de API; Local usa servidor compatível na máquina.",
                )}
              </p>
              <div className="divider" />
              <p className="help">
                {tr(
                  "Uma instalação detectada ainda pode exigir login ou atualização. O Codebit informa falhas de protocolo sem substituir o agente.",
                )}
              </p>
            </aside>
          </div>
        )}
        {tab === "Comportamento" && (
          <section className="settings-stack">
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Diretrizes para os agentes")}</h3>
                <p className="help">
                  {tr(
                    "Enviadas a todos os agentes no início de cada tarefa. Tarefas já abertas recebem as novas diretrizes na próxima sessão.",
                  )}
                </p>
              </div>
              <textarea
                className="guidelines"
                aria-label={tr("Diretrizes para os agentes")}
                value={settings.guidelines ?? ""}
                placeholder={tr("Nenhuma diretriz")}
                onChange={(e) =>
                  setSettings({ ...settings, guidelines: e.target.value })
                }
              />
              <div className="row-actions">
                <button
                  className="quiet"
                  onClick={() => void run(() => save(settings))}
                >
                  {tr("Salvar diretrizes")}
                </button>
                <button
                  className="quiet"
                  disabled={settings.guidelines === defaultGuidelines}
                  onClick={() =>
                    setSettings({ ...settings, guidelines: defaultGuidelines })
                  }
                >
                  {tr("Restaurar padrão")}
                </button>
              </div>
            </div>
            <div className="settings-card">
              <SettingRow
                title={tr("Modo das novas tarefas")}
                help={tr(
                  "Cada tarefa pode trocar de modo depois, abaixo da conversa. Em Bypass, o agente executa comandos e altera arquivos sem pedir permissão.",
                )}
              >
                <div
                  className="mode-toggle settings-mode"
                  role="group"
                  aria-label={tr("Modo das novas tarefas")}
                >
                  {(
                    [
                      ["plan", tr("Planejar")],
                      ["execute", tr("Executar")],
                      ["bypass", "Bypass"],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      className={`${mode === "bypass" ? "bypass" : ""} ${(settings.defaultMode ?? "bypass") === mode ? "selected" : ""}`}
                      aria-pressed={(settings.defaultMode ?? "bypass") === mode}
                      onClick={() =>
                        void run(() => save({ ...settings, defaultMode: mode }))
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </SettingRow>
            </div>
            <div className="settings-card">
              <div className="card-head"><h3>Revisor padrão</h3><p className="help">Usado nas conversas sem configuração própria de Revisor.</p></div>
              <ReviewerForm value={settings.defaultReviewer ?? { enabled: false, agent: "codex", model: "", effort: "" }} agents={snapshot.agents} onChange={defaultReviewer => void run(() => save({ ...settings, defaultReviewer }))} />
            </div>
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Confirmação antes de apagar")}</h3>
                <p className="help">
                  {tr(
                    "Antes de um comando que apaga arquivos ou descarta alterações do Git, o Codebit confere o que ele alcança. Só pergunta quando o comando apaga arquivos que já existiam antes da conversa começar, ou pode alcançá-los, e quando descarta alterações não salvas no Git. O que o agente criou durante a conversa, temporários e caches saem sem perguntar. No Claude Code e no Antigravity isso vale em qualquer modo, inclusive Bypass. No Codex e no Devin, o alcance aparece nos pedidos de aprovação do modo Executar; no Bypass deles não há como interceptar.",
                  )}
                </p>
              </div>
              <Switch
                checked={deletes.enabled}
                onChange={(enabled) =>
                  void run(() =>
                    save({ ...settings, deleteGuard: { enabled } }),
                  )
                }
              >
                {tr(
                  "Pedir confirmação antes de apagar arquivos que já existiam",
                )}
              </Switch>
            </div>
          </section>
        )}
        {tab === "Secrets" && snapshot && (
          <SecretsSettings snapshot={snapshot} run={run} />
        )}
        {tab === "Redes sociais" && (
          <SocialSettings snapshot={snapshot} task={task} run={run} />
        )}
        {tab === "Aplicativo" && (
          <section className="settings-stack">
            <div className="settings-card">
              <SettingRow
                title={tr("Idioma")}
                help={tr(
                  "Idioma dos menus e da interface. As partes ainda sem tradução continuam em português.",
                )}
              >
                <select
                  aria-label={tr("Idioma")}
                  value={settings.language ?? defaultLanguage}
                  onChange={(e) => {
                    const language = e.target.value as Language;
                    setLanguage(language);
                    void run(() => save({ ...settings, language }));
                  }}
                >
                  {languages.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </SettingRow>
            </div>
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Notificações")}</h3>
                <p className="help">
                  {tr(
                    "Só com o Codebit em segundo plano. Clicar na notificação abre a tarefa.",
                  )}
                </p>
              </div>
              <Switch
                checked={settings.notifications !== false}
                onChange={(notifications) =>
                  void run(() => save({ ...settings, notifications }))
                }
              >
                {tr(
                  "Notificar no Windows quando uma tarefa terminar, falhar ou precisar de você",
                )}
              </Switch>
            </div>
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Atualizações do Codebit")}</h3>
                <p className="help">
                  {tr(
                    "O Codebit procura na pasta abaixo versões Codebit-X.Y.Z-Windows.exe acompanhadas do arquivo .sha256 correspondente. Por padrão, é a pasta de onde ele foi aberto. Ao clicar em Atualizar, ele espera as tarefas terminarem, abre a versão nova e fecha esta; as conversas continuam na mesma sessão dos agentes.",
                  )}
                </p>
              </div>
              <div className="property">
                <span>{tr("Versão em uso")}</span>
                <strong>v{snapshot.update?.current}</strong>
              </div>
              <div className="property">
                <span>{tr("Versão nova")}</span>
                <strong>
                  {snapshot.update?.available
                    ? `v${snapshot.update.available.version}`
                    : tr("Nenhuma")}
                </strong>
              </div>
              <div className="property">
                <span>{tr("Pasta")}</span>
                <code className="update-folder" title={snapshot.update?.folder}>
                  {snapshot.update?.folder ?? tr("Não definida")}
                </code>
              </div>
              {snapshot.update?.error && (
                <p className="help amber-text">{snapshot.update.error}</p>
              )}
              <div className="row-actions">
                <button
                  className="quiet"
                  onClick={() => void run(() => api("settings.updateFolder"))}
                >
                  <FolderOpen size={14} />
                  {tr("Escolher pasta")}
                </button>
                <button
                  className="quiet"
                  onClick={() => void run(() => api("update.check"))}
                >
                  <RefreshCw size={14} />
                  {tr("Verificar agora")}
                </button>
              </div>
            </div>
            {snapshot.source && (
              <div className="settings-card">
                <div className="card-head">
                  <h3>{tr("Modo código")}</h3>
                  <p className="help">
                    {tr(
                      "Mudanças em src/ são preparadas sozinhas. A interface nova aplica ao recarregar a janela; mudanças no núcleo pedem reinício, que espera as tarefas terminarem.",
                    )}
                  </p>
                </div>
                <div className="property">
                  <span>{tr("Rodando da pasta")}</span>
                  <code className="update-folder">{snapshot.source.root}</code>
                </div>
                <div className="property">
                  <span>{tr("Último preparo")}</span>
                  <strong>
                    {snapshot.source.building
                      ? tr("Preparando…")
                      : snapshot.source.builtAt
                        ? new Date(snapshot.source.builtAt).toLocaleString(
                            uiLocale(),
                          )
                        : tr("Nenhum desde que abriu")}
                  </strong>
                </div>
                {snapshot.source.error && (
                  <pre className="source-error">{snapshot.source.error}</pre>
                )}
                <div className="row-actions">
                  <button
                    className="quiet"
                    disabled={snapshot.source.building}
                    onClick={() => void run(() => api("source.build"))}
                  >
                    <RefreshCw size={14} />
                    {tr("Preparar agora")}
                  </button>
                </div>
              </div>
            )}
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Arquivos Markdown (.md)")}</h3>
                <p className="help">
                  {tr(
                    "Links .md no chat e na aba Arquivos já abrem renderizados no Codebit. Você também pode abrir qualquer .md pelo computador ou associar a extensão no Windows.",
                  )}
                </p>
              </div>
              {mdAssoc?.supported && (
                <div className="property">
                  <span>{tr("Associação no Windows")}</span>
                  <strong>
                    {mdAssoc.associated
                      ? tr("Registrada para o Codebit")
                      : tr("Não configurada")}
                  </strong>
                </div>
              )}
              <div className="row-actions">
                {onOpenMarkdown && (
                  <button
                    className="quiet"
                    onClick={() =>
                      void run(async () => {
                        const chosen = await api<string | null>("markdown.pick");
                        if (chosen) await onOpenMarkdown(chosen);
                      })
                    }
                  >
                    <FileText size={14} />
                    {tr("Abrir arquivo .md…")}
                  </button>
                )}
                {mdAssoc?.supported && (
                  mdAssoc.associated ? (
                    <button
                      className="quiet"
                      onClick={() =>
                        void run(async () => {
                          setMdAssoc(
                            await api<MarkdownAssociation>("markdown.unassociate"),
                          );
                          setNotice(tr("Associação de .md removida."));
                        })
                      }
                    >
                      {tr("Remover associação")}
                    </button>
                  ) : (
                    <button
                      className="primary"
                      onClick={() =>
                        void run(async () => {
                          setMdAssoc(
                            await api<MarkdownAssociation>("markdown.associate"),
                          );
                          setNotice(
                            tr(
                              "Codebit registrado para arquivos .md. Se o Windows ainda abrir outro aplicativo, clique com o botão direito em um .md e escolha Abrir com → Codebit → Sempre.",
                            ),
                          );
                        })
                      }
                    >
                      {tr("Abrir .md no Codebit por padrão")}
                    </button>
                  )
                )}
              </div>
            </div>
            <div className="settings-card">
              <div className="card-head">
                <h3>{tr("Imagens (.png, .jpg, .webp, .gif…)")}</h3>
                <p className="help">
                  {tr(
                    "Links, anexos e arquivos de imagem já abrem no visualizador integrado do Codebit (com zoom, rotação, fundo transparente e navegação na pasta). Você também pode abrir qualquer imagem do computador ou associar as extensões no Windows.",
                  )}
                </p>
              </div>
              {imgAssoc?.supported && (
                <div className="property">
                  <span>{tr("Associação no Windows")}</span>
                  <strong>
                    {imgAssoc.associated
                      ? tr("Registrada para o Codebit")
                      : tr("Não configurada")}
                  </strong>
                </div>
              )}
              <div className="row-actions">
                {onOpenImage && (
                  <button
                    className="quiet"
                    onClick={() =>
                      void run(async () => {
                        const chosen = await api<string | null>("image.pick");
                        if (chosen) await onOpenImage(chosen);
                      })
                    }
                  >
                    <ImageIcon size={14} />
                    {tr("Abrir imagem…")}
                  </button>
                )}
                {imgAssoc?.supported && (
                  imgAssoc.associated ? (
                    <button
                      className="quiet"
                      onClick={() =>
                        void run(async () => {
                          setImgAssoc(
                            await api<ImageAssociation>("image.unassociate"),
                          );
                          setNotice(tr("Associação de imagens removida."));
                        })
                      }
                    >
                      {tr("Remover associação")}
                    </button>
                  ) : (
                    <button
                      className="primary"
                      onClick={() =>
                        void run(async () => {
                          setImgAssoc(
                            await api<ImageAssociation>("image.associate"),
                          );
                          setNotice(
                            tr(
                              "Codebit registrado para imagens. Se o Windows ainda abrir outro aplicativo, clique com o botão direito em uma imagem e escolha Abrir com → Codebit → Sempre.",
                            ),
                          );
                        })
                      }
                    >
                      {tr("Abrir imagens no Codebit por padrão")}
                    </button>
                  )
                )}
              </div>
            </div>
          </section>
        )}
        {tab === "Projetos" && (
          <section className="settings-stack">
            <div className="settings-card">
              {!snapshot.projects.length ? (
                <p className="quiet">{tr("Nenhum projeto cadastrado.")}</p>
              ) : snapshot.projects.map((project) => (
                <SettingRow
                  key={project.id}
                  title={project.name}
                  help={project.path}
                >
                  <button
                    className="secondary"
                    aria-label={`${project.hidden ? tr("Reexibir") : tr("Ocultar")} ${project.name}`}
                    onClick={() => void run(async () => {
                      await api("project.hide", { id: project.id, hidden: !project.hidden });
                      await refresh();
                    })}
                  >
                    {project.hidden ? tr("Reexibir") : tr("Ocultar")}
                  </button>
                </SettingRow>
              ))}
            </div>
          </section>
        )}
        {tab === "Imagens" && (
          <div className="settings-grid">
            <section>
              {(() => {
                const codex = snapshot.agents.find((a) => a.id === "codex");
                return (
                  <div className="settings-card">
                    <div className="card-title">
                      <div className="provider-monogram codex">
                        <Code2 size={25} />
                      </div>
                      <div>
                        <h3>Codex · Login local</h3>
                        <p>Geração e edição com GPT Image pelo Codex CLI</p>
                      </div>
                      <span
                        className={`badge ${codex?.selected && codex.auth === "ready" ? "success" : ""}`}
                      >
                        {!codex?.selected
                          ? "CLI não encontrado"
                          : codex.auth === "ready"
                            ? "Login configurado"
                            : "Verificar login"}
                      </span>
                    </div>
                    <p className="help">
                      Usa a instalação e o login do Codex detectados em Agentes,
                      sem chave da API. O Codex escolhe o modelo de imagem, e o
                      uso conta nos limites da sua assinatura.
                    </p>
                    <div className="button-row">
                      <button
                        className="quiet"
                        disabled={!codex?.selected || checking}
                        onClick={() => void run(() => checkImages("codex"))}
                      >
                        <RefreshCw size={14} />
                        Verificar acesso
                      </button>
                    </div>
                  </div>
                );
              })()}
              <div className="settings-card">
                <div className="card-title">
                  <div className="provider-monogram codex">
                    <Code2 size={25} />
                  </div>
                  <div>
                    <h3>OpenAI</h3>
                    <p>Geração e edição com GPT Image</p>
                  </div>
                  <span
                    className={`badge ${snapshot.settings.hasOpenAIKey ? "success" : ""}`}
                  >
                    {snapshot.settings.hasOpenAIKey
                      ? "Chave configurada"
                      : "Configuração pendente"}
                  </span>
                </div>
                <label>
                  Chave da API
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      snapshot.settings.hasOpenAIKey
                        ? "Digite para substituir a chave"
                        : "Sua chave da API OpenAI"
                    }
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
                <p className="help">
                  Armazenada com a proteção do Windows. A cobrança de imagens
                  usa sua conta da API, separada do login do Codex.
                </p>
                <div className="button-row">
                  <button
                    className="primary"
                    disabled={!key.trim()}
                    onClick={() =>
                      void run(async () => {
                        await api("settings.key", { key });
                        setKey("");
                        setNotice("Chave salva com proteção do Windows.");
                        await refresh();
                      })
                    }
                  >
                    Salvar chave
                  </button>
                  <button
                    className="quiet"
                    disabled={!snapshot.settings.hasOpenAIKey || checking}
                    onClick={() => void run(() => checkImages("openai"))}
                  >
                    Consultar modelos
                  </button>
                  {snapshot.settings.hasOpenAIKey && (
                    <button
                      className="text-button"
                      onClick={() =>
                        void run(async () => {
                          await api("settings.key", { key: "" });
                          await refresh();
                        })
                      }
                    >
                      Remover chave salva
                    </button>
                  )}
                </div>
              </div>
              <div className="settings-card">
                <div className="card-title">
                  <div className="provider-monogram">G</div>
                  <div>
                    <h3>Google</h3>
                    <p>Geração e edição com Gemini Image (Nano Banana) e Imagen 4</p>
                  </div>
                  <span
                    className={`badge ${snapshot.secrets.some((s) => s.name === "GEMINI_API_KEY") ? "success" : ""}`}
                  >
                    {snapshot.secrets.some((s) => s.name === "GEMINI_API_KEY")
                      ? "Chave configurada"
                      : "Configuração pendente"}
                  </span>
                </div>
                <GoogleKey
                  snapshot={snapshot}
                  run={run}
                  onSaved={() => checkImages("google")}
                />
                <p className="help">
                  Os modelos Gemini Image geram e editam imagens com uma ou
                  várias referências anexadas (nos modelos Gemini 3+, Qualidade
                  define 1K, 2K ou 4K). Os modelos Imagen 4 são dedicados à
                  geração texto para imagem.
                </p>
                <div className="button-row">
                  <button
                    className="quiet"
                    disabled={checking}
                    onClick={() => void run(() => checkImages("google"))}
                  >
                    Consultar modelos
                  </button>
                </div>
              </div>
              <div className="settings-card">
                <div className="card-title">
                  <div className="provider-monogram venice">V</div>
                  <div>
                    <h3>Venice</h3>
                    <p>Geração e edição com os modelos de imagem da Venice</p>
                  </div>
                  <span
                    className={`badge ${snapshot.secrets.some((s) => s.name === "VENICE_API_KEY") ? "success" : ""}`}
                  >
                    {snapshot.secrets.some((s) => s.name === "VENICE_API_KEY")
                      ? "Chave configurada"
                      : "Configuração pendente"}
                  </span>
                </div>
                <VeniceKey
                  snapshot={snapshot}
                  run={run}
                  onSaved={() => checkImages("venice")}
                />
                <Switch
                  checked={settings.veniceSafeMode !== false}
                  onChange={(veniceSafeMode) =>
                    void run(() => save({ ...settings, veniceSafeMode }))
                  }
                >
                  Modo seguro: a Venice borra imagens de conteúdo adulto
                </Switch>
                <p className="help">
                  Cada modelo tem as próprias proporções, resoluções e
                  qualidades; o Codebit ajusta o formato pedido ao mais próximo
                  que o modelo oferece. Para editar, ele usa o modelo de edição
                  escolhido ou a versão de edição do modelo de geração. Com várias
                  imagens de referência, usa a edição múltipla.
                </p>
                <div className="button-row">
                  <button
                    className="quiet"
                    disabled={checking}
                    onClick={() => void run(() => checkImages("venice"))}
                  >
                    Consultar modelos
                  </button>
                </div>
              </div>
              <div className="settings-card">
                <div className="card-title">
                  <div className="provider-monogram">
                    <Layers size={25} />
                  </div>
                  <div>
                    <h3>ComfyUI</h3>
                    <p>Modelos e workflows na sua máquina</p>
                  </div>
                </div>
                <label>
                  Endereço do servidor
                  <input
                    value={settings.comfyUrl}
                    onChange={(e) =>
                      setSettings({ ...settings, comfyUrl: e.target.value })
                    }
                  />
                </label>
                <label>
                  Pasta do ComfyUI
                  <input
                    value={settings.comfyPath ?? ""}
                    placeholder="Ex.: D:\AI\ComfyUI"
                    onChange={(e) =>
                      setSettings({ ...settings, comfyPath: e.target.value })
                    }
                  />
                </label>
                <div className="button-row">
                  <button
                    className="quiet"
                    onClick={() => void run(() => save(settings))}
                  >
                    Salvar endereço
                  </button>
                  <button
                    className="quiet"
                    disabled={checking}
                    onClick={() =>
                      void run(async () => {
                        await save(settings);
                        await checkImages("comfyui");
                      })
                    }
                  >
                    <RefreshCw size={14} />
                    Verificar conexão
                  </button>
                </div>
                <p className="help">
                  Inclui presets SDXL e FLUX.1 GGUF. Com a pasta configurada, o
                  Codebit liga o servidor sozinho quando uma imagem é pedida e
                  o desliga ao fim da tarefa; sem ela, o ComfyUI precisa estar
                  em execução.
                </p>
                <div className="divider" />
                <h3>Workflows personalizados</h3>
                {settings.workflows.map((w) => (
                  <div className="extension-row" key={w.id}>
                    <FileJson size={18} />
                    <div>
                      <strong>{w.name}</strong>
                      <small>{w.kind === "edit" ? "Edição" : "Geração"}</small>
                    </div>
                    <button
                      className="icon"
                      title="Editar mapeamento"
                      onClick={() => {
                        setWorkflow(w);
                        setBindings(JSON.stringify(w.bindings, null, 2));
                      }}
                    >
                      <ChevronRight size={17} />
                    </button>
                    <button
                      className="icon"
                      title="Remover workflow"
                      onClick={() =>
                        void run(() =>
                          save({
                            ...settings,
                            workflows: settings.workflows.filter(
                              (x) => x.id !== w.id,
                            ),
                          }),
                        )
                      }
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
                <button
                  className="quiet"
                  onClick={() =>
                    void run(async () => {
                      const w = await api<Workflow | null>("workflow.import");
                      if (w) {
                        setWorkflow(w);
                        setBindings(JSON.stringify(w.bindings, null, 2));
                      }
                    })
                  }
                >
                  <Plus size={16} />
                  Importar workflow API
                </button>
              </div>
            </section>
            <aside className="settings-inspector">
              <h3>Modelos encontrados</h3>
              {checking ? (
                <p>Consultando o provedor…</p>
              ) : imageModels.length ? (
                imageModels.map((m) => (
                  <div className="model-result" key={m.id + "|" + m.workflow}>
                    <span className={m.available ? "green" : "amber-text"}>
                      {m.available ? (
                        <Check size={15} />
                      ) : (
                        <CircleAlert size={15} />
                      )}
                    </span>
                    <div>
                      <strong>{m.name}</strong>
                      <small>
                        {m.reason ||
                          "Listado pelo provedor; a execução depende de acesso e recursos disponíveis."}
                      </small>
                    </div>
                  </div>
                ))
              ) : (
                <p>Consulte um provedor para ver os modelos disponíveis.</p>
              )}
            </aside>
          </div>
        )}
        {tab === "Skills" && (
          <SkillsManager
            skills={snapshot.skills ?? []}
            cliSkills={extensionData.skills}
            projects={snapshot.projects}
            run={run}
            onOpenMarkdown={onOpenMarkdown}
            onTestSkill={onTestSkill}
            setNotice={setNotice}
          />
        )}
        {tab === "MCP" && (
          <section>
            <div className="section-heading">
              <div>
                <h3>Conexões do Codebit</h3>
                <p className="help">
                  Servidores adicionais são aplicados à próxima execução. As
                  configurações globais dos CLIs são preservadas.
                </p>
              </div>
              <button
                className="quiet"
                onClick={() =>
                  setMcpDraft(
                    JSON.stringify(
                      {
                        id: crypto.randomUUID(),
                        name: "meu-servidor",
                        agent: "both",
                        enabled: true,
                        transport: "stdio",
                        command: "",
                        args: [],
                      },
                      null,
                      2,
                    ),
                  )
                }
              >
                <Plus size={16} />
                Adicionar conexão
              </button>
            </div>
            <div className="extension-row">
              <Layers size={20} />
              <div>
                <strong>codebit_images</strong>
                <small>
                  Geração e edição de imagens · conexão interna por tarefa
                </small>
              </div>
              <span className="badge success">Integrado</span>
            </div>
            <div className="extension-row">
              <Layers size={20} />
              <div>
                <strong>codebit_skills</strong>
                <small>
                  Skills gerenciadas pelo Codebit sob demanda · oferecida apenas
                  nas tarefas com skills habilitadas
                </small>
              </div>
              <span className="badge success">Integrado</span>
            </div>
            <div className="extension-row">
              <Layers size={20} />
              <div>
                <strong>codebit_orchestrator</strong>
                <small>
                  Orquestração de sub-sessões reais na barra lateral · oferecida
                  apenas nas conversas com Modo Orquestrador ativado
                </small>
              </div>
              <span className="badge success">Integrado</span>
            </div>
            <div className="extension-row">
              <Share2 size={19} />
              <div>
                <strong>codebit_social</strong>
                <small>
                  Instagram, LinkedIn e Patreon · oferecida nas tarefas de projetos com
                  redes conectadas; cada post espera a sua aprovação
                </small>
              </div>
              <span className="badge success">Integrado</span>
            </div>
            <div className="extension-row">
              <MessagesSquare size={19} />
              <div>
                <strong>codebit_discord</strong>
                <small>
                  Gerenciamento de servidores do Discord · oferecida nas tarefas
                  de projetos com bot conectado; ações destrutivas esperam a sua
                  aprovação
                </small>
              </div>
              <span className="badge success">Integrado</span>
            </div>
            {settings.mcp.map((m) => (
              <div className="extension-row" key={m.id}>
                <Layers size={19} />
                <div>
                  <strong>{m.name}</strong>
                  <small>
                    {m.agent} · {m.transport} ·{" "}
                    {m.enabled ? "Ativo" : "Desativado"}
                  </small>
                </div>
                <button
                  className="quiet compact"
                  onClick={() => setMcpDraft(JSON.stringify(m, null, 2))}
                >
                  Editar
                </button>
                <button
                  className="icon"
                  title="Remover conexão"
                  onClick={() =>
                    void run(() =>
                      save({
                        ...settings,
                        mcp: settings.mcp.filter((x) => x.id !== m.id),
                      }),
                    )
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <h3 className="subheading">Configurações nativas detectadas</h3>
            {extensionData.nativeMcp.map((m, i) => (
              <div className="extension-row" key={i}>
                <Layers size={18} />
                <div>
                  <strong>
                    {m.name}
                    <span className="badge">{m.agent}</span>
                  </strong>
                  <small>{m.source}</small>
                </div>
                <span className="help">Gerenciado pelo CLI</span>
              </div>
            ))}
            {!extensionData.nativeMcp.length && (
              <p className="help">
                Nenhum servidor encontrado nos arquivos de configuração
                consultados.
              </p>
            )}
          </section>
        )}
      </div>
      {mcpDraft && (
        <div className="modal-backdrop">
          <div className="modal wide">
            <div className="modal-header">
              <h2>Conexão MCP</h2>
              <button className="icon" onClick={() => setMcpDraft("")}>
                <X size={18} />
              </button>
            </div>
            <p className="help">
              Configure command e args para stdio; url para HTTP (o Devin aceita
              apenas stdio). Agente: codex, claude, devin, antigravity,
              deepseek, venice ou both (todos). No campo env, use{" "}
              {'"TOKEN": "${MINHA_VARIAVEL}"'} para ler uma variável do ambiente
              sem salvar seu segredo.
            </p>
            <textarea
              className="json-editor"
              value={mcpDraft}
              onChange={(e) => setMcpDraft(e.target.value)}
              spellCheck={false}
            />
            <div className="modal-actions">
              <button className="quiet" onClick={() => setMcpDraft("")}>
                Cancelar
              </button>
              <button
                className="primary"
                onClick={() =>
                  void run(async () => {
                    const value: McpConfig = JSON.parse(mcpDraft);
                    await save({
                      ...settings,
                      mcp: [
                        ...settings.mcp.filter((m) => m.id !== value.id),
                        value,
                      ],
                    });
                    setMcpDraft("");
                  })
                }
              >
                Salvar conexão
              </button>
            </div>
          </div>
        </div>
      )}
      {workflow && (
        <div className="modal-backdrop">
          <div className="modal wide">
            <div className="modal-header">
              <h2>Mapear workflow</h2>
              <button className="icon" onClick={() => setWorkflow(undefined)}>
                <X size={18} />
              </button>
            </div>
            <label>
              Nome
              <input
                value={workflow.name}
                onChange={(e) =>
                  setWorkflow({ ...workflow, name: e.target.value })
                }
              />
            </label>
            <label>
              Operação
              <select
                value={workflow.kind}
                onChange={(e) =>
                  setWorkflow({ ...workflow, kind: e.target.value as any })
                }
              >
                <option value="generate">Geração</option>
                <option value="edit">Edição com imagem</option>
              </select>
            </label>
            <p className="help">
              Associe prompt, model, seed, width, height e image aos campos do
              grafo. Exemplo: "prompt": "6.inputs.text". Mantenha apenas os
              campos usados pelo workflow.
            </p>
            <textarea
              className="json-editor"
              value={bindings}
              onChange={(e) => setBindings(e.target.value)}
              spellCheck={false}
            />
            <details>
              <summary>Nós disponíveis</summary>
              <pre>
                {Object.entries(workflow.graph)
                  .map(
                    ([id, n]) =>
                      `${id}: ${n.class_type} — ${Object.keys(n.inputs || {}).join(", ")}`,
                  )
                  .join("\n")}
              </pre>
            </details>
            <div className="modal-actions">
              <button className="quiet" onClick={() => setWorkflow(undefined)}>
                Cancelar
              </button>
              <button
                className="primary"
                onClick={() =>
                  void run(async () => {
                    const value = {
                      ...workflow,
                      bindings: JSON.parse(bindings),
                    };
                    await save({
                      ...settings,
                      workflows: [
                        ...settings.workflows.filter((w) => w.id !== value.id),
                        value,
                      ],
                    });
                    setWorkflow(undefined);
                  })
                }
              >
                Salvar workflow
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
