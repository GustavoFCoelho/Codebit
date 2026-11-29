import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Gauge,
  GitBranch,
  HardDrive,
  KeyRound,
  LoaderCircle,
  MemoryStick,
  Play,
  Plug,
  Power,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  TriangleAlert,
  Upload,
  Wifi,
  Zap,
} from "lucide-react";
import {
  api,
  connectRemote,
  disconnectRemote,
  getRemoteConfig,
  hasDesktopShell,
  isRemoteConnected,
  onAppEvent,
} from "./api";
import { tr, useLanguage } from "./i18n";
import { Switch } from "./parts";
import type {
  ColabBootResult,
  ColabGpuType,
  ColabLocalAssetPaths,
  ColabState,
  MachineTelemetry,
  MobileBridgeInfo,
  RemoteServerInfo,
} from "../shared/types";

const GPU_OPTIONS: { id: ColabGpuType; label: string; hint: string }[] = [
  { id: "G4", label: "G4 · RTX PRO 6000", hint: "96 GB VRAM" },
  { id: "L4", label: "L4 · Ada", hint: "24 GB VRAM" },
  { id: "A100", label: "A100 · Ampere", hint: "40–80 GB VRAM" },
  { id: "H100", label: "H100 · Hopper", hint: "80 GB VRAM" },
  { id: "T4", label: "T4 · Turing", hint: "16 GB VRAM" },
  { id: "CPU", label: "CPU", hint: "Sem GPU" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function formatGiBFromMiB(mib: number): string {
  return `${(mib / 1024).toFixed(1)} GiB`;
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}min`;
  return `${Math.max(1, m)} min`;
}

function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0 min";
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m}min`;
  return `${m} min`;
}

function pct(used: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

function meterTone(percent: number): string {
  if (percent >= 88) return "high";
  if (percent >= 68) return "mid";
  return "";
}

function QrBox({
  value,
  label,
  large,
  onZoom,
}: {
  value: string;
  label: string;
  large?: boolean;
  onZoom?: () => void;
}) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    if (!value) {
      setSrc("");
      return;
    }
    void QRCode.toString(value, {
      type: "svg",
      margin: 3,
      errorCorrectionLevel: value.length > 220 ? "L" : "M",
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((svg) => {
        if (active) {
          setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        }
      })
      .catch(() => {
        if (active) setSrc("");
      });
    return () => {
      active = false;
    };
  }, [value]);

  if (!src) {
    return (
      <div className="qr-placeholder">
        <QrCode size={32} />
      </div>
    );
  }
  return (
    <img
      className={`qr-image ${large ? "large" : ""} ${onZoom ? "zoomable" : ""}`}
      src={src}
      alt={label}
      title={onZoom ? tr("Clique para ampliar o QR Code") : undefined}
      onClick={onZoom}
    />
  );
}

export function CloudMonitor({
  remoteActive,
  remoteInfo,
  colab,
  onColabChange,
  onConnected,
  onOpenCloudModal,
}: {
  remoteActive: boolean;
  remoteInfo?: RemoteServerInfo;
  colab?: ColabState;
  onColabChange: (next: ColabState) => void;
  onConnected: () => void;
  onOpenCloudModal: () => void;
}) {
  useLanguage();
  const desktop = hasDesktopShell();
  const [telemetry, setTelemetry] = useState<MachineTelemetry>();
  const [telemetryError, setTelemetryError] = useState("");
  const [bridge, setBridge] = useState<MobileBridgeInfo>();
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  }>();
  const [authCode, setAuthCode] = useState("");
  const [selectedGpu, setSelectedGpu] = useState<ColabGpuType>(
    colab?.config.gpu ?? "G4",
  );
  const [highMem, setHighMem] = useState<boolean>(
    colab?.config.highMem ?? false,
  );
  const [fallbackGpu, setFallbackGpu] = useState<boolean>(
    colab?.config.fallbackGpu ?? true,
  );
  const [showBootConfig, setShowBootConfig] = useState(false);
  const [tsHostname, setTsHostname] = useState(
    colab?.config.tsHostname ?? "codebit-colab",
  );
  const [idleMinutes, setIdleMinutes] = useState(
    String(colab?.config.idleMinutes ?? 60),
  );
  const [branch, setBranch] = useState(colab?.config.branch ?? "main");
  const [rcloneConf, setRcloneConf] = useState("");
  const [showDriveOAuth, setShowDriveOAuth] = useState(false);
  const [driveClientId, setDriveClientId] = useState("");
  const [driveClientSecret, setDriveClientSecret] = useState("");
  const [tsAuthKey, setTsAuthKey] = useState("");
  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [bootResult, setBootResult] = useState<ColabBootResult>();
  const [copiedKey, setCopiedKey] = useState("");
  const [qrTab, setQrTab] = useState<"vm" | "bridge" | "autonomous" | "apk">("vm");
  const [autonomousQr, setAutonomousQr] = useState("");
  const [autonomousError, setAutonomousError] = useState("");
  const [bundleNonce, setBundleNonce] = useState(0);
  const [zoomQr, setZoomQr] = useState(false);
  const [syncSmithbox, setSyncSmithbox] = useState(true);
  const [syncQuadro, setSyncQuadro] = useState(true);
  const [syncEldenRing, setSyncEldenRing] = useState(true);
  const [showAssetPaths, setShowAssetPaths] = useState(false);
  const [erGamePath, setErGamePath] = useState(
    "D:\\SteamLibrary\\steamapps\\common\\ELDEN RING\\Game",
  );
  const [smithboxPath, setSmithboxPath] = useState("");
  const [videoWorksPath, setVideoWorksPath] = useState("D:\\Video Works");
  const [generatedLocalPath, setGeneratedLocalPath] = useState(
    "D:\\AI\\GameDev\\generated-assets",
  );
  const assetLogRef = useRef<HTMLPreElement>(null);
  const APK_RELEASE_URL =
    "https://github.com/GustavoFCoelho/Codebit/releases/download/android-latest/Codebit-Android.apk";
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (!colab) return;
    setSelectedGpu(colab.config.gpu);
    setHighMem(colab.config.highMem);
    setFallbackGpu(colab.config.fallbackGpu);
    setTsHostname(colab.config.tsHostname);
    setIdleMinutes(String(colab.config.idleMinutes));
    setBranch(colab.config.branch);
  }, [
    colab?.config.gpu,
    colab?.config.highMem,
    colab?.config.fallbackGpu,
    colab?.config.tsHostname,
    colab?.config.idleMinutes,
    colab?.config.branch,
  ]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [colab?.bootLog.length]);

  useEffect(() => {
    if (assetLogRef.current) {
      assetLogRef.current.scrollTop = assetLogRef.current.scrollHeight;
    }
  }, [colab?.assetSync?.log.length]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void api<ColabLocalAssetPaths>("colab.assets.paths")
      .then((p) => {
        if (!active) return;
        setErGamePath(p.erGamePath);
        setSmithboxPath(p.smithboxPath);
        setVideoWorksPath(p.videoWorksPath);
        setGeneratedLocalPath(p.generatedLocalPath);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [desktop]);

  const loadTelemetry = useCallback(async () => {
    try {
      const data = await api<MachineTelemetry>("server.telemetry");
      setTelemetry(data);
      setTelemetryError("");
    } catch (e) {
      setTelemetryError((e as Error).message);
    }
  }, []);

  const loadBridge = useCallback(async () => {
    try {
      const info = await api<MobileBridgeInfo>("mobile.info");
      setBridge(info);
    } catch {
      /* Ignore when not supported by headless server. */
    }
  }, []);

  const refreshColab = useCallback(async () => {
    setBusy("refresh");
    setFeedback(undefined);
    try {
      const st = await api<ColabState>("colab.refresh");
      onColabChange(st);
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }, [onColabChange]);

  useEffect(() => {
    void loadTelemetry();
    void loadBridge();
    void api<ColabState>("colab.state")
      .then((st) => {
        onColabChange(st);
        if (st.cliInstalled) {
          return api<ColabState>("colab.refresh").then(onColabChange);
        }
      })
      .catch(() => {});

    const teleTimer = setInterval(() => void loadTelemetry(), 4000);
    const cuTimer = setInterval(() => {
      void api<ColabState>("colab.refresh")
        .then(onColabChange)
        .catch(() => {});
    }, 60_000);

    const unsub = onAppEvent((ev) => {
      if (ev.type === "colab") onColabChange(ev.state);
    });

    return () => {
      clearInterval(teleTimer);
      clearInterval(cuTimer);
      unsub();
    };
  }, [loadTelemetry, loadBridge, onColabChange, remoteActive]);

  const copyText = (key: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((k) => (k === key ? "" : k)), 1800);
    });
  };

  async function handleStartAuth() {
    setBusy("auth");
    setFeedback(undefined);
    try {
      const res = await api<{ url?: string; alreadyAuthenticated: boolean }>(
        "colab.auth.start",
      );
      if (res.alreadyAuthenticated) {
        const st = await api<ColabState>("colab.refresh");
        onColabChange(st);
        setFeedback({
          kind: "ok",
          text: tr("Conta Google Colab já autenticada."),
        });
      } else {
        setFeedback({
          kind: "ok",
          text: tr(
            "Autorize no navegador que foi aberto e cole o código abaixo.",
          ),
        });
      }
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleCompleteAuth() {
    if (!authCode.trim()) return;
    setBusy("auth-complete");
    setFeedback(undefined);
    try {
      const st = await api<ColabState>("colab.auth.complete", {
        code: authCode.trim(),
      });
      onColabChange(st);
      setAuthCode("");
      setFeedback({
        kind: "ok",
        text: tr("Conta Google Colab conectada com sucesso!"),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveBootConfig() {
    setBusy("save-config");
    setFeedback(undefined);
    try {
      const st = await api<ColabState>("colab.config.save", {
        gpu: selectedGpu,
        highMem,
        fallbackGpu,
        tsHostname: tsHostname.trim() || "codebit-colab",
        idleMinutes: Number(idleMinutes) || 0,
        branch: branch.trim() || "main",
        ...(rcloneConf.trim() ? { rcloneConf: rcloneConf.trim() } : {}),
        ...(tsAuthKey.trim() ? { tsAuthKey: tsAuthKey.trim() } : {}),
        ...(vaultPassphrase.trim()
          ? { vaultPassphrase: vaultPassphrase.trim() }
          : {}),
        ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
      });
      onColabChange(st);
      setRcloneConf("");
      setTsAuthKey("");
      setVaultPassphrase("");
      setGithubToken("");
      setBundleNonce((n) => n + 1);
      setFeedback({
        kind: "ok",
        text: tr("Configurações de boot da VM salvas com criptografia."),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleClearSecret(
    field:
      | "clearRcloneConf"
      | "clearTsAuthKey"
      | "clearVaultPassphrase"
      | "clearGithubToken",
  ) {
    setBusy("save-config");
    try {
      const st = await api<ColabState>("colab.config.save", { [field]: true });
      onColabChange(st);
      setBundleNonce((n) => n + 1);
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function flushPendingBootConfig() {
    const hasPendingSecrets =
      !!rcloneConf.trim() ||
      !!tsAuthKey.trim() ||
      !!vaultPassphrase.trim() ||
      !!githubToken.trim();
    const st = await api<ColabState>("colab.config.save", {
      gpu: selectedGpu,
      highMem,
      fallbackGpu,
      tsHostname: tsHostname.trim() || "codebit-colab",
      idleMinutes: Number(idleMinutes) || 0,
      branch: branch.trim() || "main",
      ...(rcloneConf.trim() ? { rcloneConf: rcloneConf.trim() } : {}),
      ...(tsAuthKey.trim() ? { tsAuthKey: tsAuthKey.trim() } : {}),
      ...(vaultPassphrase.trim()
        ? { vaultPassphrase: vaultPassphrase.trim() }
        : {}),
      ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
    });
    onColabChange(st);
    if (hasPendingSecrets) {
      setRcloneConf("");
      setTsAuthKey("");
      setVaultPassphrase("");
      setGithubToken("");
    }
    return st;
  }

  async function handleStartVm() {
    setBusy("start-vm");
    setFeedback(undefined);
    setBootResult(undefined);
    try {
      await flushPendingBootConfig();
      // The phone or another PC may have started a VM since the last refresh:
      // joining it avoids renting, and paying for, a second one.
      const fresh = await api<ColabState>("colab.refresh").catch(
        () => undefined,
      );
      if (fresh) onColabChange(fresh);
      const running = fresh?.sessions[0];
      if (
        running &&
        !window.confirm(
          tr(
            "Já existe uma VM {gpu} ligada na sua conta Google Colab. Deseja ligar OUTRA VM mesmo assim (Compute Units em dobro)? Cancele para conectar à que já está ligada.",
            { gpu: running.hardware },
          ),
        )
      ) {
        await handleAttachVm(running.name, running.endpoint);
        return;
      }
      const res = await api<ColabBootResult>("colab.startVm", {
        gpu: selectedGpu,
        highMem,
        fallbackGpu,
      });
      setBootResult(res);
      if (desktop && res.url && res.token) {
        connectRemote(res.url, res.token, `Colab ${res.gpu.split(" ")[0]}`);
        onConnected();
        setFeedback({
          kind: "ok",
          text: tr("VM {gpu} ligada e conectada automaticamente!", {
            gpu: res.gpu,
          }),
        });
      } else {
        setFeedback({
          kind: "ok",
          text: tr(
            "VM {gpu} ligada com sucesso! Abra o link direto da VM abaixo.",
            { gpu: res.gpu },
          ),
        });
      }
      void loadTelemetry();
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleRestartService(
    sessionName = "codebit",
    endpoint?: string,
  ) {
    setBusy("restart-service");
    setFeedback(undefined);
    setBootResult(undefined);
    try {
      await flushPendingBootConfig();
      const res = await api<ColabBootResult>("colab.restartService", {
        sessionName,
        ...(endpoint ? { endpoint } : {}),
      });
      setBootResult(res);
      if (desktop && res.url && res.token) {
        connectRemote(res.url, res.token, `Colab ${res.gpu.split(" ")[0]}`);
        onConnected();
        setFeedback({
          kind: "ok",
          text: tr(
            "Serviço reiniciado na VM ({gpu}) mantendo a GPU alocada! Drive e dados recarregados.",
            { gpu: res.gpu },
          ),
        });
      } else {
        setFeedback({
          kind: "ok",
          text: tr("Serviço reiniciado na VM ({gpu}) com sucesso!", {
            gpu: res.gpu,
          }),
        });
      }
      void loadTelemetry();
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  // Connects to a VM that is already on, whoever started it (this PC, the
  // phone, another PC), without restarting anything on it.
  async function handleAttachVm(sessionName = "codebit", endpoint?: string) {
    setBusy(`attach-${endpoint || sessionName}`);
    setFeedback(undefined);
    setBootResult(undefined);
    try {
      const res = await api<ColabBootResult>("colab.attachVm", {
        sessionName,
        ...(endpoint ? { endpoint } : {}),
      });
      setBootResult(res);
      if (desktop && res.url && res.token) {
        connectRemote(res.url, res.token, `Colab ${res.gpu.split(" ")[0]}`);
        onConnected();
        setFeedback(
          res.vmProtected === false
            ? {
                kind: "error",
                text: tr(
                  "Conectado à VM {gpu}, mas ela está sem proteção contra a ociosidade do Colab e pode ser recolhida em cerca de 20 minutos. Use Reiniciar serviço (manter VM).",
                  { gpu: res.gpu },
                ),
              }
            : {
                kind: "ok",
                text: tr(
                  "Conectado à VM {gpu} que já estava ligada, sem reiniciar o serviço.",
                  { gpu: res.gpu },
                ),
              },
        );
      } else {
        setFeedback({
          kind: "ok",
          text: tr("VM {gpu} localizada! Abra o link direto da VM abaixo.", {
            gpu: res.gpu,
          }),
        });
      }
      void loadTelemetry();
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleStopVm(sessionName = "codebit", endpoint?: string) {
    const displayName =
      sessionName === "?" ? endpoint || "Colab" : sessionName;
    if (
      !window.confirm(
        tr(
          "Deseja salvar o backup no Google Drive e desligar a VM '{name}' agora? Isso encerra imediatamente o consumo de Compute Units.",
          { name: displayName },
        ),
      )
    ) {
      return;
    }
    const stopKey = `stop-${endpoint || sessionName}`;
    setBusy(stopKey);
    setFeedback(undefined);
    const shouldDisconnectRemote =
      sessionName === "codebit" ||
      sessionName === "?" ||
      (colab?.sessions.length ?? 0) <= 1;
    try {
      // The VM backs itself up and releases itself; the Colab API is only the
      // fallback, so it never cuts that backup short.
      let selfStopping = false;
      if (remoteActive && remoteInfo?.canStopRemote && shouldDisconnectRemote) {
        selfStopping = await api("server.stopRemote")
          .then(() => true)
          .catch(() => false);
      }
      if (desktop && remoteActive && shouldDisconnectRemote) {
        disconnectRemote();
        onConnected();
      }
      const st = await api<ColabState>("colab.stopVm", {
        sessionName,
        ...(endpoint ? { endpoint } : {}),
        ...(selfStopping ? { selfStopping: true } : {}),
      });
      onColabChange(st);
      setFeedback({
        kind: "ok",
        text: tr("VM '{name}' encerrada no Google Colab.", {
          name: displayName,
        }),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleAuthorizeRclone() {
    setBusy("rclone-auth");
    setFeedback({
      kind: "ok",
      text: tr(
        "Abrindo login oficial do Google Drive no navegador… Conclua a autorização para salvar automaticamente o RCLONE_CONF.",
      ),
    });
    try {
      const res = await api<{
        ok: boolean;
        state: ColabState;
        freeBytes?: number;
        totalBytes?: number;
        error?: string;
      }>("colab.rclone.authorize", {
        ...(driveClientId.trim() ? { clientId: driveClientId.trim() } : {}),
        ...(driveClientSecret.trim()
          ? { clientSecret: driveClientSecret.trim() }
          : {}),
      });
      onColabChange(res.state);
      setRcloneConf("");
      setDriveClientSecret("");
      setBundleNonce((n) => n + 1);
      if (res.ok) {
        const quota =
          res.freeBytes !== undefined
            ? ` (${formatBytes(res.freeBytes)} livres)`
            : "";
        setFeedback({
          kind: "ok",
          text: tr(
            "Google Drive conectado e validado{quota}! Se usar o APK autônomo, escaneie o QR novamente para atualizar no celular.",
            { quota },
          ),
        });
      } else {
        setFeedback({
          kind: "error",
          text:
            res.error ||
            tr("Token salvo, mas o teste do Google Drive retornou erro."),
        });
      }
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleTestRclone() {
    setBusy("rclone-test");
    setFeedback(undefined);
    try {
      const res = await api<{
        ok: boolean;
        remote?: string;
        freeBytes?: number;
        totalBytes?: number;
        error?: string;
      }>("colab.rclone.test", {
        rcloneConf: rcloneConf.trim() || undefined,
      });
      if (res.ok) {
        const quota =
          res.freeBytes !== undefined
            ? ` (${formatBytes(res.freeBytes)} livres)`
            : "";
        setFeedback({
          kind: "ok",
          text: tr("Google Drive ({remote}) validado com sucesso{quota}!", {
            remote: res.remote || "gdrive",
            quota,
          }),
        });
      } else {
        setFeedback({
          kind: "error",
          text: res.error || tr("Falha ao validar Google Drive (rclone)."),
        });
      }
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handlePushAssetsToDrive() {
    setFeedback(undefined);
    try {
      const st = await api<ColabState>("colab.assets.push", {
        includeSmithbox: syncSmithbox,
        includeQuadro: syncQuadro,
        includeEldenRing: syncEldenRing,
        erGamePath: erGamePath.trim() || undefined,
        smithboxPath: smithboxPath.trim() || undefined,
        videoWorksPath: videoWorksPath.trim() || undefined,
      });
      onColabChange(st);
      setFeedback({
        kind: "ok",
        text: tr(
          "Pacotes enviados ao Google Drive (MyDrive/CodebitCloud)! Na VM eles montam automaticamente em /content/elden-ring, /content/assets/Smithbox e /content/video-works.",
        ),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    }
  }

  async function handlePullAssetsFromDrive() {
    setFeedback(undefined);
    try {
      const st = await api<ColabState>("colab.assets.pull", {
        videoWorksPath: videoWorksPath.trim() || undefined,
        generatedLocalPath: generatedLocalPath.trim() || undefined,
      });
      onColabChange(st);
      setFeedback({
        kind: "ok",
        text: tr(
          "Novos assets gerados na VM baixados do Google Drive para o PC (sem sobrescrever arquivos mais novos)!",
        ),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    }
  }

  async function handleGitUpdateServer() {
    setBusy("git-update");
    setFeedback(undefined);
    try {
      const res = await api<{ updated: boolean; commit: string; branch: string }>(
        "server.gitUpdate",
      );
      setFeedback({
        kind: "ok",
        text: tr(
          "Servidor atualizado para {branch} ({commit})! Recarregue a interface/app Android para usar o código novo.",
          { branch: res.branch, commit: res.commit },
        ),
      });
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleBridge() {
    if (!bridge) return;
    setBusy("bridge");
    setFeedback(undefined);
    try {
      const next = await api<MobileBridgeInfo>("mobile.toggle", {
        enabled: !bridge.enabled,
      });
      setBridge(next);
      if (next.running) setQrTab("bridge");
    } catch (e) {
      setFeedback({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const remoteCfg = getRemoteConfig();
  const vmMobileUrl = useMemo(() => {
    if (bootResult?.url && bootResult?.token) {
      return `${bootResult.url}/?token=${encodeURIComponent(bootResult.token)}`;
    }
    if (remoteCfg.url && remoteCfg.token) {
      return `${remoteCfg.url}/?token=${encodeURIComponent(remoteCfg.token)}`;
    }
    return "";
  }, [bootResult, remoteCfg.url, remoteCfg.token]);

  const bridgeMobileUrl = useMemo(() => {
    if (!bridge?.running || !bridge.token || !bridge.urls.length) return "";
    return `${bridge.urls[0]}/?token=${encodeURIComponent(bridge.token)}`;
  }, [bridge]);

  const activeQrUrl =
    qrTab === "vm"
      ? vmMobileUrl
      : qrTab === "bridge"
        ? bridgeMobileUrl
        : qrTab === "autonomous"
          ? autonomousQr
          : APK_RELEASE_URL;

  useEffect(() => {
    if (qrTab !== "autonomous" || !desktop) return;
    let active = true;
    setAutonomousError("");
    void api<{ uri: string }>("colab.exportMobileBundle")
      .then((res) => {
        if (active) {
          setAutonomousQr(res.uri);
          setAutonomousError("");
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setAutonomousQr("");
          setAutonomousError(
            err instanceof Error
              ? err.message
              : tr("Reinicie o Codebit Desktop para gerar o QR autônomo."),
          );
        }
      });
    return () => {
      active = false;
    };
  }, [
    qrTab,
    desktop,
    bundleNonce,
    colab?.config.hasRcloneConf,
    colab?.config.hasTsAuthKey,
    colab?.config.hasVaultPassphrase,
  ]);

  useEffect(() => {
    if (qrTab === "vm" && !vmMobileUrl && bridgeMobileUrl) {
      setQrTab("bridge");
    } else if (qrTab === "bridge" && !bridgeMobileUrl && vmMobileUrl) {
      setQrTab("vm");
    }
  }, [qrTab, vmMobileUrl, bridgeMobileUrl]);

  const sessionBurned =
    colab?.usage &&
    colab.sessionStartBalance !== undefined &&
    colab.usage.assignmentsCount > 0
      ? Math.max(0, colab.sessionStartBalance - colab.usage.currentBalance)
      : undefined;

  const balanceTone =
    colab?.usage && colab.usage.currentBalance < 20
      ? "danger"
      : colab?.usage && colab.usage.currentBalance < 60
        ? "warn"
        : "good";

  const ramPct = telemetry
    ? pct(telemetry.memUsedBytes, telemetry.memTotalBytes)
    : 0;
  const diskPct = telemetry
    ? pct(telemetry.diskUsedBytes, telemetry.diskTotalBytes)
    : 0;
  const vramPct = telemetry?.gpu
    ? pct(telemetry.gpu.memUsedMiB, telemetry.gpu.memTotalMiB)
    : 0;

  return (
    <div className="cloud-monitor">
      <div className="cm-head">
        <div>
          <h2>
            <Cloud size={20} />
            {tr("Nuvem, VM Colab & Celular")}
          </h2>
          <p>
            {tr(
              "Ligue ou desligue sua VM Colab em 1 clique, acompanhe Compute Units e GPU em tempo real e pareie o celular via PWA.",
            )}
          </p>
        </div>
        <div className="cm-head-actions">
          <span
            className={`cm-env-pill ${remoteActive ? "is-remote" : "is-local"}`}
          >
            <span className={`status-dot ${remoteActive ? "pulse" : ""}`} />
            {remoteActive
              ? tr("Conectado na VM · {host}", {
                  host: remoteInfo?.hostname || remoteCfg.label || "Colab",
                })
              : tr("Workspace local")}
          </span>
          <button
            type="button"
            className="quiet compact"
            disabled={busy === "refresh"}
            onClick={() => {
              void loadTelemetry();
              void refreshColab();
            }}
          >
            <RefreshCw
              size={14}
              className={busy === "refresh" ? "spin" : ""}
            />
            {tr("Atualizar")}
          </button>
          {remoteActive && (
            <button
              type="button"
              className="quiet compact"
              disabled={busy === "git-update"}
              title={tr("Baixar último commit do Git e recompilar a interface na VM")}
              onClick={() => void handleGitUpdateServer()}
            >
              {busy === "git-update" ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <GitBranch size={14} />
              )}
              {tr("Atualizar VM do Git")}
            </button>
          )}
          {desktop && (
            <button
              type="button"
              className="quiet compact"
              onClick={onOpenCloudModal}
            >
              <SlidersHorizontal size={14} />
              {tr("Conexão manual")}
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`cm-banner ${feedback.kind}`}>
          {feedback.kind === "ok" ? (
            <CheckCircle2 size={15} />
          ) : (
            <TriangleAlert size={15} />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* SECTION 1: COLAB VM 1-CLICK + COMPUTE UNITS */}
      <section className="cm-card">
        <div className="cm-card-head">
          <div className="cm-card-title">
            <Zap size={17} />
            <h3>{tr("Google Colab · Compute Units & Controle da VM")}</h3>
          </div>
          {colab?.cliInstalled && (
            <span className="cm-muted-badge">
              {colab.cliVersion || "google-colab-cli"}
            </span>
          )}
        </div>

        {/* Compute Units KPI Strip */}
        {colab?.authenticated && colab.usage && (
          <div className="cm-cu-grid">
            <div className={`cm-kpi ${balanceTone}`}>
              <span className="cm-kpi-label">{tr("Compute Units disponíveis")}</span>
              <strong className="cm-kpi-value">
                {colab.usage.currentBalance.toFixed(1)} <small>CU</small>
              </strong>
              <span className="cm-kpi-sub">
                {tr("Atualizado às {time}", {
                  time: new Date(colab.usage.checkedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                })}
              </span>
            </div>

            <div className="cm-kpi">
              <span className="cm-kpi-label">{tr("Consumo atual")}</span>
              <strong className="cm-kpi-value">
                {colab.usage.consumptionRateHourly.toFixed(1)}{" "}
                <small>CU/h</small>
              </strong>
              <span className="cm-kpi-sub">
                {colab.usage.consumptionRateHourly > 0
                  ? tr("Cobrança ativa no Colab")
                  : tr("Nenhuma GPU cobrando")}
              </span>
            </div>

            <div className="cm-kpi">
              <span className="cm-kpi-label">{tr("Autonomia estimada")}</span>
              <strong className="cm-kpi-value">
                {colab.usage.estimatedHoursLeft !== undefined
                  ? formatHours(colab.usage.estimatedHoursLeft)
                  : "—"}
              </strong>
              <span className="cm-kpi-sub">
                {sessionBurned !== undefined
                  ? tr("Sessão atual: ~{cu} CU", {
                      cu: sessionBurned.toFixed(1),
                    })
                  : tr("Sem gasto ativo")}
              </span>
            </div>

            <div
              className={`cm-kpi ${colab.usage.assignmentsCount > 1 ? "warn" : ""}`}
            >
              <span className="cm-kpi-label">{tr("VMs ativas na conta")}</span>
              <strong className="cm-kpi-value">
                {colab.usage.assignmentsCount}
              </strong>
              <span className="cm-kpi-sub">
                {colab.usage.assignmentsCount > 1
                  ? tr("Atenção: mais de 1 VM aberta")
                  : colab.usage.assignmentsCount === 1
                    ? tr("1 runtime alocado")
                    : tr("Tudo desligado")}
              </span>
            </div>
          </div>
        )}

        {/* CLI Missing or Unauthenticated */}
        {!colab?.cliInstalled ? (
          <div className="cm-callout">
            <TriangleAlert size={16} />
            <div style={{ flex: 1 }}>
              <strong>{tr("Controle direto da VM disponível no PC Desktop")}</strong>
              <p>
                {tr(
                  "Para ligar/desligar a VM e ler Compute Units direto do celular, conecte-se pela Ponte Mobile do seu PC ou instale google-colab-cli no host.",
                )}
              </p>
            </div>
            <button
              type="button"
              className="quiet compact"
              disabled={busy === "refresh"}
              onClick={() => void refreshColab()}
            >
              <RefreshCw
                size={13}
                className={busy === "refresh" ? "spin" : ""}
              />
              {tr("Verificar novamente")}
            </button>
          </div>
        ) : !colab.authenticated ? (
          <div className="cm-auth-box">
            <div className="cm-auth-info">
              <KeyRound size={18} />
              <div>
                <strong>{tr("Conecte sua conta Google Colab (1 vez)")}</strong>
                <p>
                  {tr(
                    "Usa o google-colab-cli oficial com OAuth2 salvo no Cofre de Credenciais do Windows para consultar Compute Units e ligar sua VM G4 em 1 clique.",
                  )}
                </p>
              </div>
            </div>
            {!colab.authPendingUrl ? (
              <button
                type="button"
                className="primary"
                disabled={busy === "auth"}
                onClick={() => void handleStartAuth()}
              >
                {busy === "auth" ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <ShieldCheck size={15} />
                )}
                {tr("Conectar conta Google Colab")}
              </button>
            ) : (
              <div className="cm-auth-step">
                <div className="cm-auth-link-row">
                  <button
                    type="button"
                    className="quiet compact"
                    onClick={() =>
                      void api("external.open", { url: colab.authPendingUrl })
                    }
                  >
                    <ExternalLink size={14} />
                    {tr("Abrir página de login Google")}
                  </button>
                  <button
                    type="button"
                    className="quiet compact"
                    onClick={() => copyText("oauth", colab.authPendingUrl!)}
                  >
                    {copiedKey === "oauth" ? (
                      <Check size={14} />
                    ) : (
                      <Copy size={14} />
                    )}
                    {tr("Copiar link")}
                  </button>
                </div>
                <div className="cm-auth-code-row">
                  <input
                    type="text"
                    value={authCode}
                    onChange={(e) => setAuthCode(e.target.value)}
                    placeholder={tr(
                      "Cole aqui o código de autorização gerado pelo Google…",
                    )}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleCompleteAuth();
                    }}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={busy === "auth-complete" || !authCode.trim()}
                    onClick={() => void handleCompleteAuth()}
                  >
                    {busy === "auth-complete" ? (
                      <LoaderCircle size={14} className="spin" />
                    ) : (
                      <Check size={14} />
                    )}
                    {tr("Confirmar código")}
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() =>
                      void api<ColabState>("colab.auth.cancel").then(
                        onColabChange,
                      )
                    }
                  >
                    {tr("Cancelar")}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Authenticated: 1-Click Start / Stop Controls */
          <div className="cm-vm-controls">
            {!colab.config.hasRcloneConf && (
              <div className="cm-callout warn">
                <TriangleAlert size={16} />
                <div style={{ flex: 1 }}>
                  <strong>{tr("RCLONE_CONF ainda não salvo no Codebit")}</strong>
                  <p>
                    {tr(
                      "Sem o RCLONE_CONF salvo aqui, o Google Drive não é montado na VM (e os dados salvos no Drive não aparecem). Cole seu RCLONE_CONF nos segredos de boot abaixo.",
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="quiet compact"
                  onClick={() => setShowBootConfig(true)}
                >
                  {tr("Configurar agora")}
                </button>
              </div>
            )}
            <div className="cm-gpu-picker">
              {GPU_OPTIONS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  disabled={colab.booting}
                  className={`cm-gpu-chip ${selectedGpu === g.id ? "selected" : ""}`}
                  onClick={() => setSelectedGpu(g.id)}
                >
                  <strong>{g.label}</strong>
                  <span>{g.hint}</span>
                </button>
              ))}
            </div>

            <div className="cm-vm-action-bar">
              <div className="cm-vm-switches">
                <Switch
                  checked={fallbackGpu}
                  disabled={colab.booting}
                  onChange={setFallbackGpu}
                >
                  {tr("Fallback por VRAM (G4 → A100 → H100 → L4 → T4)")}
                </Switch>
                <Switch
                  checked={highMem}
                  disabled={colab.booting}
                  onChange={setHighMem}
                >
                  {tr("High-RAM")}
                </Switch>
              </div>

              <div className="cm-vm-buttons">
                {!remoteActive && colab.sessions.length > 0 && (
                  <button
                    type="button"
                    className="primary cm-boot-btn"
                    disabled={colab.booting || busy !== null}
                    title={tr(
                      "Entra na VM que já está ligada (por este PC, pelo celular ou por outro PC) sem reiniciar nada nela",
                    )}
                    onClick={() =>
                      void handleAttachVm(
                        colab.sessions[0]?.name || "codebit",
                        colab.sessions[0]?.endpoint,
                      )
                    }
                  >
                    {busy?.startsWith("attach-") ? (
                      <LoaderCircle size={16} className="spin" />
                    ) : (
                      <Plug size={16} />
                    )}
                    {tr("Conectar à VM ativa ({gpu})", {
                      gpu: colab.sessions[0]?.hardware || "Colab",
                    })}
                  </button>
                )}
                <button
                  type="button"
                  className={
                    !remoteActive && colab.sessions.length > 0
                      ? "quiet"
                      : "primary cm-boot-btn"
                  }
                  disabled={colab.booting || busy === "start-vm"}
                  onClick={() => void handleStartVm()}
                >
                  {colab.booting || busy === "start-vm" ? (
                    <LoaderCircle size={16} className="spin" />
                  ) : (
                    <Play size={16} />
                  )}
                  {colab.booting
                    ? colab.bootPhase || tr("Ligando VM…")
                    : tr("Ligar VM ({gpu})", { gpu: selectedGpu })}
                </button>

                {(remoteActive ||
                  (colab.usage?.assignmentsCount ?? 0) > 0 ||
                  colab.sessions.length > 0) && (
                  <>
                    <button
                      type="button"
                      className="quiet"
                      disabled={colab.booting || busy !== null}
                      title={tr(
                        "Re-executa montagem do Drive, git pull e bootstrap.sh na VM já ligada sem perder a GPU",
                      )}
                      onClick={() =>
                        void handleRestartService(
                          colab.sessions[0]?.name || "codebit",
                          colab.sessions[0]?.endpoint,
                        )
                      }
                    >
                      {busy === "restart-service" ? (
                        <LoaderCircle size={15} className="spin" />
                      ) : (
                        <RefreshCw size={15} />
                      )}
                      {tr("Reiniciar serviço (manter VM)")}
                    </button>
                    <button
                      type="button"
                      className="quiet danger-text"
                      disabled={colab.booting || busy !== null}
                      onClick={() =>
                        void handleStopVm(
                          colab.sessions[0]?.name || "codebit",
                          colab.sessions[0]?.endpoint,
                        )
                      }
                    >
                      <Power size={15} />
                      {tr("Desligar VM")}
                    </button>
                  </>
                )}
              </div>
            </div>

            {bootResult && !desktop && (
              <div className="cm-ready-card">
                <Sparkles size={16} />
                <div>
                  <strong>
                    {tr("VM {gpu} pronta no Tailscale!", {
                      gpu: bootResult.gpu,
                    })}
                  </strong>
                  <span>{bootResult.url}</span>
                </div>
                <a
                  className="primary cm-open-vm-link"
                  href={`${bootResult.url}/?token=${encodeURIComponent(bootResult.token)}`}
                >
                  <ExternalLink size={14} />
                  {tr("Abrir VM agora")}
                </a>
              </div>
            )}

            {/* Active Colab sessions list (catches orphaned VMs!) */}
            {colab.sessions.length > 0 && (
              <div className="cm-sessions">
                <div className="cm-subhead">
                  {tr("Sessões ativas na sua conta Google Colab")}
                </div>
                {colab.sessions.map((s) => (
                  <div className="cm-session-row" key={s.endpoint}>
                    <div className="cm-session-info">
                      <span className="status-dot pulse" />
                      <strong>
                        {s.name === "?" ? tr("APK / Externa") : s.name}
                      </strong>
                      <span className="badge">{s.hardware}</span>
                      <span className="cm-muted">{s.shape}</span>
                      <code className="cm-endpoint">{s.endpoint}</code>
                    </div>
                    {!remoteActive && (
                      <button
                        type="button"
                        className="quiet compact"
                        disabled={colab.booting || busy !== null}
                        onClick={() => void handleAttachVm(s.name, s.endpoint)}
                      >
                        {busy === `attach-${s.endpoint}` ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : (
                          <Plug size={13} />
                        )}
                        {tr("Conectar")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="quiet compact danger-text"
                      disabled={busy === `stop-${s.endpoint}`}
                      onClick={() => void handleStopVm(s.name, s.endpoint)}
                    >
                      {busy === `stop-${s.endpoint}` ? (
                        <LoaderCircle size={13} className="spin" />
                      ) : (
                        <Power size={13} />
                      )}
                      {tr("Encerrar")}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Live boot log */}
            {colab.bootLog.length > 0 && (
              <div className="cm-log-wrap">
                <div className="cm-subhead">
                  <Terminal size={13} />
                  {tr("Log de inicialização da VM")}
                </div>
                <pre className="cm-log" ref={logRef}>
                  {colab.bootLog.join("\n")}
                </pre>
              </div>
            )}

            {/* Boot Secrets & Settings Accordion */}
            <div className="cm-accordion">
              <button
                type="button"
                className="cm-accordion-toggle"
                onClick={() => setShowBootConfig((v) => !v)}
              >
                {showBootConfig ? (
                  <ChevronDown size={15} />
                ) : (
                  <ChevronRight size={15} />
                )}
                <span>{tr("Segredos e opções de boot automático")}</span>
                <span className="cm-secret-badges">
                  <span
                    className={`cm-mini-badge ${colab.config.hasRcloneConf ? "ok" : ""}`}
                  >
                    Drive rclone
                  </span>
                  <span
                    className={`cm-mini-badge ${colab.config.hasTsAuthKey ? "ok" : ""}`}
                  >
                    Tailscale
                  </span>
                  <span
                    className={`cm-mini-badge ${colab.config.hasVaultPassphrase ? "ok" : ""}`}
                  >
                    Vault CLIs
                  </span>
                </span>
              </button>

              {showBootConfig && (
                <div className="cm-boot-form">
                  <p className="cm-help">
                    {tr(
                      "Estes valores ficam cifrados no cofre local do Codebit (nunca exibidos em logs) e são injetados na VM quando você clica em Ligar VM.",
                    )}
                  </p>
                  <div className="cm-form-grid">
                    <label className="cm-field">
                      <span>{tr("Hostname Tailscale")}</span>
                      <input
                        type="text"
                        value={tsHostname}
                        onChange={(e) => setTsHostname(e.target.value)}
                        placeholder="codebit-colab"
                      />
                    </label>
                    <label className="cm-field">
                      <span>
                        {tr("Auto-stop sem agente atuando (min, 0 = nunca)")}
                      </span>
                      <input
                        type="number"
                        min={0}
                        max={240}
                        value={idleMinutes}
                        onChange={(e) => setIdleMinutes(e.target.value)}
                      />
                    </label>
                    <label className="cm-field">
                      <span>{tr("Branch do Codebit")}</span>
                      <input
                        type="text"
                        value={branch}
                        onChange={(e) => setBranch(e.target.value)}
                        placeholder="main"
                      />
                    </label>
                  </div>

                  <div className="cm-secret-row">
                    <label className="cm-field">
                      <span>
                        TS_AUTHKEY{" "}
                        {colab.config.hasTsAuthKey && (
                          <em className="cm-ok-tag">
                            {colab.config.tsAuthKeySource === "secrets"
                              ? tr("Via Secrets")
                              : tr("Configurado")}
                          </em>
                        )}
                      </span>
                      <input
                        type="password"
                        value={tsAuthKey}
                        onChange={(e) => setTsAuthKey(e.target.value)}
                        placeholder={
                          colab.config.hasTsAuthKey
                            ? tr("Salvo · preencha apenas para substituir")
                            : "tskey-auth-..."
                        }
                      />
                    </label>
                    {colab.config.tsAuthKeySource === "colab" && (
                      <button
                        type="button"
                        className="icon danger-icon"
                        title={tr("Limpar segredo salvo")}
                        onClick={() => void handleClearSecret("clearTsAuthKey")}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>

                  <div className="cm-secret-row">
                    <label className="cm-field">
                      <span>
                        CODEBIT_VAULT_PASSPHRASE{" "}
                        {colab.config.hasVaultPassphrase && (
                          <em className="cm-ok-tag">
                            {colab.config.vaultPassphraseSource === "secrets"
                              ? tr("Via Secrets")
                              : tr("Configurado")}
                          </em>
                        )}
                      </span>
                      <input
                        type="password"
                        value={vaultPassphrase}
                        onChange={(e) => setVaultPassphrase(e.target.value)}
                        placeholder={
                          colab.config.hasVaultPassphrase
                            ? tr("Salvo · preencha apenas para substituir")
                            : tr("Senha do cofre cli-auth.tar.gz.enc")
                        }
                      />
                    </label>
                    {colab.config.vaultPassphraseSource === "colab" && (
                      <button
                        type="button"
                        className="icon danger-icon"
                        title={tr("Limpar segredo salvo")}
                        onClick={() =>
                          void handleClearSecret("clearVaultPassphrase")
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>

                  <div className="cm-secret-row">
                    <label className="cm-field">
                      <span>
                        GITHUB_TOKEN ({tr("opcional")})
                        {colab.config.hasGithubToken && (
                          <em className="cm-ok-tag">
                            {colab.config.githubTokenSource === "secrets"
                              ? tr("Via Secrets")
                              : tr("Configurado")}
                          </em>
                        )}
                      </span>
                      <input
                        type="password"
                        value={githubToken}
                        onChange={(e) => setGithubToken(e.target.value)}
                        placeholder={
                          colab.config.hasGithubToken
                            ? tr("Salvo · preencha apenas para substituir")
                            : "ghp_..."
                        }
                      />
                    </label>
                    {colab.config.githubTokenSource === "colab" && (
                      <button
                        type="button"
                        className="icon danger-icon"
                        title={tr("Limpar segredo salvo")}
                        onClick={() =>
                          void handleClearSecret("clearGithubToken")
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>

                  <div className="cm-secret-row">
                    <label className="cm-field">
                      <span>
                        RCLONE_CONF ({tr("montagem do Drive sem popup")})
                        {colab.config.hasRcloneConf && (
                          <em className="cm-ok-tag">
                            {colab.config.rcloneConfSource === "secrets"
                              ? tr("Via Secrets")
                              : tr("Configurado")}
                          </em>
                        )}
                      </span>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4, marginBottom: 6 }}>
                        <button
                          type="button"
                          className="primary compact"
                          disabled={busy !== null}
                          onClick={() => void handleAuthorizeRclone()}
                        >
                          {busy === "rclone-auth" ? (
                            <LoaderCircle size={13} className="spin" />
                          ) : (
                            <HardDrive size={13} />
                          )}
                          {busy === "rclone-auth"
                            ? tr("Aguardando login no navegador…")
                            : tr("Conectar Google Drive (1 clique)")}
                        </button>
                        {busy === "rclone-auth" ? (
                          <button
                            type="button"
                            className="quiet compact"
                            onClick={() => void api("colab.rclone.cancel")}
                          >
                            {tr("Cancelar")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="quiet compact"
                            disabled={
                              busy !== null ||
                              (!colab.config.hasRcloneConf && !rcloneConf.trim())
                            }
                            onClick={() => void handleTestRclone()}
                          >
                            {busy === "rclone-test" ? (
                              <LoaderCircle size={13} className="spin" />
                            ) : (
                              <CheckCircle2 size={13} />
                            )}
                            {tr("Testar Drive")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="quiet compact"
                          onClick={() => setShowDriveOAuth((v) => !v)}
                        >
                          {showDriveOAuth
                            ? tr("Ocultar client_id próprio")
                            : tr("Usar client_id próprio (Google Cloud)")}
                        </button>
                      </div>
                      {showDriveOAuth && (
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: 8,
                            marginBottom: 8,
                          }}
                        >
                          <input
                            type="text"
                            value={driveClientId}
                            onChange={(e) => setDriveClientId(e.target.value)}
                            placeholder="Google OAuth client_id (.apps.googleusercontent.com)"
                          />
                          <input
                            type="password"
                            value={driveClientSecret}
                            onChange={(e) => setDriveClientSecret(e.target.value)}
                            placeholder="Google OAuth client_secret (GOCSPX-...)"
                          />
                        </div>
                      )}
                      <textarea
                        rows={3}
                        value={rcloneConf}
                        onChange={(e) => setRcloneConf(e.target.value)}
                        placeholder={
                          colab.config.hasRcloneConf
                            ? tr("Salvo · cole novamente apenas para atualizar")
                            : "[gdrive]\ntype = drive\n..."
                        }
                      />
                    </label>
                    {colab.config.rcloneConfSource === "colab" && (
                      <button
                        type="button"
                        className="icon danger-icon"
                        title={tr("Limpar segredo salvo")}
                        onClick={() =>
                          void handleClearSecret("clearRcloneConf")
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>

                  <div className="cm-form-footer">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy === "save-config"}
                      onClick={() => void handleSaveBootConfig()}
                    >
                      {busy === "save-config" && (
                        <LoaderCircle size={14} className="spin" />
                      )}
                      {tr("Salvar configuração de boot")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: LIVE MACHINE OBSERVABILITY */}
      <section className="cm-card">
        <div className="cm-card-head">
          <div className="cm-card-title">
            <Activity size={17} />
            <h3>
              {tr("Observabilidade da Máquina")}{" "}
              {telemetry && (
                <span className="cm-muted-badge">
                  {telemetry.host} · {telemetry.platform}/{telemetry.arch}
                </span>
              )}
            </h3>
          </div>
          {telemetry && (
            <span className="cm-muted">
              {tr("Ligada há {uptime}", {
                uptime: formatDuration(telemetry.uptimeSec),
              })}{" "}
              · {tr("{count} tarefas ativas", { count: telemetry.activeTasks })}
            </span>
          )}
        </div>

        {telemetryError && (
          <div className="cm-banner error">
            <TriangleAlert size={14} />
            <span>{telemetryError}</span>
          </div>
        )}

        {telemetry ? (
          <div className="cm-metrics-grid">
            {/* GPU */}
            <div className="cm-metric-box cm-gpu-box">
              <div className="cm-metric-top">
                <span>
                  <Gauge size={14} /> GPU
                </span>
                <strong>
                  {telemetry.gpu ? telemetry.gpu.name : tr("Sem GPU NVIDIA")}
                </strong>
              </div>
              {telemetry.gpu ? (
                <>
                  <div className="cm-bar-row">
                    <span>{tr("Uso GPU")}</span>
                    <span>{telemetry.gpu.utilPct}%</span>
                  </div>
                  <div className="cm-bar">
                    <div
                      className={`cm-bar-fill ${meterTone(telemetry.gpu.utilPct)}`}
                      style={{ width: `${telemetry.gpu.utilPct}%` }}
                    />
                  </div>
                  <div className="cm-bar-row">
                    <span>VRAM</span>
                    <span>
                      {formatGiBFromMiB(telemetry.gpu.memUsedMiB)} /{" "}
                      {formatGiBFromMiB(telemetry.gpu.memTotalMiB)} ({vramPct}%)
                    </span>
                  </div>
                  <div className="cm-bar">
                    <div
                      className={`cm-bar-fill ${meterTone(vramPct)}`}
                      style={{ width: `${vramPct}%` }}
                    />
                  </div>
                  <div className="cm-gpu-pills">
                    {telemetry.gpu.tempC !== undefined && (
                      <span className="badge">{telemetry.gpu.tempC}°C</span>
                    )}
                    {telemetry.gpu.powerW !== undefined && (
                      <span className="badge">
                        {telemetry.gpu.powerW}W
                        {telemetry.gpu.powerLimitW
                          ? ` / ${telemetry.gpu.powerLimitW}W`
                          : ""}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <p className="cm-muted-note">
                  {tr(
                    "Conecte-se à VM Colab G4 ou a um host com GPU NVIDIA para ver VRAM, temperatura e potência.",
                  )}
                </p>
              )}
            </div>

            {/* RAM */}
            <div className="cm-metric-box">
              <div className="cm-metric-top">
                <span>
                  <MemoryStick size={14} /> RAM
                </span>
                <strong>{ramPct}%</strong>
              </div>
              <div className="cm-bar">
                <div
                  className={`cm-bar-fill ${meterTone(ramPct)}`}
                  style={{ width: `${ramPct}%` }}
                />
              </div>
              <div className="cm-metric-foot">
                <span>
                  {formatBytes(telemetry.memUsedBytes)} /{" "}
                  {formatBytes(telemetry.memTotalBytes)}
                </span>
                <span>
                  {tr("{free} livres", {
                    free: formatBytes(telemetry.memFreeBytes),
                  })}
                </span>
              </div>
            </div>

            {/* CPU */}
            <div className="cm-metric-box">
              <div className="cm-metric-top">
                <span>
                  <Cpu size={14} /> CPU
                </span>
                <strong>
                  {tr("{cores} núcleos", { cores: telemetry.cpuCores })}
                </strong>
              </div>
              <div className="cm-metric-sub">
                {telemetry.cpuModel || telemetry.arch}
              </div>
              <div className="cm-metric-foot">
                <span>
                  {tr("Carga (1m): {load}", { load: telemetry.loadAvg1m })}
                </span>
                <span>
                  {telemetry.ephemeralVm ? tr("VM Efêmera") : tr("Host Local")}
                </span>
              </div>
            </div>

            {/* Disk & Scratch */}
            <div className="cm-metric-box">
              <div className="cm-metric-top">
                <span>
                  <HardDrive size={14} /> {tr("Disco SSD")}
                </span>
                <strong>{diskPct}%</strong>
              </div>
              <div className="cm-bar">
                <div
                  className={`cm-bar-fill ${meterTone(diskPct)}`}
                  style={{ width: `${diskPct}%` }}
                />
              </div>
              <div className="cm-metric-foot">
                <span>
                  {tr("{free} livres de {total}", {
                    free: formatBytes(telemetry.diskFreeBytes),
                    total: formatBytes(telemetry.diskTotalBytes),
                  })}
                </span>
                {telemetry.scratchBytes !== undefined && (
                  <span>
                    Scratch: {formatBytes(telemetry.scratchBytes)}
                  </span>
                )}
              </div>
            </div>

            {/* Toolchain Status */}
            {telemetry.toolchainStatus !== "unknown" && (
              <div className="cm-metric-box cm-toolchain-box">
                <div className="cm-metric-top">
                  <span>
                    <Server size={14} /> {tr("Toolchain (perfil all)")}
                  </span>
                  <span
                    className={`badge ${telemetry.toolchainStatus === "ready" ? "success" : ""}`}
                  >
                    {telemetry.toolchainStatus === "ready"
                      ? tr("Pronta")
                      : tr("Em segundo plano")}
                  </span>
                </div>
                {telemetry.toolchainDetail && (
                  <p className="cm-muted-note">{telemetry.toolchainDetail}</p>
                )}
              </div>
            )}

            {/* Protection against Colab reclaiming the VM as idle */}
            {telemetry.vmProtection && (
              <div className="cm-metric-box cm-toolchain-box">
                <div className="cm-metric-top">
                  <span>
                    <ShieldCheck size={14} />{" "}
                    {tr("Proteção contra a ociosidade do Colab")}
                  </span>
                  <span
                    className={`badge ${telemetry.vmProtection.state === "protegida" ? "success" : "danger"}`}
                  >
                    {telemetry.vmProtection.state === "protegida"
                      ? tr("Ativa ({cells}/{wanted})", {
                          cells: telemetry.vmProtection.cells,
                          wanted: telemetry.vmProtection.cellsWanted,
                        })
                      : tr("VM desprotegida")}
                  </span>
                </div>
                {telemetry.vmProtection.state !== "protegida" && (
                  <p className="cm-muted-note">
                    {tr(
                      "Sem a proteção o Colab recolhe a VM cerca de 20 minutos depois, mesmo com agentes trabalhando. Use Conectar à VM ativa ou Reiniciar serviço (manter VM) para rearmar.",
                    )}
                  </p>
                )}
              </div>
            )}

            {/* VM lifecycle diary: why a VM stayed up or went away */}
            {telemetry.vmJournal && telemetry.vmJournal.length > 0 && (
              <div className="cm-metric-box cm-toolchain-box">
                <div className="cm-metric-top">
                  <span>
                    <Activity size={14} /> {tr("Diário da VM (ciclo de vida)")}
                  </span>
                </div>
                <pre className="cm-log">
                  {telemetry.vmJournal.slice(-14).join("\n")}
                </pre>
                <p className="cm-muted-note">
                  {tr(
                    "Batidas a cada 5 min, reinícios e o motivo de cada desligamento. A linha sessao-anterior-sem-desligamento indica que a VM anterior foi recolhida pelo Colab, não desligada pelo Codebit.",
                  )}
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="cm-loading">
            <LoaderCircle size={16} className="spin" />
            {tr("Coletando telemetria da máquina…")}
          </div>
        )}
      </section>

      {/* SECTION 2.5: GOOGLE DRIVE REFERENCES & STUDIO ASSETS SYNC */}
      {desktop && colab && (
        <section className="cm-card">
          <div className="cm-card-head">
            <div className="cm-card-title">
              <HardDrive size={17} />
              <h3>
                {tr(
                  "Referências & Assets no Google Drive (Elden Ring + Quadro)",
                )}
              </h3>
            </div>
            <button
              type="button"
              className="quiet compact"
              onClick={() => setShowAssetPaths((v) => !v)}
            >
              {showAssetPaths
                ? tr("Ocultar pastas")
                : tr("Configurar pastas")}
            </button>
          </div>

          <p className="cm-help">
            {tr(
              "Envia do PC para MyDrive/CodebitCloud de forma incremental e retomável (rclone copy — nunca apaga novos assets criados pela VM). Na VM, tudo monta sob demanda sem copiar pro SSD: /content/elden-ring, /content/assets/Smithbox, /content/video-works e /content/assets/generated.",
            )}
          </p>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 14,
              marginTop: 8,
              marginBottom: 10,
            }}
          >
            <label className="cm-check">
              <input
                type="checkbox"
                checked={syncSmithbox}
                disabled={colab.assetSync?.running}
                onChange={(e) => setSyncSmithbox(e.target.checked)}
              />
              <span>
                {tr("Smithbox + Bodyref + docs (~570 MB)")}
              </span>
            </label>
            <label className="cm-check">
              <input
                type="checkbox"
                checked={syncQuadro}
                disabled={colab.assetSync?.running}
                onChange={(e) => setSyncQuadro(e.target.checked)}
              />
              <span>
                {tr("Assets reutilizáveis do Quadro (~4,2 GB)")}
              </span>
            </label>
            <label className="cm-check">
              <input
                type="checkbox"
                checked={syncEldenRing}
                disabled={colab.assetSync?.running}
                onChange={(e) => setSyncEldenRing(e.target.checked)}
              />
              <span>
                {tr("Elden Ring Modding Essencial (~13,4 GB)")}
              </span>
            </label>
          </div>

          {showAssetPaths && (
            <div className="cm-boot-form" style={{ marginBottom: 10 }}>
              <label className="cm-field">
                <span>{tr("Pasta descompactada Elden Ring (Game)")}</span>
                <input
                  type="text"
                  value={erGamePath}
                  onChange={(e) => setErGamePath(e.target.value)}
                />
              </label>
              <label className="cm-field">
                <span>{tr("Pasta do Smithbox")}</span>
                <input
                  type="text"
                  value={smithboxPath}
                  onChange={(e) => setSmithboxPath(e.target.value)}
                />
              </label>
              <label className="cm-field">
                <span>{tr("Pasta do Quadro (Video Works)")}</span>
                <input
                  type="text"
                  value={videoWorksPath}
                  onChange={(e) => setVideoWorksPath(e.target.value)}
                />
              </label>
              <label className="cm-field">
                <span>
                  {tr("Pasta local para novos assets gerados na VM")}
                </span>
                <input
                  type="text"
                  value={generatedLocalPath}
                  onChange={(e) => setGeneratedLocalPath(e.target.value)}
                />
              </label>
            </div>
          )}

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
            }}
          >
            <button
              type="button"
              className="primary"
              disabled={
                colab.assetSync?.running ||
                !colab.config.hasRcloneConf ||
                (!syncSmithbox && !syncQuadro && !syncEldenRing)
              }
              onClick={() => void handlePushAssetsToDrive()}
            >
              {colab.assetSync?.running &&
              colab.assetSync.direction === "push" ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Upload size={15} />
              )}
              {colab.assetSync?.running &&
              colab.assetSync.direction === "push"
                ? colab.assetSync.phase || tr("Enviando para o Drive…")
                : tr("Enviar selecionados para o Drive")}
            </button>

            <button
              type="button"
              className="quiet"
              disabled={
                colab.assetSync?.running || !colab.config.hasRcloneConf
              }
              onClick={() => void handlePullAssetsFromDrive()}
            >
              {colab.assetSync?.running &&
              colab.assetSync.direction === "pull" ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Download size={15} />
              )}
              {tr("Baixar novos da VM (Drive → PC)")}
            </button>

            {colab.assetSync?.running && (
              <button
                type="button"
                className="quiet danger-text"
                onClick={() =>
                  void api<ColabState>("colab.assets.cancel").then(
                    onColabChange,
                  )
                }
              >
                {tr("Cancelar")}
              </button>
            )}
          </div>

          {colab.assetSync?.progress && (
            <div
              className="cm-banner ok"
              style={{ marginTop: 10, fontFamily: "monospace", fontSize: 12 }}
            >
              <LoaderCircle size={14} className="spin" />
              <span>{colab.assetSync.progress}</span>
            </div>
          )}

          {colab.assetSync?.lastError && !colab.assetSync.running && (
            <div className="cm-banner error" style={{ marginTop: 10 }}>
              <TriangleAlert size={14} />
              <span>{colab.assetSync.lastError}</span>
            </div>
          )}

          {(colab.assetSync?.log.length ?? 0) > 0 && (
            <div className="cm-log-wrap" style={{ marginTop: 10 }}>
              <div className="cm-subhead">
                <Terminal size={13} />
                {tr("Log de sincronização com o Google Drive")}
              </div>
              <pre className="cm-log" ref={assetLogRef}>
                {colab.assetSync!.log.join("\n")}
              </pre>
            </div>
          )}
        </section>
      )}

      {/* SECTION 3: MOBILE PWA & QR PAIRING */}
      <section className="cm-card">
        <div className="cm-card-head">
          <div className="cm-card-title">
            <Smartphone size={17} />
            <h3>{tr("Acesso pelo Celular (PWA + Tailscale)")}</h3>
          </div>
          {desktop && bridge && (
            <button
              type="button"
              className={`quiet compact ${bridge.running ? "toggled" : ""}`}
              disabled={busy === "bridge"}
              onClick={() => void handleToggleBridge()}
            >
              {busy === "bridge" ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Wifi size={14} />
              )}
              {bridge.running
                ? tr("Ponte do PC ligada (:{port})", { port: bridge.port })
                : tr("Ligar Ponte Mobile no PC")}
            </button>
          )}
        </div>

        <div className="cm-mobile-grid">
          <div className="cm-mobile-info">
            <p className="cm-help">
              {tr(
                "Abra o Codebit no celular pelo app Tailscale e instale na tela inicial como PWA. Você tem dois modos:",
              )}
            </p>
            <div className="cm-mobile-tabs">
              <button
                type="button"
                className={`cm-tab-btn ${qrTab === "vm" ? "active" : ""}`}
                onClick={() => setQrTab("vm")}
              >
                <Cloud size={14} />
                {tr("VM Colab direto")}
              </button>
              <button
                type="button"
                className={`cm-tab-btn ${qrTab === "bridge" ? "active" : ""}`}
                onClick={() => setQrTab("bridge")}
              >
                <Smartphone size={14} />
                {tr("Ponte do PC (ligar VM pelo celular)")}
              </button>
              {desktop && (
                <button
                  type="button"
                  className={`cm-tab-btn ${qrTab === "autonomous" ? "active" : ""}`}
                  onClick={() => setQrTab("autonomous")}
                >
                  <Zap size={14} />
                  {tr("Autônomo no APK (sem PC)")}
                </button>
              )}
              <button
                type="button"
                className={`cm-tab-btn ${qrTab === "apk" ? "active" : ""}`}
                onClick={() => setQrTab("apk")}
              >
                <Download size={14} />
                {tr("Baixar APK Android")}
              </button>
            </div>

            {qrTab === "vm" ? (
              <p className="cm-mode-desc">
                {tr(
                  "Conecta o celular direto no codebit-server da VM Colab pela VPN Tailscale. Funciona mesmo com o PC Windows desligado.",
                )}
              </p>
            ) : qrTab === "bridge" ? (
              <p className="cm-mode-desc">
                {tr(
                  "Conecta o celular ao Codebit Desktop no seu PC pela Tailscale/Wi-Fi. Ideal para consultar Compute Units e apertar Ligar VM (G4) pelo celular quando a VM estiver desligada.",
                )}
              </p>
            ) : qrTab === "autonomous" ? (
              <p className="cm-mode-desc">
                {tr(
                  "Escaneie este QR Code 1 vez dentro do APK (botão ⚡ VM → Importar via QR do PC) para transferir seus segredos de boot (Drive rclone, Tailscale e Vault) com segurança offline e ligar/desligar a VM Colab direto do celular mesmo com o PC desligado!",
                )}
              </p>
            ) : (
              <p className="cm-mode-desc">
                {tr(
                  "App Android nativo com leitor de QR Code, troca rápida entre VM Colab e Ponte do PC, interface sempre sincronizada com o servidor e auto-atualização via GitHub Releases a cada push na main.",
                )}
              </p>
            )}

            {bridge?.error && qrTab === "bridge" && (
              <div className="cm-banner error">
                <TriangleAlert size={14} />
                <span>{bridge.error}</span>
              </div>
            )}

            {activeQrUrl ? (
              <div className="cm-pair-actions">
                <code className="cm-url-preview">
                  {qrTab === "autonomous"
                    ? "codebit-colab://v1/••••••••••••••••"
                    : activeQrUrl.replace(/\?token=.+$/, "?token=••••••••")}
                </code>
                <button
                  type="button"
                  className="quiet compact"
                  onClick={() => copyText("mobile-url", activeQrUrl)}
                >
                  {copiedKey === "mobile-url" ? (
                    <Check size={14} />
                  ) : (
                    <Copy size={14} />
                  )}
                  {copiedKey === "mobile-url"
                    ? tr("Copiado")
                    : tr("Copiar link com token")}
                </button>
              </div>
            ) : (
              <div className="cm-callout">
                <Smartphone size={16} />
                <div>
                  {qrTab === "vm"
                    ? tr(
                        "Ligue ou conecte-se à VM Colab para gerar o QR Code de acesso direto.",
                      )
                    : qrTab === "autonomous"
                      ? autonomousError ||
                        tr(
                          "Reinicie o Codebit Desktop para gerar o QR autônomo.",
                        )
                      : tr(
                          "Clique em “Ligar Ponte Mobile no PC” acima para gerar o QR Code do seu computador.",
                        )}
                </div>
              </div>
            )}

            <ol className="cm-steps">
              <li>
                {tr(
                  "Ative o app Tailscale no celular com a mesma conta do PC/Colab.",
                )}
              </li>
              <li>
                {tr(
                  "Escaneie o QR Code ao lado — o token fica salvo automaticamente no celular e é removido da barra de endereço.",
                )}
              </li>
              <li>
                {tr(
                  "No Chrome (Android) toque em “Instalar app”; no Safari (iPhone) toque em Compartilhar → “Adicionar à Tela de Início”.",
                )}
              </li>
            </ol>
          </div>

          <div className="cm-qr-panel">
            {activeQrUrl ? (
              <>
                <QrBox
                  value={activeQrUrl}
                  label={tr("QR Code de pareamento mobile do Codebit")}
                  large={qrTab === "autonomous"}
                  onZoom={() => setZoomQr(true)}
                />
                <button
                  type="button"
                  className="quiet compact"
                  onClick={() => setZoomQr(true)}
                >
                  <QrCode size={13} />
                  {tr("Ampliar QR")}
                </button>
                <span className="cm-qr-caption">
                  {qrTab === "vm"
                    ? tr("Escaneie para abrir a VM Colab")
                    : qrTab === "bridge"
                      ? tr("Escaneie para abrir a Ponte do PC")
                      : qrTab === "autonomous"
                        ? tr("Escaneie no APK (⚡ VM) para ligar sem PC")
                        : tr("Escaneie para baixar o Codebit-Android.apk")}
                </span>
              </>
            ) : (
              <div className="qr-placeholder">
                <QrCode size={42} />
                <span>{tr("QR Code indisponível")}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {zoomQr && activeQrUrl && (
        <div
          className="cm-qr-modal-backdrop"
          onClick={() => setZoomQr(false)}
        >
          <div
            className="cm-qr-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <QrBox
              value={activeQrUrl}
              label={tr("QR Code de pareamento mobile do Codebit")}
              large
            />
            <span className="cm-qr-modal-hint">
              {qrTab === "autonomous"
                ? tr("Aponte a câmera do APK (⚡ VM → Importar via QR do PC) ou a câmera do celular")
                : tr("Aponte a câmera do celular para escanear")}
            </span>
            <button
              type="button"
              className="quiet"
              onClick={() => setZoomQr(false)}
            >
              {tr("Fechar")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
