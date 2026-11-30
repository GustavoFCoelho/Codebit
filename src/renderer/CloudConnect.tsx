import { useEffect, useState } from "react";
import {
  Cloud,
  CloudOff,
  Folder,
  FolderGit2,
  ArrowUp,
  LoaderCircle,
  Power,
  RefreshCw,
  CheckCircle2,
  X,
} from "lucide-react";
import {
  api,
  connectRemote,
  disconnectRemote,
  getRemoteConfig,
  hasDesktopShell,
  isRemoteConnected,
  testRemoteConnection,
} from "./api";
import { tr, useLanguage } from "./i18n";
import type { RemoteDirListing, RemoteServerInfo } from "../shared/types";

function formatUptime(sec: number) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}min`;
  return `${Math.max(1, m)} min`;
}

export function CloudConnectModal({
  open,
  serverInfo,
  onClose,
  onConnected,
}: {
  open: boolean;
  serverInfo?: RemoteServerInfo;
  onClose: () => void;
  onConnected: () => void;
}) {
  useLanguage();
  const initial = getRemoteConfig();
  const [url, setUrl] = useState(initial.url || "http://codebit-colab:4789");
  const [token, setToken] = useState(initial.token || "");
  const [label, setLabel] = useState(initial.label || "Colab G4");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [probed, setProbed] = useState<RemoteServerInfo | undefined>(serverInfo);

  useEffect(() => {
    if (!open) return;
    const cfg = getRemoteConfig();
    if (cfg.url) setUrl(cfg.url);
    if (cfg.token) setToken(cfg.token);
    if (cfg.label) setLabel(cfg.label);
    setProbed(serverInfo);
    setError("");
    setNotice("");
  }, [open, serverInfo]);

  if (!open) return null;

  const connected = isRemoteConnected();
  const desktop = hasDesktopShell();

  async function handleTest() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const info = await testRemoteConnection(url, token);
      setProbed(info);
      setNotice(
        tr("Conexão verificada: {host} ({platform})", {
          host: info.hostname,
          platform: info.platform,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConnect() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const info = await testRemoteConnection(url, token);
      setProbed(info);
      connectRemote(url, token, label || info.hostname);
      onConnected();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleDisconnect() {
    disconnectRemote();
    onConnected();
    onClose();
  }

  async function handleStopRemote() {
    if (
      !window.confirm(
        tr(
          "Deseja salvar o backup no Google Drive e desligar a VM Colab agora? Isso encerra o consumo de Compute Units.",
        ),
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const res = await api<{ stopping: boolean; message: string }>(
        "server.stopRemote",
      );
      setNotice(res.message);
      if (desktop) {
        setTimeout(() => {
          disconnectRemote();
          onConnected();
        }, 1500);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card cloud-modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Conectar à Nuvem (VM Tailscale)")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="cloud-modal-title">
            <Cloud size={18} />
            <h2>{tr("Nuvem · VM Colab / Tailscale")}</h2>
          </div>
          <button
            className="icon"
            aria-label={tr("Fechar")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <p className="muted-note">
          {tr(
            "Conecte o Codebit Desktop ao codebit-server rodando na sua VM Colab G4 pela rede privada Tailscale. Os CLIs (Antigravity, Claude e Codex), projetos e GPU rodam na nuvem.",
          )}
        </p>

        {probed && (
          <div className="cloud-info-box">
            <div>
              <strong>{probed.hostname}</strong> · {probed.platform}/{probed.arch} · v
              {probed.version}
            </div>
            {probed.gpu && (
              <div className="cloud-gpu-line">GPU: {probed.gpu}</div>
            )}
            <div className="cloud-meta-line">
              {tr("Ligada há {uptime}", {
                uptime: formatUptime(probed.uptimeSec),
              })}{" "}
              ·{" "}
              {tr("{count} tarefas ativas", { count: probed.activeTasks })} ·{" "}
              {probed.workspaceDir}
            </div>
          </div>
        )}

        <label className="cloud-field">
          <span>{tr("Nome do servidor")}</span>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Colab G4"
          />
        </label>

        <label className="cloud-field">
          <span>{tr("Endereço Tailscale do codebit-server")}</span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://codebit-colab:4789 ou http://100.x.y.z:4789"
          />
        </label>

        <label className="cloud-field">
          <span>{tr("Token de acesso (Bearer)")}</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={tr("Cole o token exibido no notebook do Colab")}
          />
        </label>

        {error && <div className="cloud-feedback error">{error}</div>}
        {notice && (
          <div className="cloud-feedback ok">
            <CheckCircle2 size={14} />
            <span>{notice}</span>
          </div>
        )}

        <div className="cloud-modal-actions">
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => void handleTest()}
          >
            {busy ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <RefreshCw size={14} />
            )}
            {tr("Testar conexão")}
          </button>

          {connected && probed?.canStopRemote && (
            <button
              type="button"
              className="quiet danger-text"
              disabled={busy}
              onClick={() => void handleStopRemote()}
            >
              <Power size={14} />
              {tr("Desligar VM (stop.sh)")}
            </button>
          )}

          <div className="spacer" />

          {connected && desktop && (
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={handleDisconnect}
            >
              <CloudOff size={14} />
              {tr("Voltar ao Local")}
            </button>
          )}

          <button
            type="button"
            className="primary"
            disabled={busy || !url.trim() || !token.trim()}
            onClick={() => void handleConnect()}
          >
            <Cloud size={14} />
            {connected ? tr("Reconectar") : tr("Conectar à Nuvem")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function RemoteFolderModal({
  open,
  onClose,
  onSelect,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  // Creates a project by name; the server picks (and owns) the folder.
  onCreate: (name: string) => Promise<void>;
}) {
  useLanguage();
  const [listing, setListing] = useState<RemoteDirListing>();
  const [manualPath, setManualPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Where the server keeps projects created by name; absent when it has no such folder.
  const [projectsDir, setProjectsDir] = useState<string>();
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  async function create() {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setError("");
    try {
      await onCreate(name);
      setNewName("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function load(target?: string) {
    setBusy(true);
    setError("");
    try {
      const data = await api<RemoteDirListing>("workspace.browse", {
        path: target,
      });
      setListing(data);
      setManualPath(data.path);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    void load();
    setNewName("");
    void api<RemoteServerInfo>("server.info")
      .then((info) => setProjectsDir(info.projectsDir || undefined))
      .catch(() => setProjectsDir(undefined));
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card cloud-modal"
        role="dialog"
        aria-modal="true"
        aria-label={projectsDir ? tr("Adicionar projeto na VM") : tr("Abrir pasta na VM")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="cloud-modal-title">
            <Folder size={18} />
            <h2>
              {projectsDir ? tr("Adicionar projeto na VM") : tr("Abrir pasta na VM")}
            </h2>
          </div>
          <button
            className="icon"
            aria-label={tr("Fechar")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        {projectsDir && (
          <div className="remote-new-project">
            <strong>{tr("Novo projeto")}</strong>
            <div className="remote-path-bar">
              <input
                type="text"
                className="plain"
                value={newName}
                maxLength={60}
                autoFocus
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void create();
                }}
                placeholder={tr("Nome do projeto")}
                aria-label={tr("Nome do projeto")}
              />
              <button
                type="button"
                className="primary compact"
                disabled={creating || !newName.trim()}
                onClick={() => void create()}
              >
                {creating && <LoaderCircle size={13} className="spin" />}
                {tr("Criar projeto")}
              </button>
            </div>
            <p className="help">
              {tr(
                "O Codebit cria a pasta no Google Drive. Ela guarda só as entregas: os agentes trabalham na pasta temporária da conversa e colocam no projeto apenas os arquivos finais.",
              )}
            </p>
            <div className="remote-divider">
              {tr("ou abra uma pasta que já existe na VM")}
            </div>
          </div>
        )}

        <div className="remote-path-bar">
          <button
            type="button"
            className="quiet compact"
            disabled={busy || !listing?.parent}
            onClick={() => listing?.parent && void load(listing.parent)}
            title={tr("Pasta anterior")}
          >
            <ArrowUp size={14} />
          </button>
          <input
            type="text"
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void load(manualPath);
            }}
            placeholder="/content/workspace"
          />
          <button
            type="button"
            className="quiet compact"
            disabled={busy}
            onClick={() => void load(manualPath)}
          >
            {tr("Ir")}
          </button>
        </div>

        {error && <div className="cloud-feedback error">{error}</div>}

        <div className="remote-dir-list">
          {busy && !listing ? (
            <div className="remote-dir-empty">
              <LoaderCircle size={15} className="spin" /> {tr("Carregando…")}
            </div>
          ) : listing?.entries.length ? (
            listing.entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                className="remote-dir-item"
                onClick={() => void load(entry.path)}
              >
                {entry.isGit ? (
                  <FolderGit2 size={15} />
                ) : (
                  <Folder size={15} />
                )}
                <span>{entry.name}</span>
                {entry.isGit && <span className="badge">git</span>}
              </button>
            ))
          ) : (
            <div className="remote-dir-empty">
              {tr("Nenhuma subpasta aqui.")}
            </div>
          )}
        </div>

        <div className="cloud-modal-actions">
          <button type="button" className="quiet" onClick={onClose}>
            {tr("Cancelar")}
          </button>
          <div className="spacer" />
          <button
            type="button"
            className="primary"
            disabled={!manualPath.trim()}
            onClick={() => onSelect(manualPath.trim())}
          >
            {tr("Abrir esta pasta")}
          </button>
        </div>
      </div>
    </div>
  );
}
