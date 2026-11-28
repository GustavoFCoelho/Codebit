import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  ExternalLink,
  Globe,
  Hand,
  Info,
  LoaderCircle,
  Lock,
  Plus,
  Power,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { BrowserState } from "../shared/types";
import { api, onAppEvent } from "./api";
import { tr, useLanguage } from "./i18n";

type QueuedInput =
  | { kind: "click" | "dblclick"; x: number; y: number; button?: "left" | "right" | "middle" }
  | { kind: "wheel"; deltaX: number; deltaY: number }
  | { kind: "type"; text: string }
  | { kind: "press"; key: string };

const QUICK_BOOKMARKS = [
  { label: "Higgsfield", url: "https://higgsfield.ai/" },
  { label: "YouTube Studio", url: "https://studio.youtube.com/" },
  { label: "Patreon", url: "https://www.patreon.com/" },
  { label: "GitHub", url: "https://github.com/" },
];

export function BrowserPane({
  compact = false,
  run,
}: {
  compact?: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
}) {
  useLanguage();
  const [state, setState] = useState<BrowserState>();
  const [urlInput, setUrlInput] = useState("");
  const [hasFrame, setHasFrame] = useState(false);
  const [busy, setBusy] = useState(false);
  const [textDraft, setTextDraft] = useState("");
  const [clickPulse, setClickPulse] = useState<{ x: number; y: number; id: number }>();
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const urlFocused = useRef(false);
  const frameSizeRef = useRef({ width: 1280, height: 720 });
  const latestFrameDataRef = useRef<string>("");
  const inputQueueRef = useRef<QueuedInput[]>([]);
  const flushingInputRef = useRef(false);
  const pulseTimerRef = useRef<number | undefined>(undefined);

  function paintFrame(data: string, width: number, height: number) {
    frameSizeRef.current = { width: width || 1280, height: height || 720 };
    latestFrameDataRef.current = data;
    if (imgRef.current) {
      imgRef.current.src = `data:image/jpeg;base64,${data}`;
    }
    setHasFrame((prev) => (prev ? prev : true));
  }

  useEffect(() => {
    if (hasFrame && imgRef.current && latestFrameDataRef.current) {
      imgRef.current.src = `data:image/jpeg;base64,${latestFrameDataRef.current}`;
    }
  }, [hasFrame]);

  async function flushInputQueue() {
    if (flushingInputRef.current) return;
    flushingInputRef.current = true;
    try {
      while (inputQueueRef.current.length > 0) {
        const next = inputQueueRef.current.shift()!;
        await api("browser.input", next).catch(() => {});
      }
    } finally {
      flushingInputRef.current = false;
      if (inputQueueRef.current.length > 0) {
        void flushInputQueue();
      }
    }
  }

  function enqueueInput(item: QueuedInput) {
    const q = inputQueueRef.current;
    const tail = q[q.length - 1];
    // Coalesce consecutive wheel ticks or rapid typed characters so order is preserved
    // and the remote Tailscale link isn't flooded with parallel HTTP calls.
    if (item.kind === "wheel" && tail?.kind === "wheel") {
      tail.deltaX += item.deltaX;
      tail.deltaY += item.deltaY;
    } else if (item.kind === "type" && tail?.kind === "type") {
      tail.text += item.text;
    } else {
      q.push(item);
    }
    void flushInputQueue();
  }

  useEffect(() => {
    let active = true;
    void api<BrowserState>("browser.state")
      .then(async (st) => {
        if (!active) return;
        setState(st);
        if (!urlFocused.current) setUrlInput(st.url || "");
        if (st.running) {
          await api("browser.stream", { active: true }).catch(() => {});
          const shot = await api<{
            data: string;
            width: number;
            height: number;
          }>("browser.screenshot").catch(() => undefined);
          if (active && shot?.data) paintFrame(shot.data, shot.width, shot.height);
        }
      })
      .catch(() => {});

    const off = onAppEvent((event) => {
      if (event.type === "browser") {
        setState(event.state);
        if (!urlFocused.current) setUrlInput(event.state.url || "");
        if (!event.state.running) {
          latestFrameDataRef.current = "";
          setHasFrame(false);
        }
      } else if (event.type === "browser-frame") {
        paintFrame(event.data, event.width, event.height);
      }
    });

    return () => {
      active = false;
      off();
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
      inputQueueRef.current = [];
      void api("browser.stream", { active: false }).catch(() => {});
    };
  }, []);

  async function startAndStream(url?: string) {
    setBusy(true);
    try {
      const st = await api<BrowserState>("browser.start", url ? { url } : {});
      setState(st);
      if (st.url) setUrlInput(st.url);
      await api("browser.stream", { active: true });
      const shot = await api<{ data: string; width: number; height: number }>(
        "browser.screenshot",
      ).catch(() => undefined);
      if (shot?.data) paintFrame(shot.data, shot.width, shot.height);
    } finally {
      setBusy(false);
    }
  }

  async function navigate(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const st = await api<BrowserState>("browser.goto", { url: trimmed });
      setState(st);
      setUrlInput(st.url || trimmed);
      await api("browser.stream", { active: true }).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  function mapCoords(e: React.MouseEvent<HTMLImageElement>) {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const vw = state?.viewport.width || frameSizeRef.current.width || 1280;
    const vh = state?.viewport.height || frameSizeRef.current.height || 720;
    const x = Math.max(
      0,
      Math.min(vw, ((e.clientX - rect.left) / rect.width) * vw),
    );
    const y = Math.max(
      0,
      Math.min(vh, ((e.clientY - rect.top) / rect.height) * vh),
    );
    return { x, y };
  }

  function handleCanvasClick(e: React.MouseEvent<HTMLImageElement>) {
    stageRef.current?.focus();
    const pt = mapCoords(e);
    if (!pt) return;
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (stageRect) {
      setClickPulse({
        x: e.clientX - stageRect.left,
        y: e.clientY - stageRect.top,
        id: Date.now(),
      });
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = window.setTimeout(() => setClickPulse(undefined), 280);
    }
    enqueueInput({
      kind: e.detail >= 2 ? "dblclick" : "click",
      x: pt.x,
      y: pt.y,
      button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left",
    });
  }

  function handleWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (!state?.running) return;
    e.preventDefault();
    enqueueInput({
      kind: "wheel",
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (!state?.running) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const pasted = e.clipboardData?.getData("text");
    if (!pasted) return;
    e.preventDefault();
    enqueueInput({ kind: "type", text: pasted });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!state?.running) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    // Let Ctrl+V / Cmd+V flow to handlePaste so local Windows clipboard reaches the remote VM.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v") {
      return;
    }
    const special = new Set([
      "Enter",
      "Backspace",
      "Tab",
      "Escape",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Delete",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "Space",
    ]);
    if (special.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) {
      e.preventDefault();
      const mods: string[] = [];
      if (e.ctrlKey) mods.push("Control");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey && e.key.length > 1) mods.push("Shift");
      if (e.metaKey) mods.push("Meta");
      const key = e.key === " " ? "Space" : e.key;
      const combo = mods.length ? `${mods.join("+")}+${key}` : key;
      enqueueInput({ kind: "press", key: combo });
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      enqueueInput({ kind: "type", text: e.key });
    }
  }

  function openInLocalBrowser() {
    const target = state?.url || urlInput.trim();
    if (!/^https?:\/\//i.test(target)) return;
    void api("external.open", { url: target }).catch(() => {});
  }

  const running = !!state?.running;
  const isHttps = state?.url?.startsWith("https://");
  const isGoogleLogin = /^https:\/\/accounts\.google\.com\//i.test(
    state?.url || "",
  );
  const canOpenExternal = /^https?:\/\//i.test(state?.url || urlInput.trim());
  const modeLabel =
    state?.mode === "remote" ? tr("VM Colab · Ao vivo") : tr("Local · Ao vivo");

  return (
    <div className={`browser-pane ${compact ? "compact" : ""}`}>
      {running && state.tabs.length > 0 && (
        <div className="browser-tabs" role="tablist" aria-label={tr("Abas do navegador")}>
          {state.tabs.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === state.activeTabId}
              className={`browser-tab ${tab.id === state.activeTabId ? "active" : ""}`}
            >
              <button
                type="button"
                className="browser-tab-btn"
                title={tab.url || tab.title}
                onClick={() =>
                  void run(() => api("browser.selectTab", { tabId: tab.id }))
                }
              >
                {tab.loading ? (
                  <LoaderCircle size={12} className="spin" />
                ) : (
                  <Globe size={12} />
                )}
                <span className="truncate">{tab.title || tr("Nova aba")}</span>
              </button>
              <button
                type="button"
                className="browser-tab-close"
                title={tr("Fechar aba")}
                aria-label={tr("Fechar aba")}
                onClick={() =>
                  void run(() => api("browser.closeTab", { tabId: tab.id }))
                }
              >
                <X size={11} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="icon browser-new-tab"
            title={tr("Nova aba")}
            aria-label={tr("Nova aba")}
            onClick={() => void run(() => api("browser.newTab", {}))}
          >
            <Plus size={14} />
          </button>
        </div>
      )}

      <div className="browser-toolbar">
        <div className="browser-nav-btns">
          <button
            type="button"
            className="icon"
            disabled={!running}
            title={tr("Voltar")}
            onClick={() => void run(() => api("browser.back"))}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="icon"
            disabled={!running}
            title={tr("Avançar")}
            onClick={() => void run(() => api("browser.forward"))}
          >
            <ArrowRight size={14} />
          </button>
          <button
            type="button"
            className="icon"
            disabled={!running}
            title={tr("Recarregar")}
            onClick={() => void run(() => api("browser.reload"))}
          >
            <RefreshCw
              size={14}
              className={state?.loading ? "spin" : undefined}
            />
          </button>
        </div>

        <form
          className="browser-address"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => navigate(urlInput));
          }}
        >
          {isHttps ? (
            <Lock size={12} className="browser-lock" />
          ) : (
            <Globe size={12} className="browser-lock muted" />
          )}
          <input
            aria-label={tr("Endereço do navegador")}
            placeholder="https://higgsfield.ai ou studio.youtube.com…"
            value={urlInput}
            onFocus={() => {
              urlFocused.current = true;
            }}
            onBlur={() => {
              urlFocused.current = false;
            }}
            onChange={(e) => setUrlInput(e.target.value)}
          />
        </form>

        <span className={`browser-live-pill ${running ? "on" : ""}`}>
          <span className="status-dot" />
          {running ? modeLabel : tr("Parado")}
        </span>

        {running && (
          <button
            type="button"
            className={`quiet compact browser-manual-btn ${state.manualControl ? "active" : ""}`}
            aria-pressed={state.manualControl}
            title={tr(
              "No Modo Manual você interage diretamente; desligue para devolver o controle à IA.",
            )}
            onClick={() =>
              void run(() =>
                api("browser.manual", { enabled: !state.manualControl }),
              )
            }
          >
            {state.manualControl ? <Hand size={13} /> : <Sparkles size={13} />}
            <span>
              {state.manualControl ? tr("Modo Manual") : tr("Controle da IA")}
            </span>
          </button>
        )}

        {canOpenExternal && (
          <button
            type="button"
            className="icon"
            title={tr(
              "Abrir esta página no navegador padrão do seu computador (recomendado para login Google)",
            )}
            onClick={openInLocalBrowser}
          >
            <ExternalLink size={14} />
          </button>
        )}

        <button
          type="button"
          className={`icon ${running ? "danger-icon" : ""}`}
          disabled={busy}
          title={running ? tr("Encerrar navegador") : tr("Iniciar navegador")}
          onClick={() =>
            void run(() =>
              running ? api("browser.stop") : startAndStream(urlInput || undefined),
            )
          }
        >
          {busy ? (
            <LoaderCircle size={14} className="spin" />
          ) : (
            <Power size={14} />
          )}
        </button>
      </div>

      {isGoogleLogin && (
        <div className="browser-info-banner" role="note">
          <Info size={16} />
          <div className="browser-human-body">
            <strong>
              {tr("O Google bloqueia login em navegadores automatizados")}
            </strong>
            <p>
              {tr(
                "O aviso “Este navegador ou app pode não ser seguro” é uma política de segurança do Google para Chromium/Playwright. Para YouTube, use as contas já importadas no Estúdio de Vídeo; para sites na VM (Higgsfield, Patreon), prefira login com e-mail e senha ou abra a página no navegador do seu PC.",
              )}
            </p>
          </div>
          <button
            type="button"
            className="quiet compact"
            onClick={openInLocalBrowser}
          >
            <ExternalLink size={12} />
            {tr("Abrir no navegador do PC")}
          </button>
        </div>
      )}

      {state?.humanPrompt && (
        <div className="browser-human-banner" role="alert">
          <ShieldAlert size={16} />
          <div className="browser-human-body">
            <strong>{tr("Login ou ação manual necessária")}</strong>
            <p>{state.humanPrompt.reason}</p>
            <small>
              {tr(
                "Interaja diretamente na página abaixo. Quando terminar, clique em \"Já concluí · Continuar\" no chat.",
              )}
            </small>
          </div>
        </div>
      )}

      {state?.lastError && (
        <div className="browser-error-bar" role="alert">
          <span>{state.lastError}</span>
        </div>
      )}

      <div
        ref={stageRef}
        className={`browser-stage ${running ? "live" : "idle"} ${state?.manualControl ? "manual" : ""}`}
        tabIndex={running ? 0 : -1}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
      >
        {!running ? (
          <div className="browser-empty">
            <div className="browser-empty-icon">
              <Globe size={28} />
            </div>
            <h3>{tr("Navegador interno do Codebit")}</h3>
            <p>
              {tr(
                "Sessão Chromium persistente compartilhada com os agentes via MCP codebit_browser — ideal para Higgsfield, YouTube Studio, Patreon, logins OAuth e inspeção web na VM Colab ou local.",
              )}
            </p>
            <div className="browser-quick-row">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void run(() => startAndStream())}
              >
                {busy ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <Globe size={15} />
                )}
                {tr("Iniciar Navegador")}
              </button>
            </div>
            <div className="browser-bookmarks">
              {QUICK_BOOKMARKS.map((b) => (
                <button
                  key={b.url}
                  type="button"
                  className="quiet compact"
                  disabled={busy}
                  onClick={() => void run(() => startAndStream(b.url))}
                >
                  <Globe size={12} />
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        ) : hasFrame ? (
          <>
            <img
              ref={imgRef}
              className="browser-frame"
              alt={state.title || tr("Tela do navegador interno")}
              draggable={false}
              onClick={handleCanvasClick}
              onContextMenu={(e) => {
                e.preventDefault();
                handleCanvasClick(e);
              }}
            />
            {clickPulse && (
              <span
                key={clickPulse.id}
                className="browser-click-pulse"
                style={{ left: clickPulse.x, top: clickPulse.y }}
              />
            )}
          </>
        ) : (
          <div className="browser-empty">
            <LoaderCircle size={22} className="spin" />
            <p>{tr("Aguardando quadro ao vivo do navegador…")}</p>
            <div className="browser-bookmarks">
              {QUICK_BOOKMARKS.map((b) => (
                <button
                  key={b.url}
                  type="button"
                  className="quiet compact"
                  onClick={() => void run(() => navigate(b.url))}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {running && (
        <div className="browser-footer">
          <form
            className="browser-quick-type"
            onSubmit={(e) => {
              e.preventDefault();
              if (!textDraft) return;
              const toSend = textDraft;
              setTextDraft("");
              enqueueInput({ kind: "type", text: toSend });
            }}
          >
            <input
              placeholder={tr("Digitar texto no campo focado (ou clique na página e digite)…")}
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
            />
            <button
              type="submit"
              className="icon"
              disabled={!textDraft}
              title={tr("Enviar texto")}
            >
              <Send size={13} />
            </button>
            <button
              type="button"
              className="icon"
              title={tr("Atualizar captura")}
              onClick={() =>
                void run(async () => {
                  const shot = await api<{
                    data: string;
                    width: number;
                    height: number;
                  }>("browser.screenshot");
                  if (shot?.data) paintFrame(shot.data, shot.width, shot.height);
                })
              }
            >
              <Camera size={13} />
            </button>
          </form>
          <div className="browser-meta-strip">
            <span>
              {state.manualControl
                ? tr("Modo: Manual (clique e teclado ativos)")
                : tr("Modo: IA via codebit_browser")}
            </span>
            {state.lastAction && (
              <span className="truncate" title={state.lastAction}>
                · {state.lastAction}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
