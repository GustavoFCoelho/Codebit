import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderOpen,
  Grid2x2,
  Image as ImageIcon,
  LoaderCircle,
  Maximize,
  Moon,
  RefreshCw,
  RotateCw,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ImageDocument } from "../shared/types";
import { api, fileAbsUrl, fileDir, fileName } from "./api";
import { tr, useLanguage } from "./i18n";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

type StageBg = "dark" | "checker" | "light";
const bgCycle: StageBg[] = ["dark", "checker", "light"];

export function ImageViewerModal({
  doc,
  loading,
  run,
  onNavigate,
  onRefresh,
  onClose,
}: {
  doc?: ImageDocument;
  loading?: boolean;
  run: any;
  onNavigate: (path: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}) {
  useLanguage();
  // null zoom means "fit to viewport"
  const [zoom, setZoom] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [bg, setBg] = useState<StageBg>("checker");
  const [natural, setNatural] = useState<{ w: number; h: number }>();
  const [broken, setBroken] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef<{ x: number; y: number; px: number; py: number } | null>(
    null,
  );
  const stageRef = useRef<HTMLDivElement>(null);

  const siblings = doc?.siblings ?? [];
  const index = doc?.index ?? 0;
  const hasPrev = siblings.length > 1 && index > 0;
  const hasNext = siblings.length > 1 && index < siblings.length - 1;

  // Reset viewport transforms when switching images.
  useEffect(() => {
    setZoom(null);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setNatural(undefined);
    setBroken(false);
  }, [doc?.path]);

  function resetFit() {
    setZoom(null);
    setPan({ x: 0, y: 0 });
  }

  function stepZoom(factor: number) {
    setZoom((prev) => {
      const base = prev ?? 1;
      return clampZoom(base * factor);
    });
  }

  function stepSibling(delta: number) {
    if (!doc || siblings.length <= 1) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= siblings.length) return;
    void run(() => onNavigate(siblings[nextIdx]));
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepSibling(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepSibling(1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        stepZoom(1.25);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        stepZoom(0.8);
      } else if (e.key === "0") {
        e.preventDefault();
        resetFit();
      } else if (e.key === "1") {
        e.preventDefault();
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        setRotation((r) => (r + 90) % 360);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc?.path, index, siblings.length, onClose]);

  async function doRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function copyImage() {
    if (!doc) return;
    await api("image.copy", { path: doc.path });
    setCopiedImg(true);
    setTimeout(() => setCopiedImg(false), 1500);
  }

  const imageSrc = doc ? fileAbsUrl(doc.path, doc.mtimeMs) : "";
  const docBase = doc ? { cwd: fileDir(doc.path) || "." } : { cwd: "." };
  const bgIcon =
    bg === "checker" ? (
      <Grid2x2 size={14} />
    ) : bg === "light" ? (
      <Sun size={14} />
    ) : (
      <Moon size={14} />
    );
  const bgLabel =
    bg === "checker"
      ? tr("Fundo: transparência")
      : bg === "light"
        ? tr("Fundo: claro")
        : tr("Fundo: escuro");

  return (
    <div
      className="modal-backdrop iv-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="iv-modal"
        role="dialog"
        aria-label={doc?.name ?? tr("Visualizador de imagens")}
      >
        <div className="iv-toolbar">
          <ImageIcon size={15} className="iv-file-icon" />
          <div className="iv-title-wrap">
            <div className="iv-title-line">
              <strong className="truncate" title={doc?.path}>
                {doc?.name ?? tr("Visualizador de imagens")}
              </strong>
              {doc && (
                <span className="iv-meta">
                  {natural ? `${natural.w} × ${natural.h} · ` : ""}
                  {formatBytes(doc.size)}
                  {siblings.length > 1
                    ? ` · ${index + 1}/${siblings.length}`
                    : ""}
                </span>
              )}
            </div>
            {doc && (
              <span className="iv-path truncate" title={doc.path}>
                {doc.path}
              </span>
            )}
          </div>

          {doc && (
            <>
              <div className="iv-controls" role="group" aria-label={tr("Zoom")}>
                <button
                  type="button"
                  className="icon"
                  title={tr("Diminuir zoom (-)")}
                  aria-label={tr("Diminuir zoom")}
                  onClick={() => stepZoom(0.8)}
                >
                  <ZoomOut size={14} />
                </button>
                <button
                  type="button"
                  className="iv-zoom-readout"
                  title={tr("Ajustar à tela (0) · 100% (1)")}
                  onClick={() => {
                    if (zoom === null) {
                      setZoom(1);
                      setPan({ x: 0, y: 0 });
                    } else resetFit();
                  }}
                >
                  {zoom === null ? tr("Ajustar") : `${Math.round(zoom * 100)}%`}
                </button>
                <button
                  type="button"
                  className="icon"
                  title={tr("Aumentar zoom (+)")}
                  aria-label={tr("Aumentar zoom")}
                  onClick={() => stepZoom(1.25)}
                >
                  <ZoomIn size={14} />
                </button>
                <button
                  type="button"
                  className="icon"
                  title={tr("Ajustar à tela (0)")}
                  aria-label={tr("Ajustar à tela")}
                  onClick={resetFit}
                >
                  <Maximize size={13} />
                </button>
                <button
                  type="button"
                  className="icon"
                  title={tr("Girar 90° (R)")}
                  aria-label={tr("Girar 90°")}
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                >
                  <RotateCw size={14} />
                </button>
                <button
                  type="button"
                  className="icon"
                  title={bgLabel}
                  aria-label={bgLabel}
                  onClick={() =>
                    setBg(
                      (cur) => bgCycle[(bgCycle.indexOf(cur) + 1) % bgCycle.length],
                    )
                  }
                >
                  {bgIcon}
                </button>
              </div>

              <button
                type="button"
                className="icon"
                title={tr("Recarregar imagem")}
                aria-label={tr("Recarregar imagem")}
                onClick={() => void run(doRefresh)}
              >
                <RefreshCw
                  size={14}
                  className={refreshing ? "spin" : undefined}
                />
              </button>
              <button
                type="button"
                className="icon"
                title={copiedImg ? tr("Imagem copiada") : tr("Copiar imagem")}
                aria-label={tr("Copiar imagem")}
                onClick={() => void run(copyImage)}
              >
                {copiedImg ? <Check size={14} /> : <Copy size={14} />}
              </button>
              <button
                type="button"
                className="icon"
                title={tr("Mostrar na pasta")}
                aria-label={tr("Mostrar na pasta")}
                onClick={() =>
                  void run(() =>
                    api("file.reveal", { ...docBase, path: doc.path }),
                  )
                }
              >
                <FolderOpen size={14} />
              </button>
              <button
                type="button"
                className="icon"
                title={tr("Abrir no app padrão")}
                aria-label={tr("Abrir no app padrão")}
                onClick={() =>
                  void run(() =>
                    api("file.open", { ...docBase, path: doc.path }),
                  )
                }
              >
                <ExternalLink size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="icon"
            title={tr("Fechar (Esc)")}
            aria-label={tr("Fechar")}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>

        <div
          ref={stageRef}
          className={`iv-stage bg-${bg} ${zoom !== null ? "zoomed" : ""} ${dragging ? "dragging" : ""}`}
          onWheel={(e) => {
            if (!doc) return;
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            stepZoom(factor);
          }}
          onMouseDown={(e) => {
            if (e.button !== 0 || zoom === null) return;
            e.preventDefault();
            setDragging(true);
            dragOrigin.current = {
              x: e.clientX,
              y: e.clientY,
              px: pan.x,
              py: pan.y,
            };
          }}
          onMouseMove={(e) => {
            if (!dragging || !dragOrigin.current) return;
            setPan({
              x: dragOrigin.current.px + (e.clientX - dragOrigin.current.x),
              y: dragOrigin.current.py + (e.clientY - dragOrigin.current.y),
            });
          }}
          onMouseUp={() => {
            setDragging(false);
            dragOrigin.current = null;
          }}
          onMouseLeave={() => {
            setDragging(false);
            dragOrigin.current = null;
          }}
          onDoubleClick={() => {
            if (!doc) return;
            if (zoom === null) {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            } else {
              resetFit();
            }
          }}
        >
          {loading && !doc ? (
            <div className="iv-empty" role="status">
              <LoaderCircle size={20} className="spin" />
              <span>{tr("Abrindo imagem…")}</span>
            </div>
          ) : doc && broken ? (
            <div className="iv-empty">
              <ImageIcon size={32} />
              <p>{tr("Não foi possível exibir esta imagem.")}</p>
              <small>{tr("Verifique se o arquivo existe ou se o formato é compatível.")}</small>
            </div>
          ) : doc ? (
            <img
              key={`${doc.path}:${doc.mtimeMs}`}
              className={`iv-image ${zoom === null ? "fit" : "free"}`}
              src={imageSrc}
              alt={doc.name}
              draggable={false}
              style={{
                transform:
                  zoom === null
                    ? rotation
                      ? `rotate(${rotation}deg)`
                      : undefined
                    : `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
              }}
              onLoad={(e) => {
                const el = e.currentTarget;
                if (el.naturalWidth && el.naturalHeight) {
                  setNatural({ w: el.naturalWidth, h: el.naturalHeight });
                }
              }}
              onError={() => setBroken(true)}
            />
          ) : null}

          {hasPrev && (
            <button
              type="button"
              className="iv-nav iv-nav-prev"
              title={tr("Imagem anterior (←)")}
              aria-label={tr("Imagem anterior")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => stepSibling(-1)}
            >
              <ChevronLeft size={22} />
            </button>
          )}
          {hasNext && (
            <button
              type="button"
              className="iv-nav iv-nav-next"
              title={tr("Próxima imagem (→)")}
              aria-label={tr("Próxima imagem")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => stepSibling(1)}
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>

        {doc && (
          <div className="iv-footer">
            <span className="iv-hints">
              {tr("Scroll: zoom · Duplo clique: 100% / ajustar · R: girar")}
              {siblings.length > 1 ? ` · ${tr("← / →: navegar na pasta")}` : ""}
            </span>
            <div className="iv-footer-actions">
              {siblings.length > 1 && (
                <span className="iv-sibling-name truncate">
                  {hasPrev ? `${fileName(siblings[index - 1])} ← ` : ""}
                  <strong>{doc.name}</strong>
                  {hasNext ? ` → ${fileName(siblings[index + 1])}` : ""}
                </span>
              )}
              <button
                type="button"
                className="iv-copy-path"
                onClick={() => {
                  void navigator.clipboard.writeText(doc.path);
                  setCopiedPath(true);
                  setTimeout(() => setCopiedPath(false), 1500);
                }}
              >
                {copiedPath ? tr("Caminho copiado") : tr("Copiar caminho")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
