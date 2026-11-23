import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import Editor from "@monaco-editor/react";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Info,
  Lightbulb,
  LoaderCircle,
  Maximize2,
  RefreshCw,
  ShieldAlert,
  TriangleAlert,
  X,
} from "lucide-react";
import type { MarkdownDocument } from "../shared/types";
import { api, fileDir, fileDirUrl, fileUrl } from "./api";
import {
  linkedImage,
  MarkdownLink,
  markdownUrl,
  remarkFilePaths,
  type PathBase,
} from "./mentions";
import { tr, useLanguage } from "./i18n";

function nodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return nodeText(node.props.children);
  return "";
}

export function headingSlug(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

type AlertKind = "note" | "tip" | "important" | "warning" | "caution";
const alertMeta = (): Record<
  AlertKind,
  { label: string; icon: typeof Info; cls: string }
> => ({
  note: { label: tr("Nota"), icon: Info, cls: "md-alert-note" },
  tip: { label: tr("Dica"), icon: Lightbulb, cls: "md-alert-tip" },
  important: {
    label: tr("Importante"),
    icon: CircleAlert,
    cls: "md-alert-important",
  },
  warning: { label: tr("Aviso"), icon: TriangleAlert, cls: "md-alert-warning" },
  caution: { label: tr("Cuidado"), icon: ShieldAlert, cls: "md-alert-caution" },
});

// Detects GitHub-style alerts: > [!NOTE], > [!TIP], > [!IMPORTANT], etc.
function parseAlert(
  children: ReactNode,
): { kind: AlertKind; body: ReactNode } | null {
  const list = Children.toArray(children);
  const firstIdx = list.findIndex(
    (c) => !(typeof c === "string" && !c.trim()),
  );
  if (firstIdx < 0) return null;
  const first = list[firstIdx];
  if (!isValidElement<{ children?: ReactNode }>(first) || first.type !== "p")
    return null;
  const pChildren = Children.toArray(first.props.children);
  const firstChild = pChildren[0];
  if (typeof firstChild !== "string") return null;
  const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:\n|$)/.exec(
    firstChild,
  );
  if (!match) return null;
  const kind = match[1].toLowerCase() as AlertKind;
  const restText = firstChild.slice(match[0].length);
  const nextPChildren = restText
    ? [restText, ...pChildren.slice(1)]
    : pChildren.slice(1);
  // Drop a leading <br /> if the markdown had a hard line break after [!KIND].
  if (isValidElement(nextPChildren[0]) && nextPChildren[0].type === "br")
    nextPChildren.shift();
  const nextList = [...list];
  if (nextPChildren.length)
    nextList[firstIdx] = cloneElement(first, {}, ...nextPChildren);
  else nextList.splice(firstIdx, 1);
  return { kind, body: nextList };
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const codeEl = Children.toArray(children).find(
    (c): c is React.ReactElement<{ className?: string; children?: ReactNode }> =>
      isValidElement(c),
  );
  const langMatch = /language-([^\s]+)/.exec(codeEl?.props?.className ?? "");
  const lang = langMatch?.[1] ?? "";
  const raw = nodeText(codeEl ? codeEl.props.children : children).replace(
    /\n$/,
    "",
  );
  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || tr("código")}</span>
        <button
          type="button"
          className="md-copy-btn"
          title={tr("Copiar código")}
          onClick={() => {
            void navigator.clipboard.writeText(raw);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? tr("Copiado") : tr("Copiar")}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

export function MarkdownRenderer({
  text,
  base,
  docPath,
  taskId,
  run,
  onOpenPath,
  onOpenImage,
}: {
  text: string;
  base: PathBase;
  docPath?: string;
  taskId?: string;
  run: any;
  onOpenPath?: (path: string) => void;
  onOpenImage?: (path: string) => void;
}) {
  useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const docDir = docPath ? fileDir(docPath) : "";
  const imageSrc = (imgPath: string) =>
    docDir
      ? fileDirUrl(docDir, imgPath)
      : taskId
        ? fileUrl(taskId, imgPath)
        : undefined;

  const heading = (Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") =>
    function Heading({ children }: { children?: ReactNode }) {
      const slug = headingSlug(nodeText(children));
      return <Tag id={slug || undefined}>{children}</Tag>;
    };

  return (
    <div className="markdown md-doc" ref={containerRef}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkFilePaths]}
        urlTransform={markdownUrl}
        components={{
          h1: heading("h1"),
          h2: heading("h2"),
          h3: heading("h3"),
          h4: heading("h4"),
          h5: heading("h5"),
          h6: heading("h6"),
          blockquote: ({ children }) => {
            const alert = parseAlert(children);
            if (!alert) return <blockquote>{children}</blockquote>;
            const meta = alertMeta()[alert.kind];
            const Icon = meta.icon;
            return (
              <div className={`md-alert ${meta.cls}`} role="note">
                <div className="md-alert-title">
                  <Icon size={14} />
                  <strong>{meta.label}</strong>
                </div>
                <div className="md-alert-body">{alert.body}</div>
              </div>
            );
          },
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => (
            <div className="md-table-wrap">
              <table>{children}</table>
            </div>
          ),
          a: ({ href, children }) => {
            if (href?.startsWith("#")) {
              const targetId = decodeURIComponent(href.slice(1));
              return (
                <a
                  href={href}
                  onClick={(e) => {
                    e.preventDefault();
                    const root = containerRef.current;
                    const el =
                      root?.querySelector(`[id="${CSS.escape(targetId)}"]`) ??
                      root?.querySelector(
                        `[id="${CSS.escape(headingSlug(targetId))}"]`,
                      );
                    el?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  {children}
                </a>
              );
            }
            return (
              <MarkdownLink
                href={href}
                base={base}
                run={run}
                onOpenPath={onOpenPath}
              >
                {children}
              </MarkdownLink>
            );
          },
          img: ({ src, alt }) => {
            const path = typeof src === "string" ? linkedImage(src) : undefined;
            const resolved = path ? imageSrc(path) : undefined;
            if (path && resolved) {
              return (
                <img
                  className="md-doc-image"
                  src={resolved}
                  alt={alt ?? ""}
                  title={onOpenImage ? tr("Abrir imagem no Codebit") : path}
                  onClick={onOpenImage ? () => onOpenImage(path) : undefined}
                />
              );
            }
            return <img className="md-doc-image" src={src} alt={alt ?? ""} />;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export function MarkdownDocumentPane({
  path,
  name,
  text,
  base,
  taskId,
  run,
  compact,
  onBack,
  backLabel,
  onExpand,
  onRefresh,
  onOpenPath,
  onOpenImage,
  onClose,
}: {
  path: string;
  name: string;
  text: string;
  base: PathBase;
  taskId?: string;
  run: any;
  compact?: boolean;
  onBack?: () => void;
  backLabel?: string;
  onExpand?: () => void;
  onRefresh?: () => Promise<void> | void;
  onOpenPath?: (path: string) => void;
  onOpenImage?: (path: string) => void;
  onClose?: () => void;
}) {
  useLanguage();
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  async function doRefresh() {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className={`md-pane ${compact ? "compact" : ""}`}>
      <div className="md-toolbar">
        {onBack && (
          <button
            type="button"
            className="icon"
            title={backLabel || tr("Voltar")}
            aria-label={backLabel || tr("Voltar")}
            onClick={onBack}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        <FileText size={15} className="md-file-icon" />
        <div className="md-title-wrap">
          <strong className="truncate" title={path}>
            {name}
          </strong>
          {!compact && (
            <span className="md-path truncate" title={path}>
              {path}
            </span>
          )}
        </div>
        <div
          className="mode-toggle md-mode-toggle"
          role="group"
          aria-label={tr("Modo de visualização")}
        >
          <button
            type="button"
            className={mode === "preview" ? "selected" : ""}
            aria-pressed={mode === "preview"}
            title={tr("Visualização renderizada")}
            onClick={() => setMode("preview")}
          >
            <Eye size={13} />
            {!compact && tr("Prévia")}
          </button>
          <button
            type="button"
            className={mode === "source" ? "selected" : ""}
            aria-pressed={mode === "source"}
            title={tr("Código Markdown")}
            onClick={() => setMode("source")}
          >
            <Code2 size={13} />
            {!compact && tr("Código")}
          </button>
        </div>
        {onRefresh && (
          <button
            type="button"
            className="icon"
            title={tr("Recarregar arquivo")}
            aria-label={tr("Recarregar arquivo")}
            onClick={() => void run(doRefresh)}
          >
            <RefreshCw size={14} className={refreshing ? "spin" : undefined} />
          </button>
        )}
        <button
          type="button"
          className="icon"
          title={copied ? tr("Copiado") : tr("Copiar Markdown")}
          aria-label={tr("Copiar Markdown")}
          onClick={() => {
            void navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <button
          type="button"
          className="icon"
          title={tr("Mostrar na pasta")}
          aria-label={tr("Mostrar na pasta")}
          onClick={() => void run(() => api("file.reveal", { ...base, path }))}
        >
          <FolderOpen size={14} />
        </button>
        <button
          type="button"
          className="icon"
          title={tr("Abrir no app padrão")}
          aria-label={tr("Abrir no app padrão")}
          onClick={() => void run(() => api("file.open", { ...base, path }))}
        >
          <ExternalLink size={14} />
        </button>
        {onExpand && (
          <button
            type="button"
            className="icon"
            title={tr("Expandir leitor")}
            aria-label={tr("Expandir leitor")}
            onClick={onExpand}
          >
            <Maximize2 size={14} />
          </button>
        )}
        {onClose && (
          <button
            type="button"
            className="icon"
            title={tr("Fechar (Esc)")}
            aria-label={tr("Fechar")}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        )}
      </div>
      {mode === "preview" ? (
        <div className="md-scroll">
          <div className="md-content">
            <MarkdownRenderer
              text={text}
              base={base}
              docPath={path}
              taskId={taskId}
              run={run}
              onOpenPath={onOpenPath}
              onOpenImage={onOpenImage}
            />
          </div>
        </div>
      ) : (
        <div className="md-editor-wrap">
          <Editor
            theme="codebit"
            language="markdown"
            path={path}
            value={text}
            options={{
              readOnly: true,
              automaticLayout: true,
              minimap: { enabled: false },
              fontSize: 12,
              scrollBeyondLastLine: false,
              wordWrap: "on",
            }}
          />
        </div>
      )}
    </div>
  );
}

export function MarkdownModal({
  doc,
  loading,
  canBack,
  taskId,
  run,
  onBack,
  onRefresh,
  onOpenPath,
  onOpenImage,
  onClose,
}: {
  doc?: MarkdownDocument;
  loading?: boolean;
  canBack?: boolean;
  taskId?: string;
  run: any;
  onBack?: () => void;
  onRefresh: () => Promise<void>;
  onOpenPath: (path: string, base: PathBase) => Promise<void>;
  onOpenImage?: (path: string, base?: PathBase) => Promise<void> | void;
  onClose: () => void;
}) {
  useLanguage();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const docBase: PathBase = doc
    ? { cwd: fileDir(doc.path) || "." }
    : taskId
      ? { id: taskId }
      : { cwd: "." };

  return (
    <div
      className="modal-backdrop md-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="md-modal"
        role="dialog"
        aria-label={doc?.name ?? tr("Visualizador Markdown")}
      >
        {loading && !doc ? (
          <div className="md-loading" role="status">
            <LoaderCircle size={20} className="spin" />
            <span>{tr("Abrindo documento…")}</span>
          </div>
        ) : doc ? (
          <MarkdownDocumentPane
            path={doc.path}
            name={doc.name}
            text={doc.text}
            base={docBase}
            taskId={taskId}
            run={run}
            onBack={canBack ? onBack : undefined}
            backLabel={tr("Documento anterior")}
            onRefresh={onRefresh}
            onOpenPath={(p) => void run(() => onOpenPath(p, docBase))}
            onOpenImage={
              onOpenImage
                ? (p) => void run(() => onOpenImage(p, docBase))
                : undefined
            }
            onClose={onClose}
          />
        ) : null}
      </div>
    </div>
  );
}
