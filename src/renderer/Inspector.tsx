import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Box,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  File,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, artifactUrl, fileName, fileUrl, onAppEvent } from "./api";
import {
  isImagePath,
  isMarkdownPath,
  isMediaPath,
  isModel3DPath,
  isVideoPath,
  type PathBase,
} from "./mentions";
import { MarkdownDocumentPane, MarkdownRenderer } from "./MarkdownView";
import { tr, useLanguage } from "./i18n";
import type { Artifact, Project, Task } from "../shared/types";
import { agentNames, imageProviderNames } from "../shared/types";
(self as any).MonacoEnvironment = {
  getWorker: (_: string, label: string) =>
    label === "typescript" || label === "javascript"
      ? new TsWorker()
      : label === "json"
        ? new JsonWorker()
        : ["css", "scss", "less"].includes(label)
          ? new CssWorker()
          : ["html", "handlebars", "razor"].includes(label)
            ? new HtmlWorker()
            : new EditorWorker(),
};
loader.config({ monaco });
// Git diffs: colored lines and one fold per file.
monaco.languages.register({ id: "codebit-diff" });
monaco.languages.setMonarchTokensProvider("codebit-diff", {
  tokenizer: {
    root: [
      [/diff --git.*$/, "diff-header"],
      [
        /(index|new file mode|deleted file mode|similarity index|rename from|rename to|old mode|new mode|Binary files).*$/,
        "diff-meta",
      ],
      [/(\+\+\+|---)( .*)?$/, "diff-file"],
      [/@@.*$/, "diff-hunk"],
      [/\+.*$/, "diff-add"],
      [/-.*$/, "diff-del"],
      [/.*$/, ""],
    ],
  },
});
monaco.languages.registerFoldingRangeProvider("codebit-diff", {
  provideFoldingRanges(model) {
    const starts: number[] = [];
    for (let i = 1; i <= model.getLineCount(); i++)
      if (model.getLineContent(i).startsWith("diff --git ")) starts.push(i);
    return starts.map((start, i) => ({
      start,
      end: (starts[i + 1] ?? model.getLineCount() + 1) - 1,
    }));
  },
});
monaco.editor.defineTheme("codebit", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "diff-add", foreground: "8fdcae" },
    { token: "diff-del", foreground: "f0a39b" },
    { token: "diff-hunk", foreground: "8fb4d8" },
    { token: "diff-header", foreground: "e2e7e9", fontStyle: "bold" },
    { token: "diff-file", foreground: "b4bfc7" },
    { token: "diff-meta", foreground: "7e8b96" },
  ],
  colors: {
    "editor.background": "#14191d",
    "editor.foreground": "#d6dddf",
    "editorLineNumber.foreground": "#697780",
    "editor.lineHighlightBackground": "#1b2227",
    "editor.selectionBackground": "#294338",
  },
});
// Files of a git diff with their line counts, in diff order.
function diffFiles(diff: string) {
  const files: {
    path: string;
    line: number;
    added: number;
    removed: number;
  }[] = [];
  diff.split("\n").forEach((text, i) => {
    if (text.startsWith("diff --git ")) {
      files.push({
        path: text.split(" b/").pop() ?? text.slice(11),
        line: i + 1,
        added: 0,
        removed: 0,
      });
      return;
    }
    const file = files.at(-1);
    if (!file) return;
    if (text.startsWith("+") && !text.startsWith("+++")) file.added++;
    else if (text.startsWith("-") && !text.startsWith("---")) file.removed++;
  });
  return files;
}
// "git status --short" lines: the change code and the path.
function statusFiles(status: string) {
  return status
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => ({
      code: line.slice(0, 2).trim(),
      path: line.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, ""),
    }));
}
const statusCodes: Record<string, string> = {
  M: "Modificado",
  A: "Adicionado",
  D: "Removido",
  R: "Renomeado",
  "??": "Novo",
};
// Whole-line backgrounds for added and removed lines.
function decorateDiff(
  editor: monaco.editor.IStandaloneCodeEditor,
  previous?: monaco.editor.IEditorDecorationsCollection,
) {
  previous?.clear();
  const model = editor.getModel();
  if (!model) return undefined;
  const decorations: monaco.editor.IModelDeltaDecoration[] = [];
  for (let i = 1; i <= model.getLineCount(); i++) {
    const text = model.getLineContent(i);
    const className =
      text.startsWith("+") && !text.startsWith("+++")
        ? "diff-line-add"
        : text.startsWith("-") && !text.startsWith("---")
          ? "diff-line-del"
          : text.startsWith("diff --git ")
            ? "diff-line-file"
            : "";
    if (className)
      decorations.push({
        range: new monaco.Range(i, 1, i, 1),
        options: { isWholeLine: true, className },
      });
  }
  return editor.createDecorationsCollection(decorations);
}
import { ReviewerPanel } from "./Reviewer";
import { BrowserPane } from "./BrowserPane";
import { DeliveriesPanel } from "./Deliveries";
export function Inspector({
  task,
  artifacts,
  selectedArtifact,
  setSelectedArtifact,
  openedImage,
  openedFile,
  onFileShown,
  setOpenedImage,
  onOpenPath,
  onOpenMarkdown,
  onOpenImageModal,
  onOpenMediaModal,
  planRequest,
  tab,
  setTab,
  patch,
  run,
  setDraft,
  imageProgress,
  onClose,
  deliveryProject,
}: {
  task: Task;
  artifacts: Artifact[];
  selectedArtifact?: string;
  setSelectedArtifact: (id: string) => void;
  // An image file mentioned in the chat, shown instead of the gallery.
  openedImage?: string;
  // A file of the task folder a chat link asked to show.
  openedFile?: { taskId: string; path: string; at: number };
  // Called once the file is on its way, so a remount does not open it again.
  onFileShown: () => void;
  setOpenedImage: (path?: string) => void;
  onOpenPath?: (path: string) => Promise<void>;
  onOpenMarkdown?: (path: string, base?: PathBase) => Promise<void>;
  onOpenImageModal?: (path: string, base?: PathBase) => Promise<void>;
  onOpenMediaModal?: (path: string, base?: PathBase) => Promise<void>;
  // The plan approval still waiting in the chat, if any.
  planRequest?: string;
  tab: string;
  setTab: (tab: string) => void;
  patch: (p: Partial<Task>) => Promise<void>;
  run: any;
  setDraft: (s: string) => void;
  imageProgress: string;
  onClose?: () => void;
  // The task's project when its folder only receives deliveries.
  deliveryProject?: Project;
}) {
  useLanguage();
  const [diff, setDiff] = useState({
    git: false,
    diff: "",
    status: "",
    truncated: false,
  });
  const [items, setItems] = useState<any[]>([]);
  const [filesTruncated, setFilesTruncated] = useState<{
    truncated: boolean;
    total: number;
  }>({ truncated: false, total: 0 });
  const [loadingFiles, setLoadingFiles] = useState(true);
  const diffEditor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const diffWrapRef = useRef<HTMLDivElement>(null);
  const panelTabsRef = useRef<HTMLDivElement>(null);
  const [tabsScroll, setTabsScroll] = useState({ left: false, right: false });
  const diffDecorations =
    useRef<monaco.editor.IEditorDecorationsCollection>(undefined);
  const [folder, setFolder] = useState("");
  const [opened, setOpened] = useState<{ path: string; text: string }>();
  const [terminalUsed, setTerminalUsed] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [broken, setBroken] = useState(false);
  const image =
    artifacts.find((a) => a.id === selectedArtifact) || artifacts.at(-1);
  async function refreshFiles() {
    setLoadingFiles(true);
    try {
      const res = await api<any>("workspace.files", {
        id: task.id,
        path: folder,
      });
      if (Array.isArray(res)) {
        setItems(res);
        setFilesTruncated({ truncated: false, total: res.length });
      } else {
        setItems(res?.items ?? []);
        setFilesTruncated({
          truncated: !!res?.truncated,
          total: Number(res?.total ?? (res?.items?.length ?? 0)),
        });
      }
    } catch (e) {
      // The folder on screen was removed or renamed: back to the root,
      // without an error on every refresh.
      if (!folder) throw e;
      setFolder("");
    } finally {
      setLoadingFiles(false);
    }
  }
  async function openFile(path: string) {
    setOpened({
      path,
      text: await api("workspace.read", { id: task.id, path }),
    });
  }
  const changed = useMemo(() => {
    const sections = diffFiles(diff.diff);
    return statusFiles(diff.status).map((f) => ({
      ...f,
      section: sections.find(
        (s) => s.path === f.path || s.path.endsWith("/" + f.path),
      ),
    }));
  }, [diff.diff, diff.status]);
  useEffect(() => {
    if (diffEditor.current)
      diffDecorations.current = decorateDiff(
        diffEditor.current,
        diffDecorations.current,
      );
  }, [diff.diff]);
  async function refreshDiff() {
    setDiff(await api("workspace.changes", { id: task.id }));
  }
  useEffect(() => {
    setFolder("");
    setOpened(undefined);
    setTerminalUsed(false);
  }, [task.id]);
  useEffect(() => {
    if (tab === "Alterações") void run(refreshDiff);
    if (tab === "Arquivos") void run(refreshFiles);
    if (tab === "Terminal") setTerminalUsed(true);
  }, [tab, task.id, task.status, folder]);
  useEffect(() => {
    setPrompt(image?.prompt || "");
  }, [image?.id]);
  useEffect(() => setBroken(false), [openedImage]);
  useEffect(() => {
    if (!openedFile || openedFile.taskId !== task.id) return;
    onFileShown();
    void run(() => openFile(openedFile.path));
  }, [openedFile?.at]);
  useEffect(() => {
    const el = panelTabsRef.current;
    if (!el) return;
    const sync = () => {
      setTabsScroll({
        left: el.scrollLeft > 4,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
      });
    };
    const activeBtn = el.querySelector<HTMLButtonElement>("button.selected");
    activeBtn?.scrollIntoView({ inline: "nearest", block: "nearest" });
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, [tab]);
  useEffect(() => {
    if (tab !== "Alterações" || !diff.diff) return;
    const el = diffWrapRef.current;
    if (!el) return;
    const relayout = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        diffEditor.current?.layout({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    };
    const ro = new ResizeObserver(relayout);
    ro.observe(el);
    const raf = requestAnimationFrame(relayout);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [tab, diff.diff]);
  return (
    <aside className="inspector">
      {onClose && (
        <div className="inspector-mobile-head">
          <button
            type="button"
            className="quiet compact inspector-back-btn"
            onClick={onClose}
          >
            <ArrowLeft size={15} />
            {tr("Voltar à conversa")}
          </button>
          <span className="truncate inspector-mobile-title">{task.title}</span>
        </div>
      )}
      <div
        className={`panel-tabs-wrap ${tabsScroll.left ? "can-left" : ""} ${tabsScroll.right ? "can-right" : ""}`}
      >
        {tabsScroll.left && (
          <button
            type="button"
            className="panel-tab-scroll left"
            aria-label={tr("Abas anteriores")}
            onClick={() =>
              panelTabsRef.current?.scrollBy({ left: -140, behavior: "smooth" })
            }
          >
            <ChevronLeft size={14} />
          </button>
        )}
        <div className="panel-tabs" ref={panelTabsRef}>
          {["Entregas", "Alterações", "Arquivos", "Terminal", "Imagens", "Navegador", "Plano", "Revisor"].map((t) =>
            // Deliveries only exist in a project whose folder receives them.
            t === "Entregas" && !deliveryProject ? null : (
              <button
                key={t}
                className={tab === t ? "selected" : ""}
                onClick={() => setTab(t)}
              >
                {tr(t)}
              </button>
            ),
          )}
        </div>
        {tabsScroll.right && (
          <button
            type="button"
            className="panel-tab-scroll right"
            aria-label={tr("Mais abas")}
            onClick={() =>
              panelTabsRef.current?.scrollBy({ left: 140, behavior: "smooth" })
            }
          >
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      {tab === "Entregas" && deliveryProject && (
        <DeliveriesPanel project={deliveryProject} task={task} run={run} />
      )}
      {tab === "Navegador" && <BrowserPane compact run={run} />}
      {tab === "Revisor" && <ReviewerPanel task={task} run={run} />}
      {tab === "Alterações" && (
        <div className="diff-panel">
          <div className="panel-heading">
            <strong>Alterações no projeto</strong>
            <button
              className="icon"
              title="Atualizar alterações"
              onClick={() => void run(refreshDiff)}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          {diff.truncated && (
            <p className="notice" role="status">
              Prévia de alterações reduzida: o diff excede 512 KB ou a lista de
              arquivos excede 128 KB. Use o Git no terminal para consultar todas
              as alterações.
            </p>
          )}
          {!diff.git ? (
            <div className="panel-empty">
              <Folder size={28} />
              <p>Esta pasta não é um repositório Git.</p>
              <small>Explore os arquivos na aba ao lado.</small>
            </div>
          ) : !diff.status ? (
            <div className="panel-empty">
              <File size={28} />
              <p>Nenhuma alteração no momento.</p>
              <small>As mudanças do agente aparecerão aqui.</small>
            </div>
          ) : (
            <>
              <div
                className="changed-files"
                role="list"
                aria-label="Arquivos alterados"
              >
                {changed.map((f) => (
                  <button
                    key={f.path}
                    role="listitem"
                    className="changed-file"
                    title={
                      f.section
                        ? `Ir para ${f.path} no diff`
                        : `Abrir ${f.path}`
                    }
                    onClick={() =>
                      void run(async () => {
                        if (f.section && diffEditor.current) {
                          diffEditor.current.revealLineNearTop(f.section.line);
                          diffEditor.current.setPosition({
                            lineNumber: f.section.line,
                            column: 1,
                          });
                        } else if (isImagePath(f.path) && onOpenImageModal) {
                          await onOpenImageModal(f.path, { id: task.id });
                        } else if (isMediaPath(f.path) && onOpenMediaModal) {
                          await onOpenMediaModal(f.path, { id: task.id });
                        } else {
                          setTab("Arquivos");
                          await openFile(f.path);
                        }
                      })
                    }
                  >
                    <span
                      className={`change-code code-${f.code === "??" ? "new" : f.code.charAt(0)}`}
                      title={
                        statusCodes[f.code] ?? statusCodes[f.code.charAt(0)]
                      }
                    >
                      {f.code === "??" ? "N" : f.code.charAt(0)}
                    </span>
                    <span className="truncate">{f.path}</span>
                    {f.section && (
                      <span className="change-count">
                        <span className="added">+{f.section.added}</span>
                        <span className="removed">−{f.section.removed}</span>
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {diff.diff ? (
                <div className="diff-editor-wrap" ref={diffWrapRef}>
                  <Editor
                    height="100%"
                    width="100%"
                    theme="codebit"
                    language="codebit-diff"
                    value={diff.diff}
                    onMount={(editor) => {
                      diffEditor.current = editor;
                      diffDecorations.current = decorateDiff(editor);
                      const el = diffWrapRef.current;
                      if (el) {
                        const r = el.getBoundingClientRect();
                        if (r.width > 40 && r.height > 40) {
                          editor.layout({
                            width: Math.floor(r.width),
                            height: Math.floor(r.height),
                          });
                        }
                      }
                    }}
                    options={{
                      readOnly: true,
                      automaticLayout: true,
                      minimap: { enabled: false },
                      fontSize: 12,
                      wordWrap: "on",
                      wrappingStrategy: "advanced",
                      wrappingIndent: "indent",
                      lineNumbers: "off",
                      folding: true,
                      showFoldingControls: "always",
                      lineDecorationsWidth: 6,
                      scrollBeyondLastLine: false,
                      padding: { top: 8, bottom: 12 },
                      renderLineHighlight: "none",
                      scrollbar: {
                        horizontal: "auto",
                        horizontalScrollbarSize: 8,
                        verticalScrollbarSize: 8,
                      },
                    }}
                  />
                </div>
              ) : (
                <p className="help padded">
                  Arquivos novos aparecem na lista acima. Abra-os na aba
                  Arquivos para ver seu conteúdo.
                </p>
              )}
            </>
          )}
        </div>
      )}
      {tab === "Arquivos" && (
        <div className="file-panel">
          {opened ? (
            isMarkdownPath(opened.path) ? (
              <MarkdownDocumentPane
                path={opened.path}
                name={fileName(opened.path)}
                text={opened.text}
                base={{ id: task.id }}
                taskId={task.id}
                run={run}
                compact
                onBack={() => setOpened(undefined)}
                backLabel={tr("Voltar aos arquivos")}
                onRefresh={() => openFile(opened.path)}
                onExpand={
                  onOpenMarkdown
                    ? () => void run(() => onOpenMarkdown(opened.path, { id: task.id }))
                    : undefined
                }
                onOpenPath={
                  onOpenPath
                    ? (p) => void run(() => onOpenPath(p))
                    : undefined
                }
                onOpenImage={(p) => {
                  if (onOpenImageModal) {
                    void run(() => onOpenImageModal(p, { id: task.id }));
                  } else {
                    setOpenedImage(p);
                    setTab("Imagens");
                  }
                }}
              />
            ) : (
              <>
                <div className="panel-heading">
                  <button
                    className="icon"
                    title="Voltar aos arquivos"
                    onClick={() => setOpened(undefined)}
                  >
                    <ArrowLeft size={16} />
                  </button>
                  <span className="truncate">{opened.path}</span>
                </div>
                <Editor
                  theme="codebit"
                  path={opened.path}
                  value={opened.text}
                  options={{
                    readOnly: true,
                    automaticLayout: true,
                    minimap: { enabled: false },
                    fontSize: 12,
                    scrollBeyondLastLine: false,
                    wordWrap: "on",
                  }}
                />
              </>
            )
          ) : (
            <>
              <div className="panel-heading">
                <span className="truncate">
                  {folder || "Arquivos do projeto"}
                </span>
                <button
                  className="icon"
                  title="Atualizar arquivos"
                  onClick={() => void run(refreshFiles)}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
              {folder && (
                <button
                  className="file-row"
                  onClick={() =>
                    setFolder(folder.split(/[\\/]/).slice(0, -1).join("/"))
                  }
                >
                  <ArrowLeft size={15} />
                  Pasta anterior
                </button>
              )}
              {items.map((item) => (
                <button
                  className="file-row"
                  key={item.path}
                  onClick={() =>
                    void run(async () => {
                      if (item.directory) setFolder(item.path);
                      else if (isImagePath(item.path) && onOpenImageModal)
                        await onOpenImageModal(item.path, { id: task.id });
                      else if (isMediaPath(item.path) && onOpenMediaModal)
                        await onOpenMediaModal(item.path, { id: task.id });
                      else await openFile(item.path);
                    })
                  }
                >
                  {item.directory ? (
                    <Folder size={16} />
                  ) : isImagePath(item.name) ? (
                    <ImageIcon size={15} />
                  ) : isModel3DPath(item.name) ? (
                    <Box size={15} />
                  ) : isVideoPath(item.name) ? (
                    <Film size={15} />
                  ) : isMarkdownPath(item.name) ? (
                    <FileText size={15} />
                  ) : (
                    <File size={15} />
                  )}
                  <span>{item.name}</span>
                  {item.directory && <ChevronRight size={13} />}
                </button>
              ))}
              {loadingFiles && !items.length ? (
                <p className="help padded" role="status">
                  <LoaderCircle size={13} className="spin" /> Carregando
                  arquivos…
                </p>
              ) : (
                !items.length && (
                  <p className="help padded">Esta pasta está vazia.</p>
                )
              )}
              {filesTruncated.truncated && (
                <p className="help padded" role="status">
                  Exibindo os primeiros {items.length} de {filesTruncated.total}{" "}
                  itens nesta pasta.
                </p>
              )}
            </>
          )}
        </div>
      )}
      {terminalUsed && (
        <div
          className="terminal-panel"
          style={{ display: tab === "Terminal" ? "flex" : "none" }}
        >
          <div className="panel-heading">
            <TerminalIcon size={15} />
            <span>PowerShell</span>
            <button
              className="icon"
              title="Reiniciar terminal"
              onClick={() =>
                void run(async () => {
                  await api("terminal.close", { id: task.id });
                  setTerminalUsed(false);
                  setTimeout(() => setTerminalUsed(true), 100);
                })
              }
            >
              <RefreshCw size={15} />
            </button>
          </div>
          <TerminalPane
            key={task.id}
            task={task}
            visible={tab === "Terminal"}
            run={run}
          />
        </div>
      )}
      {tab === "Plano" && (
        <div className="plan-panel">
          {task.plan ? (
            <>
              <div className="panel-heading">
                <div className="plan-title">
                  <strong title={task.plan.path}>
                    {fileName(task.plan.path)}
                  </strong>
                  <span>
                    {agentNames[task.plan.agent]} ·{" "}
                    {new Date(task.plan.at).toLocaleString("pt-BR", {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </span>
                </div>
              </div>
              <div className="row-actions plan-actions">
                <button
                  className="quiet compact"
                  onClick={() =>
                    void run(() =>
                      onOpenMarkdown
                        ? onOpenMarkdown(task.plan!.path, { id: task.id })
                        : api("file.open", { id: task.id, path: task.plan!.path }),
                    )
                  }
                >
                  <Maximize2 size={13} />
                  {tr("Expandir")}
                </button>
                <button
                  className="quiet compact"
                  title={tr("Abrir no app padrão")}
                  onClick={() =>
                    void run(() =>
                      api("file.open", { id: task.id, path: task.plan!.path }),
                    )
                  }
                >
                  <ExternalLink size={13} />
                  {tr("Abrir .md")}
                </button>
                <button
                  className="quiet compact"
                  title={tr("Mostrar na pasta")}
                  onClick={() =>
                    void run(() =>
                      api("file.reveal", {
                        id: task.id,
                        path: task.plan!.path,
                      }),
                    )
                  }
                >
                  <FolderOpen size={13} />
                  {tr("Na pasta")}
                </button>
                <button
                  className="quiet compact"
                  onClick={() =>
                    void run(() =>
                      navigator.clipboard.writeText(task.plan!.text),
                    )
                  }
                >
                  <Copy size={13} />
                  {tr("Copiar")}
                </button>
              </div>
              {(planRequest || (task.mode === "plan" && ["idle", "interrupted"].includes(task.status))) && (
                <div className="plan-decision">
                  <span>{planRequest ? "O agente espera sua decisão sobre este plano." : "Revise esta versão. Você pode aprovar ou enviar novas mudanças pela conversa."}</span>
                  {planRequest && (
                  <button
                    className="quiet compact"
                    onClick={() =>
                      void run(() =>
                        api("task.respond", {
                          id: task.id,
                          entryId: planRequest,
                          value: { decision: "decline" },
                        }),
                      )
                    }
                  >
                    Continuar planejando
                  </button>
                  )}
                  <button
                    className="primary compact"
                    onClick={() =>
                      void run(() =>
                        api("task.approvePlan", {
                          id: task.id,
                          revision: task.plan!.revision ?? task.plan!.at,
                        }),
                      )
                    }
                  >
                    Aprovar e executar
                  </button>
                </div>
              )}
              <div className="plan-doc">
                <MarkdownRenderer
                  text={task.plan.text}
                  base={{ id: task.id }}
                  docPath={task.plan.path}
                  taskId={task.id}
                  run={run}
                  onOpenPath={
                    onOpenPath ? (p) => void run(() => onOpenPath(p)) : undefined
                  }
                  onOpenImage={(p) => {
                    if (onOpenImageModal) {
                      void run(() => onOpenImageModal(p, { id: task.id }));
                    } else {
                      setOpenedImage(p);
                      setTab("Imagens");
                    }
                  }}
                />
              </div>
            </>
          ) : (
            <div className="panel-empty">
              <File size={28} />
              <p>Nenhum plano ainda.</p>
              <small>
                No modo Planejar, o plano proposto pelo agente aparece aqui,
                formatado, e fica salvo como .md.
              </small>
            </div>
          )}
        </div>
      )}
      {tab === "Imagens" && (
        <div className="images-panel">
          {openedImage ? (
            <>
              <div className="panel-heading">
                <button
                  className="icon"
                  title="Voltar às imagens da tarefa"
                  aria-label="Voltar às imagens da tarefa"
                  onClick={() => setOpenedImage(undefined)}
                >
                  <ArrowLeft size={16} />
                </button>
                <span className="truncate" title={openedImage}>
                  {fileName(openedImage)}
                </span>
                {onOpenImageModal && (
                  <button
                    className="icon"
                    title={tr("Expandir visualizador")}
                    aria-label={tr("Expandir visualizador")}
                    onClick={() =>
                      void run(() =>
                        onOpenImageModal(openedImage, { id: task.id }),
                      )
                    }
                  >
                    <Maximize2 size={14} />
                  </button>
                )}
              </div>
              {broken ? (
                <div className="panel-empty">
                  <ImageIcon size={28} />
                  <p>Não foi possível abrir esta imagem.</p>
                  <small>Confira se o arquivo ainda existe.</small>
                </div>
              ) : (
                <img
                  className="inspector-image"
                  src={fileUrl(task.id, openedImage)}
                  alt={fileName(openedImage)}
                  title={
                    onOpenImageModal
                      ? tr("Abrir imagem no Codebit")
                      : undefined
                  }
                  style={onOpenImageModal ? { cursor: "zoom-in" } : undefined}
                  onClick={
                    onOpenImageModal
                      ? () =>
                          void run(() =>
                            onOpenImageModal(openedImage, { id: task.id }),
                          )
                      : undefined
                  }
                  onError={() => setBroken(true)}
                />
              )}
              <code className="image-path">{openedImage}</code>
              <div className="row-actions image-actions">
                <button
                  className="quiet"
                  onClick={() =>
                    void run(() =>
                      api("file.open", { id: task.id, path: openedImage }),
                    )
                  }
                >
                  <ExternalLink size={14} />
                  Abrir no app padrão
                </button>
                <button
                  className="quiet"
                  onClick={() =>
                    void run(() =>
                      api("file.reveal", { id: task.id, path: openedImage }),
                    )
                  }
                >
                  <FolderOpen size={14} />
                  Mostrar na pasta
                </button>
              </div>
            </>
          ) : (
            <div className="panel-heading">
              <strong>Imagens da tarefa</strong>
              <span className="count">{artifacts.length}</span>
            </div>
          )}
          {openedImage ? null : artifacts.length ? (
            <>
              <div className="thumbnails">
                {artifacts.map((a) => (
                  <button
                    className={image?.id === a.id ? "selected" : ""}
                    key={a.id}
                    onClick={() => setSelectedArtifact(a.id)}
                  >
                    <img src={artifactUrl(a.id)} alt={a.prompt} />
                  </button>
                ))}
              </div>
              {image && (
                <img
                  className="inspector-image"
                  src={artifactUrl(image.id)}
                  alt={image.prompt}
                  title={
                    onOpenImageModal
                      ? tr("Abrir imagem no Codebit")
                      : undefined
                  }
                  style={onOpenImageModal ? { cursor: "zoom-in" } : undefined}
                  onClick={
                    onOpenImageModal
                      ? () => void run(() => onOpenImageModal(image.path))
                      : undefined
                  }
                />
              )}
              {image && promptChanged(image) && (
                <details className="revised-prompt">
                  <summary>O gerador alterou o prompt</summary>
                  <p>{image.revisedPrompt}</p>
                </details>
              )}
              {!!image?.references?.length && (
                <p className="image-references">
                  {image.references.length === 1
                    ? "Feita a partir de 1 imagem de referência."
                    : `Feita a partir de ${image.references.length} imagens de referência.`}
                </p>
              )}
            </>
          ) : (
            <div className="panel-empty">
              <ImageIcon size={32} />
              <p>Da ideia à imagem.</p>
              <small>
                Escolha o modelo abaixo da conversa e descreva o que deseja
                criar.
              </small>
            </div>
          )}
          <div className="image-settings">
            <div className="property">
              <span>Provedor selecionado</span>
              <strong>{imageProviderNames[task.images.provider]}</strong>
            </div>
            <div className="property">
              <span>Modelo</span>
              <strong>{task.images.model || "Não selecionado"}</strong>
            </div>
            <label>
              Formato de saída
              <select aria-label="Formato de saída" value={task.images.outputFormat ?? "png"}
                onChange={(e) => void run(() => patch({ images: {
                  ...task.images, outputFormat: e.target.value as "png" | "gif",
                  frameCount: undefined, frameDurationMs: undefined,
                  ...(e.target.value === "gif" ? { size: "auto", background: "opaque" as const } : {}),
                } }))}>
                <option value="png">PNG · Imagem estática</option>
                <option value="gif" disabled={task.images.provider === "comfyui" || task.images.provider === "venice" || task.images.provider === "google" || (task.images.provider === "openai" && !/^gpt-image-2\.6-(flare|sunburst)$/.test(task.images.model))}>GIF · Animação</option>
              </select>
            </label>
            {task.images.outputFormat === "gif" && <>
              <label>Quadros do GIF
                <select aria-label="Quadros do GIF" value={task.images.frameCount ?? 9}
                  onChange={(e) => void run(() => patch({ images: { ...task.images, frameCount: Number(e.target.value) } }))}>
                  {Array.from({ length: 15 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label>Duração por quadro (ms)
                <select aria-label="Duração por quadro (ms)" value={task.images.frameDurationMs ?? 200}
                  onChange={(e) => void run(() => patch({ images: { ...task.images, frameDurationMs: Number(e.target.value) } }))}>
                  {Array.from({ length: 199 }, (_, i) => 20 + i * 10).map((n) => <option key={n} value={n}>{n} ms</option>)}
                </select>
              </label>
              <p className="help">Descreva o movimento e o loop no prompt. Use dimensões automáticas para respeitar o limite de pixels. Na API, requer acesso a GIF no GPT Image 2.6; pelo Codex, depende do CLI e da conta.</p>
            </>}
            <label>
              Dimensões
              <select
                value={task.images.size}
                onChange={(e) =>
                  void run(() =>
                    patch({ images: { ...task.images, size: e.target.value } }),
                  )
                }
              >
                <option value="1024x1024">1024 × 1024 · Quadrado</option>
                <option value="1536x1024">1536 × 1024 · Paisagem</option>
                <option value="1024x1536">1024 × 1536 · Retrato</option>
                {task.images.provider !== "comfyui" && (
                  <option value="auto">Automático</option>
                )}
              </select>
            </label>
            {task.images.provider !== "comfyui" &&
              task.images.provider !== "google" && (
              <label>
                Fundo
                <select
                  value={task.images.background ?? "auto"}
                  onChange={(e) =>
                    void run(() =>
                      patch({
                        images: {
                          ...task.images,
                          background: e.target.value as any,
                        },
                      }),
                    )
                  }
                >
                  <option value="auto">Automático</option>
                  <option value="transparent" disabled={task.images.outputFormat === "gif"}>Transparente</option>
                  <option value="opaque">Opaco</option>
                </select>
              </label>
            )}
            {/* Venice: only the models that offer quality levels use it. Google Gemini 3+ maps quality to 1K/2K/4K. */}
            {(task.images.provider === "openai" ||
              task.images.provider === "google" ||
              task.images.provider === "venice") && (
              <label>
                Qualidade
                <select
                  value={task.images.quality}
                  onChange={(e) =>
                    void run(() =>
                      patch({
                        images: {
                          ...task.images,
                          quality: e.target.value as any,
                        },
                      }),
                    )
                  }
                >
                  {[
                    ["auto", "Automática"],
                    ["low", "Baixa"],
                    ["medium", "Média"],
                    ["high", "Alta"],
                  ].map(([v, l]) => (
                    <option value={v} key={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {task.images.provider === "comfyui" && (
              <label>
                Seed (0 = aleatória)
                <input
                  type="number"
                  min="0"
                  max="4294967295"
                  value={task.images.seed}
                  onChange={(e) =>
                    void run(() =>
                      patch({
                        images: {
                          ...task.images,
                          seed: Number(e.target.value),
                        },
                      }),
                    )
                  }
                />
              </label>
            )}
            <label>
              Prompt
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Descreva a imagem…"
              />
            </label>
            <button
              className="primary"
              disabled={!prompt.trim() || !!imageProgress}
              onClick={() =>
                void run(async () => {
                  const result = await api<Artifact>("images.generate", {
                    id: task.id,
                    prompt,
                  });
                  setSelectedArtifact(result.id);
                })
              }
            >
              {imageProgress ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <RefreshCw size={15} />
              )}
              Gerar {image ? "variação" : "imagem"}
            </button>
            {image && (
              <button
                className="quiet full"
                onClick={() =>
                  void run(() => api("images.export", { id: image.id }))
                }
              >
                <Download size={15} />
                Exportar arquivo
              </button>
            )}
            <p className="help">
              O gerador usa a seleção de imagens da tarefa, independentemente do
              agente de código.
            </p>
            {task.images.inputImage && (
              <span className="badge">Edição com imagem de referência</span>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
// Whether the generator used another prompt (Codex rewrites it); a format
// line after the original does not count.
function promptChanged(a: Artifact) {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ");
  return !!a.revisedPrompt && !norm(a.revisedPrompt).startsWith(norm(a.prompt));
}
function TerminalPane({
  task,
  visible,
  run,
}: {
  task: Task;
  visible: boolean;
  run: any;
}) {
  const container = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal>(null);
  const fitRef = useRef<FitAddon>(null);
  useEffect(() => {
    const term = new Terminal({
      fontFamily: "Cascadia Code, Consolas, monospace",
      fontSize: 12,
      cursorBlink: true,
      theme: {
        background: "#111619",
        foreground: "#d4dce0",
        cursor: "#62c68b",
      },
      convertEol: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container.current!);
    termRef.current = term;
    fitRef.current = fit;
    const unsub = onAppEvent((e) => {
      if (e.type === "terminal" && e.taskId === task.id) term.write(e.data);
    });
    const data = term.onData(
      (data) => void api("terminal.write", { id: task.id, data }),
    );
    void run(async () => {
      const result = await api("terminal.open", { id: task.id });
      if (result?.buffer) term.write(result.buffer);
      fit.fit();
      await api("terminal.resize", {
        id: task.id,
        cols: term.cols,
        rows: term.rows,
      });
    });
    const resize = new ResizeObserver(() => {
      if (container.current?.clientWidth) {
        fit.fit();
        void api("terminal.resize", {
          id: task.id,
          cols: term.cols,
          rows: term.rows,
        });
      }
    });
    resize.observe(container.current!);
    return () => {
      unsub();
      data.dispose();
      resize.disconnect();
      term.dispose();
    };
  }, [task.id]);
  useEffect(() => {
    if (visible) setTimeout(() => fitRef.current?.fit(), 30);
  }, [visible]);
  return <div ref={container} className="terminal-surface" />;
}
