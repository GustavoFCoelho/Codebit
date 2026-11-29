import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Film,
  FolderInput,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutDashboard,
  LoaderCircle,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
  Video,
  X,
  Zap,
} from "lucide-react";
import type { Snapshot } from "../shared/types";
import { agentNames } from "../shared/types";
import type {
  StudioAccount,
  StudioChannel,
  StudioEpisode,
  StudioEpisodeFile,
  StudioEpisodeStatus,
  StudioFormatId,
  StudioPlatform,
  StudioPublishMeta,
  StudioRadarItem,
  StudioSeries,
  StudioState,
} from "../shared/studio";
import { STUDIO_FORMATS } from "../shared/studio";
import {
  api,
  isRemoteConnected,
  onAppEvent,
  onConnectionChange,
  studioMediaUrl,
  studioSeriesMediaUrl,
} from "./api";
import { tr, useLanguage } from "./i18n";

type StudioTab = "painel" | "episodios" | "radar" | "agenda" | "biblia";
type DeskTab = "edicao" | "assets" | "publicar" | "biblia";

const KANBAN_COLUMNS: {
  id: StudioEpisodeStatus;
  label: () => string;
  accent: string;
}[] = [
  { id: "roteiro", label: () => tr("Roteiro"), accent: "var(--muted)" },
  { id: "producao", label: () => tr("Produzindo"), accent: "var(--green)" },
  { id: "revisao", label: () => tr("Para revisar"), accent: "var(--amber)" },
  { id: "agendado", label: () => tr("Agendado"), accent: "var(--devin)" },
];

const CHANNEL_COLORS = [
  "#64ce8e",
  "#e6b455",
  "#9bb8ff",
  "#eccfb9",
  "#dccdf5",
  "#f4c3c0",
];

const VALID_STUDIO_STATUSES: Set<StudioEpisodeStatus> = new Set([
  "roteiro",
  "producao",
  "revisao",
  "agendado",
  "publicado",
]);

function normalizeEpisodeStatus(status: string): StudioEpisodeStatus {
  return VALID_STUDIO_STATUSES.has(status as StudioEpisodeStatus)
    ? (status as StudioEpisodeStatus)
    : "roteiro";
}

function shortFolderLabel(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join("/")}`;
}

function formatDuration(sec?: number) {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function StudioView({
  snapshot,
  run,
  onOpenTask,
  onOpenBrowserUrl,
}: {
  snapshot?: Snapshot;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  onOpenTask: (taskId: string, opts?: { openBrowser?: boolean }) => void;
  onOpenBrowserUrl: (url: string) => void;
}) {
  useLanguage();
  const [state, setState] = useState<StudioState>();
  const [tab, setTab] = useState<StudioTab>("episodios");
  const [deskTab, setDeskTab] = useState<DeskTab>("edicao");
  const [channelId, setChannelId] = useState<string>("");
  const [seriesId, setSeriesId] = useState<string>("");
  const [selectedEpId, setSelectedEpId] = useState<string>("");
  const [mobileDeskOpen, setMobileDeskOpen] = useState(false);
  const [studioMenuOpen, setStudioMenuOpen] = useState(false);
  const studioMenuRef = useRef<HTMLDivElement>(null);
  const studioTabsRef = useRef<HTMLDivElement>(null);
  const [studioTabsScroll, setStudioTabsScroll] = useState({
    left: false,
    right: false,
  });
  const [epFiles, setEpFiles] = useState<StudioEpisodeFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Modals
  const [modal, setModal] = useState<
    "channel" | "series" | "episode" | "pilot" | "import" | null
  >(null);
  const [chName, setChName] = useState("");
  const [chHandle, setChHandle] = useState("");
  const [chLang, setChLang] = useState("pt-BR");
  const [chColor, setChColor] = useState(CHANNEL_COLORS[0]);
  const [chRules, setChRules] = useState("");

  const [srName, setSrName] = useState("");
  const [srDesc, setSrDesc] = useState("");
  const [srFormat, setSrFormat] = useState<StudioFormatId>("pixel");
  const [srContinuity, setSrContinuity] = useState<"avulso" | "continuo">(
    "avulso",
  );
  const [srChannelId, setSrChannelId] = useState("");

  const [epTitle, setEpTitle] = useState("");
  const [epSeriesId, setEpSeriesId] = useState("");
  const [epLiveUrl, setEpLiveUrl] = useState("");
  const [epNotes, setEpNotes] = useState("");

  const [pilotOrientation, setPilotOrientation] = useState("");
  const [importPath, setImportPath] = useState("");

  // Bible & Publish local draft states
  const [bibleDraft, setBibleDraft] = useState("");
  const [bibleSeriesId, setBibleSeriesId] = useState("");
  const [pubDraft, setPubDraft] = useState<StudioPublishMeta>();
  const [pubTagsText, setPubTagsText] = useState("");
  const [approveTarget, setApproveTarget] = useState<{
    file: string;
    name: string;
    kind: "character" | "style";
  }>();

  // Radar
  const [radarQuery, setRadarQuery] = useState("");
  const [radarSearching, setRadarSearching] = useState(false);
  const [radarManualTitle, setRadarManualTitle] = useState("");
  const [radarManualUrl, setRadarManualUrl] = useState("");

  // Config-only import & auto-publish state
  const configFileRef = useRef<HTMLInputElement>(null);
  const [studioNotice, setStudioNotice] = useState("");
  const [studioError, setStudioError] = useState("");
  const [testingAccountId, setTestingAccountId] = useState("");
  const [publishingEp, setPublishingEp] = useState(false);
  const [pubAccountId, setPubAccountId] = useState("");

  async function refreshStudio() {
    const next = await api<StudioState>("studio.state");
    setState(next);
  }

  useEffect(() => {
    void run(refreshStudio);
    const offEvent = onAppEvent((ev) => {
      if (ev.type === "studio-refresh") void refreshStudio().catch(() => {});
    });
    const offConn = onConnectionChange(() => {
      setChannelId("");
      setSeriesId("");
      setSelectedEpId("");
      void run(refreshStudio);
    });
    return () => {
      offEvent();
      offConn();
    };
  }, []);

  const channels = state?.channels ?? [];
  const accounts = state?.accounts ?? [];
  const youtubeAccounts = useMemo(
    () => accounts.filter((a) => a.platform === "youtube"),
    [accounts],
  );
  const seriesList = state?.series ?? [];
  const episodes = state?.episodes ?? [];
  const radarItems = state?.radar ?? [];

  const filteredSeries = useMemo(
    () =>
      channelId
        ? seriesList.filter((s) => s.channelId === channelId)
        : seriesList,
    [seriesList, channelId],
  );

  const filteredEpisodes = useMemo(
    () =>
      episodes.filter((e) => {
        if (channelId && e.channelId !== channelId) return false;
        if (seriesId && e.seriesId !== seriesId) return false;
        return true;
      }),
    [episodes, channelId, seriesId],
  );

  const selectedEp = useMemo(
    () =>
      episodes.find((e) => e.id === selectedEpId) ?? filteredEpisodes[0],
    [episodes, selectedEpId, filteredEpisodes],
  );

  const selectedEpSeries = useMemo(
    () =>
      selectedEp
        ? seriesList.find((s) => s.id === selectedEp.seriesId)
        : undefined,
    [seriesList, selectedEp],
  );

  const selectedEpChannel = useMemo(
    () =>
      selectedEp
        ? channels.find((c) => c.id === selectedEp.channelId)
        : undefined,
    [channels, selectedEp],
  );

  useEffect(() => {
    const linked = selectedEpChannel?.accounts?.youtube;
    if (linked && youtubeAccounts.some((a) => a.id === linked)) {
      setPubAccountId(linked);
    } else if (youtubeAccounts.length === 1) {
      setPubAccountId(youtubeAccounts[0].id);
    } else if (!youtubeAccounts.some((a) => a.id === pubAccountId)) {
      setPubAccountId("");
    }
  }, [selectedEp?.id, selectedEpChannel?.accounts?.youtube, youtubeAccounts]);

  const activeBibleSeries = useMemo(
    () =>
      seriesList.find((s) => s.id === (bibleSeriesId || seriesId)) ??
      filteredSeries[0] ??
      seriesList[0],
    [seriesList, filteredSeries, bibleSeriesId, seriesId],
  );

  useEffect(() => {
    if (activeBibleSeries) {
      setBibleDraft(activeBibleSeries.bible || "");
    }
  }, [activeBibleSeries?.id, activeBibleSeries?.updatedAt]);

  useEffect(() => {
    if (!selectedEp) {
      setEpFiles([]);
      setPubDraft(undefined);
      return;
    }
    const pub: StudioPublishMeta = selectedEp.publish ?? {
      title: selectedEp.title,
      description: "",
      tags: [],
      platforms: ["youtube"],
      visibility: "public",
      status: "rascunho",
      videoFile: selectedEp.videoFile,
      thumbnailFile: selectedEp.coverFile,
    };
    setPubDraft(pub);
    setPubTagsText((pub.tags ?? []).join(", "));
    setLoadingFiles(true);
    void api<StudioEpisodeFile[]>("studio.episode.files", { id: selectedEp.id })
      .then((list) => setEpFiles(list))
      .catch(() => setEpFiles([]))
      .finally(() => setLoadingFiles(false));
  }, [selectedEp?.id, selectedEp?.updatedAt]);

  function openNewChannel() {
    setChName("");
    setChHandle("");
    setChLang("pt-BR");
    setChColor(CHANNEL_COLORS[channels.length % CHANNEL_COLORS.length]);
    setChRules("");
    setModal("channel");
  }

  function openNewSeries() {
    setSrName("");
    setSrDesc("");
    setSrFormat("pixel");
    setSrContinuity("avulso");
    setSrChannelId(channelId || channels[0]?.id || "");
    setModal("series");
  }

  function openNewEpisode() {
    setEpTitle("");
    setEpLiveUrl("");
    setEpNotes("");
    setEpSeriesId(seriesId || filteredSeries[0]?.id || seriesList[0]?.id || "");
    setModal("episode");
  }

  async function saveChannelSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!chName.trim()) return;
    const ch = await run(() =>
      api<StudioChannel>("studio.channel.save", {
        name: chName.trim(),
        handle: chHandle.trim() || undefined,
        language: chLang.trim() || "pt-BR",
        color: chColor,
        rules: chRules.trim() || undefined,
      }),
    );
    if (ch) {
      setChannelId(ch.id);
      setModal(null);
      await refreshStudio();
    }
  }

  async function saveSeriesSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!srName.trim() || !srChannelId) return;
    const sr = await run(() =>
      api<StudioSeries>("studio.series.save", {
        channelId: srChannelId,
        name: srName.trim(),
        description: srDesc.trim() || undefined,
        format: srFormat,
        continuity: srContinuity,
      }),
    );
    if (sr) {
      setSeriesId(sr.id);
      setBibleSeriesId(sr.id);
      setModal(null);
      await refreshStudio();
    }
  }

  async function createEpisodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!epSeriesId) return;
    const ep = await run(() =>
      api<StudioEpisode>("studio.episode.create", {
        seriesId: epSeriesId,
        title: epTitle.trim() || "Novo episódio",
        liveUrl: epLiveUrl.trim() || undefined,
        notes: epNotes.trim() || undefined,
      }),
    );
    if (ep) {
      setSelectedEpId(ep.id);
      setTab("episodios");
      setModal(null);
      await refreshStudio();
    }
  }

  async function launchEpisodeChat(
    ep: StudioEpisode,
    role: "edicao" | "assets",
    openBrowser = false,
  ) {
    const res = await run(() =>
      api<{ task: { id: string } }>("studio.episode.openChat", {
        id: ep.id,
        role,
      }),
    );
    if (res?.task?.id) {
      onOpenTask(res.task.id, { openBrowser });
    }
  }

  async function launchPilotSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEp) return;
    const res = await run(() =>
      api<{ task: { id: string } }>("studio.episode.startPilot", {
        id: selectedEp.id,
        orientation: pilotOrientation.trim() || undefined,
      }),
    );
    setModal(null);
    setPilotOrientation("");
    if (res?.task?.id) {
      await refreshStudio();
      onOpenTask(res.task.id);
    }
  }

  async function moveEpisodeStatus(ep: StudioEpisode, delta: -1 | 1) {
    const order: StudioEpisodeStatus[] = [
      "roteiro",
      "producao",
      "revisao",
      "agendado",
      "publicado",
    ];
    const idx = order.indexOf(ep.status);
    const next = order[Math.max(0, Math.min(order.length - 1, idx + delta))];
    if (next === ep.status) return;
    await run(() =>
      api("studio.episode.update", { id: ep.id, patch: { status: next } }),
    );
    await refreshStudio();
  }

  async function savePublishPackage() {
    if (!selectedEp || !pubDraft) return;
    const tags = pubTagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const nextStatus: StudioEpisodeStatus =
      pubDraft.status === "publicado"
        ? "publicado"
        : pubDraft.status === "agendado"
          ? "agendado"
          : selectedEp.status;
    await run(() =>
      api("studio.episode.update", {
        id: selectedEp.id,
        patch: {
          status: nextStatus,
          publish: {
            ...pubDraft,
            tags,
            videoFile: pubDraft.videoFile || selectedEp.videoFile,
            thumbnailFile: pubDraft.thumbnailFile || selectedEp.coverFile,
          },
        },
      }),
    );
    await refreshStudio();
  }

  async function handleImportConfigFile(
    e: React.ChangeEvent<HTMLInputElement>,
  ) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setStudioError("");
    try {
      const json = await file.text();
      const res = await api<{
        channelsImported: number;
        accountsImported: number;
        linkedChannels: number;
      }>("studio.config.import", { json });
      if (res) {
        setStudioNotice(
          tr(
            "Configuração importada: {channels} canais e {accounts} contas conectadas ({linked} vinculadas).",
            {
              channels: res.channelsImported,
              accounts: res.accountsImported,
              linked: res.linkedChannels,
            },
          ),
        );
        await refreshStudio();
      }
    } catch (err) {
      setStudioError(
        (err as Error).message.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        ),
      );
    } finally {
      input.value = "";
    }
  }

  async function testConnectedAccount(account: StudioAccount) {
    setTestingAccountId(account.id);
    try {
      const res = await run(() =>
        api<{ ok: true; account: StudioAccount }>("studio.account.test", {
          id: account.id,
        }),
      );
      if (res?.ok) {
        setStudioNotice(
          tr("Login validado com sucesso: {name}", { name: account.name }),
        );
      }
      await refreshStudio();
    } finally {
      setTestingAccountId("");
    }
  }

  async function publishSelectedEpisode() {
    if (!selectedEp || !pubDraft) return;
    setPublishingEp(true);
    try {
      await savePublishPackage();
      const res = await run(() =>
        api<{
          result: { url: string; scheduledAt?: string };
          episode: StudioEpisode;
        }>("studio.episode.publish", {
          id: selectedEp.id,
          accountId: pubAccountId || undefined,
          scheduledAt: pubDraft.scheduledAt?.trim() || undefined,
          visibility: pubDraft.visibility || "private",
        }),
      );
      if (res?.result?.url) {
        setStudioNotice(
          res.result.scheduledAt
            ? tr("Vídeo agendado no YouTube: {url}", { url: res.result.url })
            : tr("Vídeo enviado ao YouTube: {url}", { url: res.result.url }),
        );
        await refreshStudio();
      }
    } finally {
      setPublishingEp(false);
    }
  }

  async function togglePlatform(platform: StudioPlatform) {
    if (!pubDraft) return;
    const has = pubDraft.platforms.includes(platform);
    const platforms = has
      ? pubDraft.platforms.filter((p) => p !== platform)
      : [...pubDraft.platforms, platform];
    setPubDraft({
      ...pubDraft,
      platforms: platforms.length ? platforms : ["youtube"],
    });
  }

  const kpis = useMemo(
    () => ({
      producao: episodes.filter((e) => e.status === "producao").length,
      revisao: episodes.filter((e) => e.status === "revisao").length,
      agendados: episodes.filter((e) => e.status === "agendado").length,
      piloto: episodes.filter((e) => e.pilot?.active).length,
      radar: radarItems.filter((r) => r.status === "novo" || r.status === "aprovado")
        .length,
    }),
    [episodes, radarItems],
  );

  const scheduleQueue = useMemo(
    () =>
      episodes
        .filter(
          (e) =>
            e.status === "agendado" ||
            e.status === "publicado" ||
            e.status === "revisao" ||
            !!e.publish?.scheduledAt,
        )
        .sort((a, b) =>
          (a.publish?.scheduledAt || "9999").localeCompare(
            b.publish?.scheduledAt || "9999",
          ),
        ),
    [episodes],
  );

  useEffect(() => {
    if (!studioMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!studioMenuRef.current?.contains(e.target as Node))
        setStudioMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [studioMenuOpen]);

  useEffect(() => {
    const el = studioTabsRef.current;
    if (!el) return;
    const sync = () => {
      setStudioTabsScroll({
        left: el.scrollLeft > 4,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
      });
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, [tab, channels.length]);

  const taskStatusOf = (taskId?: string) =>
    taskId ? snapshot?.tasks.find((t) => t.id === taskId) : undefined;

  return (
    <div className="studio-shell">
      <input
        ref={configFileRef}
        type="file"
        accept=".json,application/json"
        style={{ display: "none" }}
        onChange={(e) => void handleImportConfigFile(e)}
      />
      <div className="studio-topbar">
        <select
          className="studio-channel-select"
          aria-label={tr("Filtrar por canal")}
          value={channelId}
          onChange={(e) => {
            setChannelId(e.target.value);
            setSeriesId("");
          }}
        >
          <option value="">{tr("Todos os canais")}</option>
          {channels.map((ch) => (
            <option key={ch.id} value={ch.id}>
              {ch.name}
            </option>
          ))}
        </select>
        <div className="studio-channels-wrap">
          <div className="studio-channels" role="tablist" aria-label={tr("Canais")}>
            <button
              type="button"
              className={`studio-pill ${!channelId ? "active" : ""}`}
              onClick={() => {
                setChannelId("");
                setSeriesId("");
              }}
            >
              <Clapperboard size={13} />
              {tr("Todos os canais")}
            </button>
            {channels.map((ch) => (
              <button
                key={ch.id}
                type="button"
                className={`studio-pill ${channelId === ch.id ? "active" : ""}`}
                onClick={() => {
                  setChannelId(ch.id);
                  setSeriesId("");
                }}
              >
                <span
                  className="studio-dot"
                  style={{ background: ch.color || "var(--green)" }}
                />
                {ch.name}
              </button>
            ))}
            <button
              type="button"
              className="studio-pill ghost"
              onClick={openNewChannel}
            >
              <Plus size={13} />
              {tr("Novo canal")}
            </button>
          </div>
        </div>

        <div className="studio-top-actions">
          <button
            type="button"
            className="quiet compact studio-desktop-action"
            title={tr(
              "Importar arquivo JSON de canais e contas do Quadro (sem catálogo)",
            )}
            onClick={() => configFileRef.current?.click()}
          >
            <Upload size={14} />
            {tr("Importar Config")}
          </button>
          <button
            type="button"
            className="quiet compact studio-desktop-action"
            title={tr("Importar pastas existentes do Quadro (ex.: D:\\Video Works)")}
            onClick={() => {
              if (!isRemoteConnected()) {
                void run(async () => {
                  const res = await api("studio.importWorkspace", {});
                  if (res) await refreshStudio();
                });
              } else {
                setImportPath("");
                setModal("import");
              }
            }}
          >
            <FolderInput size={14} />
            {tr("Importar Quadro")}
          </button>
          <button
            type="button"
            className="quiet compact studio-desktop-action"
            disabled={!selectedEp}
            onClick={() => {
              setPilotOrientation("");
              setModal("pilot");
            }}
          >
            <Zap size={14} />
            {tr("Piloto automático")}
          </button>
          <button
            type="button"
            className="primary compact studio-new-ep-btn"
            disabled={!seriesList.length}
            title={
              seriesList.length
                ? tr("Criar novo episódio")
                : tr("Crie um canal e uma série primeiro")
            }
            onClick={openNewEpisode}
          >
            <Plus size={14} />
            <span className="studio-new-ep-full">{tr("Novo episódio")}</span>
            <span className="studio-new-ep-short">{tr("Episódio")}</span>
          </button>
          <div className="studio-mobile-menu-wrap" ref={studioMenuRef}>
            <button
              type="button"
              className={`quiet icon studio-mobile-more ${studioMenuOpen ? "toggled" : ""}`}
              aria-label={tr("Mais ações do Estúdio")}
              aria-expanded={studioMenuOpen}
              onClick={() => setStudioMenuOpen((v) => !v)}
            >
              <MoreHorizontal size={16} />
            </button>
            {studioMenuOpen && (
              <div className="studio-mobile-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setStudioMenuOpen(false);
                    openNewChannel();
                  }}
                >
                  <Plus size={14} />
                  <span>{tr("Novo canal")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!channels.length}
                  onClick={() => {
                    setStudioMenuOpen(false);
                    openNewSeries();
                  }}
                >
                  <Plus size={14} />
                  <span>{tr("Nova série")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!selectedEp}
                  onClick={() => {
                    setStudioMenuOpen(false);
                    setPilotOrientation("");
                    setModal("pilot");
                  }}
                >
                  <Zap size={14} />
                  <span>{tr("Piloto automático")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setStudioMenuOpen(false);
                    configFileRef.current?.click();
                  }}
                >
                  <Upload size={14} />
                  <span>{tr("Importar Config")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setStudioMenuOpen(false);
                    if (!isRemoteConnected()) {
                      void run(async () => {
                        const res = await api("studio.importWorkspace", {});
                        if (res) await refreshStudio();
                      });
                    } else {
                      setImportPath("");
                      setModal("import");
                    }
                  }}
                >
                  <FolderInput size={14} />
                  <span>{tr("Importar Quadro")}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="studio-subbar">
        <div
          className={`studio-tabs-wrap ${studioTabsScroll.left ? "can-left" : ""} ${studioTabsScroll.right ? "can-right" : ""}`}
        >
          {studioTabsScroll.left && (
            <button
              type="button"
              className="studio-tab-scroll left"
              aria-label={tr("Abas anteriores do Estúdio")}
              onClick={() =>
                studioTabsRef.current?.scrollBy({
                  left: -140,
                  behavior: "smooth",
                })
              }
            >
              <ChevronLeft size={14} />
            </button>
          )}
          <div className="studio-tabs" ref={studioTabsRef}>
            {(
              [
                ["painel", LayoutDashboard, tr("Painel")],
                ["episodios", Film, tr("Episódios")],
                ["radar", Radar, tr("Radar & Cortes")],
                ["agenda", Calendar, tr("Agenda")],
                ["biblia", BookOpen, tr("Bíblia")],
              ] as const
            ).map(([id, Icon, label]) => (
              <button
                key={id}
                type="button"
                className={`studio-tab ${tab === id ? "active" : ""}`}
                onClick={() => setTab(id)}
              >
                <Icon size={14} />
                {label}
              </button>
            ))}
          </div>
          {studioTabsScroll.right && (
            <button
              type="button"
              className="studio-tab-scroll right"
              aria-label={tr("Mais abas do Estúdio")}
              onClick={() =>
                studioTabsRef.current?.scrollBy({
                  left: 140,
                  behavior: "smooth",
                })
              }
            >
              <ChevronRight size={14} />
            </button>
          )}
        </div>

        <div className="studio-series-strip">
          {filteredSeries.length > 0 && (
            <select
              aria-label={tr("Filtrar por série")}
              value={seriesId}
              onChange={(e) => setSeriesId(e.target.value)}
            >
              <option value="">{tr("Todas as séries")}</option>
              {filteredSeries.map((s) => (
                <option key={s.id} value={s.id}>
                  {STUDIO_FORMATS[s.format]?.icon} {s.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="quiet compact"
            disabled={!channels.length}
            onClick={openNewSeries}
          >
            <Plus size={13} />
            {tr("Nova série")}
          </button>
          <button
            type="button"
            className="icon"
            title={tr("Atualizar estúdio")}
            onClick={() => void run(refreshStudio)}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {studioError && (
        <div className="studio-notice" role="alert" style={{ borderColor: "rgba(239,68,68,0.45)", color: "#fca5a5" }}>
          <AlertTriangle size={14} />
          <span>{studioError}</span>
          <button
            type="button"
            className="icon"
            title={tr("Fechar aviso")}
            onClick={() => setStudioError("")}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {studioNotice && (
        <div className="studio-notice" role="status">
          <CheckCircle2 size={14} />
          <span>{studioNotice}</span>
          <button
            type="button"
            className="icon"
            title={tr("Fechar aviso")}
            onClick={() => setStudioNotice("")}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {!channels.length ? (
        <div className="studio-onboarding">
          <div className="studio-onboarding-card">
            <Clapperboard size={34} />
            <h2>{tr("Estúdio de Vídeo (Quadro)")}</h2>
            <p>
              {tr(
                "Organize canais, séries com Bíblia e Elenco, episódios em Kanban com agentes duplos (Edição + Assets), Piloto automático, Radar de cortes e Agenda de publicação — direto no Codebit local ou na VM Colab.",
              )}
            </p>
            <div className="button-row">
              <button
                type="button"
                className="primary"
                onClick={() => configFileRef.current?.click()}
              >
                <Upload size={16} />
                {tr("Importar Config (Canais/Envio)…")}
              </button>
              <button type="button" className="quiet" onClick={openNewChannel}>
                <Plus size={16} />
                {tr("Criar primeiro canal")}
              </button>
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  if (!isRemoteConnected()) {
                    void run(async () => {
                      const res = await api("studio.importWorkspace", {});
                      if (res) await refreshStudio();
                    });
                  } else {
                    setImportPath("");
                    setModal("import");
                  }
                }}
              >
                <FolderInput size={16} />
                {tr("Importar pasta do Quadro…")}
              </button>
            </div>
          </div>
        </div>
      ) : tab === "painel" ? (
        <div className="studio-body studio-dashboard">
          <div className="studio-kpis">
            <div className="studio-kpi green">
              <span>{tr("Contas conectadas")}</span>
              <strong>{accounts.length}</strong>
            </div>
            <div className="studio-kpi">
              <span>{tr("Produzindo")}</span>
              <strong>{kpis.producao}</strong>
            </div>
            <div className="studio-kpi amber">
              <span>{tr("Para revisar")}</span>
              <strong>{kpis.revisao}</strong>
            </div>
            <div className="studio-kpi blue">
              <span>{tr("Agendados")}</span>
              <strong>{kpis.agendados}</strong>
            </div>
            <div className="studio-kpi green">
              <span>{tr("Piloto ativo")}</span>
              <strong>{kpis.piloto}</strong>
            </div>
            <div className="studio-kpi">
              <span>{tr("Radar pendente")}</span>
              <strong>{kpis.radar}</strong>
            </div>
          </div>

          <div className="studio-dash-grid">
            <section className="studio-card">
              <div className="studio-card-head">
                <strong>{tr("Séries configuradas")}</strong>
                <button
                  type="button"
                  className="quiet compact"
                  onClick={openNewSeries}
                >
                  <Plus size={13} />
                  {tr("Nova série")}
                </button>
              </div>
              {!filteredSeries.length ? (
                <p className="help">{tr("Nenhuma série criada neste canal ainda.")}</p>
              ) : (
                <div className="studio-series-cards">
                  {filteredSeries.map((s) => {
                    const fmt = STUDIO_FORMATS[s.format];
                    const count = episodes.filter((e) => e.seriesId === s.id).length;
                    return (
                      <div key={s.id} className="studio-series-item">
                        <div>
                          <strong>
                            {fmt?.icon} {s.name}
                          </strong>
                          <small>
                            {fmt?.name} · {fmt?.aspect} · {count} ep(s)
                          </small>
                        </div>
                        <div className="studio-row-btns">
                          <button
                            type="button"
                            className="quiet compact"
                            onClick={() => {
                              setSeriesId(s.id);
                              setBibleSeriesId(s.id);
                              setTab("biblia");
                            }}
                          >
                            <BookOpen size={13} />
                            {tr("Bíblia")}
                          </button>
                          <button
                            type="button"
                            className="quiet compact"
                            onClick={() => {
                              setSeriesId(s.id);
                              setTab("episodios");
                            }}
                          >
                            <Film size={13} />
                            {tr("Episódios")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="studio-card">
              <div className="studio-card-head">
                <strong>{tr("Atalhos de produção")}</strong>
              </div>
              <div className="studio-quick-grid">
                <button
                  type="button"
                  className="studio-quick-btn"
                  onClick={() => onOpenBrowserUrl("https://studio.youtube.com/")}
                >
                  <Globe size={16} />
                  <span>YouTube Studio</span>
                </button>
                <button
                  type="button"
                  className="studio-quick-btn"
                  onClick={() => onOpenBrowserUrl("https://higgsfield.ai/")}
                >
                  <Sparkles size={16} />
                  <span>Higgsfield</span>
                </button>
                <button
                  type="button"
                  className="studio-quick-btn"
                  onClick={() => setTab("radar")}
                >
                  <Radar size={16} />
                  <span>{tr("Radar & Cortes")}</span>
                </button>
                <button
                  type="button"
                  className="studio-quick-btn"
                  onClick={() => setTab("agenda")}
                >
                  <Calendar size={16} />
                  <span>{tr("Agenda de publicação")}</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      ) : tab === "episodios" ? (
        <div className={`studio-episodes-split ${mobileDeskOpen ? "mobile-desk-open" : ""}`}>
          <div className="studio-kanban">
            {KANBAN_COLUMNS.map((col) => {
              const colEps = filteredEpisodes.filter((e) => {
                const st = normalizeEpisodeStatus(e.status);
                return col.id === "agendado"
                  ? st === "agendado" || st === "publicado"
                  : st === col.id;
              });
              return (
                <div key={col.id} className="studio-column">
                  <div className="studio-col-head">
                    <span
                      className="studio-dot"
                      style={{ background: col.accent }}
                    />
                    <strong>{col.label()}</strong>
                    <span className="count">{colEps.length}</span>
                  </div>
                  <div className="studio-col-list">
                    {colEps.map((ep) => {
                      const sr = seriesList.find((s) => s.id === ep.seriesId);
                      const fmt = sr ? STUDIO_FORMATS[sr.format] : undefined;
                      const edTask = taskStatusOf(ep.edicaoTaskId);
                      const asTask = taskStatusOf(ep.assetsTaskId);
                      const selected = selectedEp?.id === ep.id;
                      return (
                        <div
                          key={ep.id}
                          role="button"
                          tabIndex={0}
                          className={`studio-ep-card ${selected ? "selected" : ""}`}
                          onClick={() => {
                            setSelectedEpId(ep.id);
                            setMobileDeskOpen(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              setSelectedEpId(ep.id);
                              setMobileDeskOpen(true);
                            }
                          }}
                        >
                          <div className="studio-ep-top">
                            <div className="studio-ep-thumb">
                              {ep.coverFile ? (
                                <img
                                  src={studioMediaUrl(ep.id, ep.coverFile)}
                                  alt=""
                                />
                              ) : (
                                <span>{fmt?.icon || "🎬"}</span>
                              )}
                            </div>
                            <div className="studio-ep-meta">
                              <span className="studio-ep-num">
                                #{String(ep.number).padStart(2, "0")} ·{" "}
                                {sr?.name || tr("Série")}
                              </span>
                              <strong className="studio-ep-title">
                                {ep.title}
                              </strong>
                              {ep.pilot?.active && (
                                <span className="studio-pilot-chip">
                                  <Zap size={11} />
                                  {tr("Piloto ativo")}
                                </span>
                              )}
                              {ep.status === "publicado" && (
                                <span className="badge">{tr("Publicado")}</span>
                              )}
                            </div>
                          </div>

                          {fmt && (
                            <div className="studio-stage-dots" title={fmt.stages[ep.stage] || ""}>
                              {fmt.stages.map((st, idx) => (
                                <span
                                  key={st}
                                  className={`stage-dot ${idx <= ep.stage ? "done" : ""}`}
                                  title={st}
                                />
                              ))}
                              <small>{fmt.stages[ep.stage] || fmt.stages[0]}</small>
                            </div>
                          )}

                          <div className="studio-ep-footer">
                            <div className="studio-role-pills">
                              <span className={`role-pill ${edTask?.status === "running" ? "live" : ""}`}>
                                🎬 {edTask ? agentNames[edTask.agent] : tr("Edição")}
                              </span>
                              {asTask && (
                                <span className={`role-pill ${asTask.status === "running" ? "live" : ""}`}>
                                  🎨 {agentNames[asTask.agent]}
                                </span>
                              )}
                            </div>
                            <div
                              className="studio-move-btns"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="icon"
                                disabled={ep.status === "roteiro"}
                                title={tr("Mover para etapa anterior")}
                                onClick={() => void moveEpisodeStatus(ep, -1)}
                              >
                                <ChevronLeft size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon"
                                disabled={ep.status === "publicado"}
                                title={tr("Avançar coluna")}
                                onClick={() => void moveEpisodeStatus(ep, 1)}
                              >
                                <ChevronRight size={13} />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {!colEps.length && (
                      <p className="studio-col-empty">{tr("Sem episódios")}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <aside className="studio-desk">
            {!selectedEp ? (
              <div className="panel-empty">
                <Film size={28} />
                <p>{tr("Selecione ou crie um episódio")}</p>
                <small>
                  {tr(
                    "Aqui ficam o player 9:16, os agentes Edição/Assets, o Piloto automático e o pacote de publicação.",
                  )}
                </small>
              </div>
            ) : (
              <>
                <div className="studio-desk-head">
                  <button
                    type="button"
                    className="icon studio-desk-back"
                    aria-label={tr("Voltar aos episódios")}
                    title={tr("Voltar aos episódios")}
                    onClick={() => setMobileDeskOpen(false)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <div className="studio-desk-head-info">
                    <span className="studio-ep-num">
                      #{String(selectedEp.number).padStart(2, "0")} ·{" "}
                      {selectedEpSeries?.name}
                    </span>
                    <h3>{selectedEp.title}</h3>
                  </div>
                  <button
                    type="button"
                    className="icon danger-icon"
                    title={tr("Excluir episódio")}
                    onClick={() =>
                      void run(async () => {
                        await api("studio.episode.delete", {
                          id: selectedEp.id,
                        });
                        setSelectedEpId("");
                        await refreshStudio();
                      })
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                <div className="studio-preview-box">
                  {selectedEp.videoFile ? (
                    <video
                      key={`${selectedEp.id}:${selectedEp.videoFile}`}
                      className="studio-video-player"
                      controls
                      preload="metadata"
                      poster={
                        selectedEp.coverFile
                          ? studioMediaUrl(selectedEp.id, selectedEp.coverFile)
                          : undefined
                      }
                      src={studioMediaUrl(selectedEp.id, selectedEp.videoFile)}
                    />
                  ) : selectedEp.coverFile ? (
                    <img
                      className="studio-cover-preview"
                      src={studioMediaUrl(selectedEp.id, selectedEp.coverFile)}
                      alt={selectedEp.title}
                    />
                  ) : (
                    <div className="studio-preview-empty">
                      <Video size={26} />
                      <span>{tr("Prévia 9:16 / vídeo final")}</span>
                      <small>{tr("Aparece aqui assim que o render for salvo na pasta.")}</small>
                    </div>
                  )}
                </div>

                <div className="studio-desk-ctas">
                  <button
                    type="button"
                    className="primary compact"
                    onClick={() => void launchEpisodeChat(selectedEp, "edicao", false)}
                  >
                    <MessageSquare size={13} />
                    {tr("Chat · Edição")}
                  </button>
                  <button
                    type="button"
                    className="quiet compact"
                    onClick={() => void launchEpisodeChat(selectedEp, "assets", false)}
                  >
                    <Palette size={13} />
                    {tr("Chat · Assets")}
                  </button>
                  <button
                    type="button"
                    className="quiet compact"
                    title={tr("Abrir chat do episódio já com o Navegador interno lado a lado")}
                    onClick={() =>
                      void launchEpisodeChat(selectedEp, selectedEp.activeRole, true)
                    }
                  >
                    <Globe size={13} />
                    {tr("+ Navegador")}
                  </button>
                </div>

                <div className="studio-desk-tabs">
                  {(
                    [
                      ["edicao", tr("Edição")],
                      ["assets", tr("Assets")],
                      ["publicar", tr("Publicar")],
                      ["biblia", tr("Bíblia")],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={deskTab === id ? "selected" : ""}
                      onClick={() => setDeskTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="studio-desk-body">
                  {deskTab === "edicao" && (
                    <div className="studio-desk-section">
                      <div className="studio-field-row">
                        <label>
                          {tr("Coluna")}
                          <select
                            value={normalizeEpisodeStatus(selectedEp.status)}
                            onChange={(e) =>
                              void run(() =>
                                api("studio.episode.update", {
                                  id: selectedEp.id,
                                  patch: {
                                    status: e.target.value as StudioEpisodeStatus,
                                  },
                                }),
                              ).then(refreshStudio)
                            }
                          >
                            <option value="roteiro">{tr("Roteiro")}</option>
                            <option value="producao">{tr("Produzindo")}</option>
                            <option value="revisao">{tr("Para revisar")}</option>
                            <option value="agendado">{tr("Agendado")}</option>
                            <option value="publicado">{tr("Publicado")}</option>
                          </select>
                        </label>
                        {selectedEpSeries && (
                          <label>
                            {tr("Etapa")}
                            <select
                              value={selectedEp.stage}
                              onChange={(e) =>
                                void run(() =>
                                  api("studio.episode.update", {
                                    id: selectedEp.id,
                                    patch: { stage: Number(e.target.value) },
                                  }),
                                ).then(refreshStudio)
                              }
                            >
                              {STUDIO_FORMATS[selectedEpSeries.format].stages.map(
                                (st, i) => (
                                  <option key={st} value={i}>
                                    {i + 1}. {st}
                                  </option>
                                ),
                              )}
                            </select>
                          </label>
                        )}
                      </div>

                      <div className="studio-pilot-box">
                        <div>
                          <strong>{tr("Piloto automático")}</strong>
                          <small>
                            {selectedEp.pilot?.active
                              ? tr("Produção autônoma em andamento na conversa de Edição.")
                              : tr("Roda roteiro, assets, áudio, render e publicacao.json sem pausas.")}
                          </small>
                        </div>
                        {selectedEp.pilot?.active ? (
                          <button
                            type="button"
                            className="quiet compact"
                            onClick={() =>
                              void run(() =>
                                api("studio.episode.stopPilot", {
                                  id: selectedEp.id,
                                }),
                              ).then(refreshStudio)
                            }
                          >
                            <Square size={12} />
                            {tr("Parar")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="primary compact"
                            onClick={() => {
                              setPilotOrientation("");
                              setModal("pilot");
                            }}
                          >
                            <Play size={12} />
                            {tr("Iniciar")}
                          </button>
                        )}
                      </div>

                      <div className="studio-files-list">
                        <div className="studio-subhead">
                          <span>{tr("Arquivos do episódio")}</span>
                          <small>{epFiles.length}</small>
                        </div>
                        {loadingFiles ? (
                          <p className="help">
                            <LoaderCircle size={12} className="spin" />{" "}
                            {tr("Lendo pasta…")}
                          </p>
                        ) : !epFiles.length ? (
                          <p className="help studio-empty-folder" title={selectedEp.folder}>
                            {tr("Pasta vazia:")}{" "}
                            <code>{shortFolderLabel(selectedEp.folder)}</code>
                          </p>
                        ) : (
                          epFiles.slice(0, 20).map((f) => (
                            <div key={f.relPath} className="studio-file-row">
                              <span className="truncate" title={f.relPath}>
                                {f.relPath}
                              </span>
                              {f.kind === "video" && (
                                <button
                                  type="button"
                                  className="text-button"
                                  onClick={() =>
                                    void run(() =>
                                      api("studio.episode.update", {
                                        id: selectedEp.id,
                                        patch: { videoFile: f.relPath },
                                      }),
                                    ).then(refreshStudio)
                                  }
                                >
                                  {selectedEp.videoFile === f.relPath
                                    ? tr("Em prévia")
                                    : tr("Usar vídeo")}
                                </button>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {deskTab === "assets" && (
                    <div className="studio-desk-section">
                      <div className="studio-subhead">
                        <span>{tr("Imagens e keyframes do episódio")}</span>
                        <button
                          type="button"
                          className="quiet compact"
                          onClick={() =>
                            void launchEpisodeChat(selectedEp, "assets", false)
                          }
                        >
                          <Palette size={12} />
                          {tr("Gerar via GPT Image")}
                        </button>
                      </div>
                      {approveTarget && selectedEpSeries && (
                        <form
                          className="studio-approve-inline"
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!approveTarget.name.trim()) return;
                            void run(async () => {
                              await api("studio.cast.approve", {
                                seriesId: selectedEpSeries.id,
                                episodeId: selectedEp.id,
                                sourcePath: approveTarget.file,
                                name: approveTarget.name.trim(),
                                kind: approveTarget.kind,
                              });
                              setApproveTarget(undefined);
                              await refreshStudio();
                            });
                          }}
                        >
                          <strong>{tr("Aprovar para a série")}</strong>
                          <input
                            placeholder={tr("Nome (ex.: Arthur, Cenário Arena)")}
                            value={approveTarget.name}
                            onChange={(e) =>
                              setApproveTarget({
                                ...approveTarget,
                                name: e.target.value,
                              })
                            }
                          />
                          <div className="studio-row-btns">
                            <select
                              value={approveTarget.kind}
                              onChange={(e) =>
                                setApproveTarget({
                                  ...approveTarget,
                                  kind: e.target.value as "character" | "style",
                                })
                              }
                            >
                              <option value="character">{tr("Elenco / Personagem")}</option>
                              <option value="style">{tr("Referência de Estilo")}</option>
                            </select>
                            <button type="submit" className="primary compact">
                              <Check size={12} />
                              {tr("Aprovar")}
                            </button>
                            <button
                              type="button"
                              className="quiet compact"
                              onClick={() => setApproveTarget(undefined)}
                            >
                              {tr("Cancelar")}
                            </button>
                          </div>
                        </form>
                      )}
                      <div className="studio-asset-grid">
                        {epFiles
                          .filter((f) => f.kind === "image")
                          .map((img) => (
                            <div key={img.relPath} className="studio-asset-card">
                              <img
                                src={studioMediaUrl(selectedEp.id, img.relPath)}
                                alt={img.name}
                              />
                              <div className="studio-asset-actions">
                                <span className="truncate" title={img.relPath}>
                                  {img.name}
                                </span>
                                <div className="studio-row-btns">
                                  <button
                                    type="button"
                                    className="quiet compact"
                                    onClick={() =>
                                      setApproveTarget({
                                        file: img.relPath,
                                        name: img.name.replace(/\.[^.]+$/, ""),
                                        kind: "character",
                                      })
                                    }
                                  >
                                    <Star size={11} />
                                    {tr("Elenco")}
                                  </button>
                                  <button
                                    type="button"
                                    className="quiet compact"
                                    onClick={() =>
                                      void run(() =>
                                        api("studio.episode.update", {
                                          id: selectedEp.id,
                                          patch: { coverFile: img.relPath },
                                        }),
                                      ).then(refreshStudio)
                                    }
                                  >
                                    <ImageIcon size={11} />
                                    {tr("Capa")}
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        {!epFiles.some((f) => f.kind === "image") && (
                          <p className="help">
                            {tr(
                              "Nenhuma imagem na pasta ainda. Abra o Chat · Assets para gerar keyframes com GPT Image.",
                            )}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {deskTab === "publicar" && pubDraft && (
                    <div className="studio-desk-section">
                      <label>
                        {tr("Título de publicação")}
                        <input
                          value={pubDraft.title}
                          onChange={(e) =>
                            setPubDraft({ ...pubDraft, title: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        {tr("Descrição")}
                        <textarea
                          rows={4}
                          value={pubDraft.description}
                          onChange={(e) =>
                            setPubDraft({
                              ...pubDraft,
                              description: e.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        {tr("Tags (separadas por vírgula)")}
                        <input
                          value={pubTagsText}
                          onChange={(e) => setPubTagsText(e.target.value)}
                          placeholder="shorts, pixelart, anime"
                        />
                      </label>
                      <div className="studio-platforms">
                        {(["youtube", "instagram", "tiktok"] as const).map(
                          (pl) => (
                            <button
                              key={pl}
                              type="button"
                              className={`studio-pill ${pubDraft.platforms.includes(pl) ? "active" : ""}`}
                              onClick={() => void togglePlatform(pl)}
                            >
                              {pl === "youtube"
                                ? "YouTube"
                                : pl === "instagram"
                                  ? "Instagram"
                                  : "TikTok"}
                            </button>
                          ),
                        )}
                      </div>
                      <div className="studio-field-row">
                        <label>
                          {tr("Agendar para")}
                          <input
                            type="datetime-local"
                            value={pubDraft.scheduledAt || ""}
                            onChange={(e) =>
                              setPubDraft({
                                ...pubDraft,
                                scheduledAt: e.target.value,
                                status: e.target.value ? "agendado" : pubDraft.status,
                              })
                            }
                          />
                        </label>
                        <label>
                          {tr("Status")}
                          <select
                            value={pubDraft.status}
                            onChange={(e) =>
                              setPubDraft({
                                ...pubDraft,
                                status: e.target
                                  .value as StudioPublishMeta["status"],
                              })
                            }
                          >
                            <option value="rascunho">{tr("Rascunho")}</option>
                            <option value="pronto">{tr("Pronto")}</option>
                            <option value="agendado">{tr("Agendado")}</option>
                            <option value="publicado">{tr("Publicado")}</option>
                          </select>
                        </label>
                      </div>
                      <div className="studio-field-row">
                        <label>
                          {tr("Conta YouTube (envio automático)")}
                          <select
                            value={pubAccountId}
                            onChange={(e) => setPubAccountId(e.target.value)}
                          >
                            <option value="">
                              {tr("Selecione uma conta conectada")}
                            </option>
                            {youtubeAccounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.name}
                                {acc.tokenExpired
                                  ? ` (${tr("Login vencido")})`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {tr("Visibilidade")}
                          <select
                            value={pubDraft.visibility || "private"}
                            onChange={(e) =>
                              setPubDraft({
                                ...pubDraft,
                                visibility: e.target.value as
                                  | "public"
                                  | "unlisted"
                                  | "private",
                              })
                            }
                          >
                            <option value="private">{tr("Privado")}</option>
                            <option value="unlisted">
                              {tr("Não listado")}
                            </option>
                            <option value="public">{tr("Público")}</option>
                          </select>
                        </label>
                      </div>
                      <div className="studio-row-btns">
                        <button
                          type="button"
                          className="primary compact"
                          disabled={
                            publishingEp ||
                            !pubAccountId ||
                            !(pubDraft.videoFile || selectedEp.videoFile)
                          }
                          title={
                            !pubAccountId
                              ? tr(
                                  "Importe a configuração do Quadro para conectar uma conta do YouTube",
                                )
                              : !(pubDraft.videoFile || selectedEp.videoFile)
                                ? tr("Selecione um vídeo final antes de enviar")
                                : undefined
                          }
                          onClick={() => void publishSelectedEpisode()}
                        >
                          {publishingEp ? (
                            <LoaderCircle size={13} className="spin" />
                          ) : (
                            <Send size={13} />
                          )}
                          {publishingEp
                            ? tr("Enviando…")
                            : pubDraft.scheduledAt?.trim()
                              ? tr("Agendar no YouTube")
                              : tr("Enviar ao YouTube")}
                        </button>
                        <button
                          type="button"
                          className="quiet compact"
                          onClick={() => void savePublishPackage()}
                        >
                          <Save size={13} />
                          {tr("Salvar publicacao.json")}
                        </button>
                        <button
                          type="button"
                          className="quiet compact"
                          onClick={() =>
                            onOpenBrowserUrl("https://studio.youtube.com/")
                          }
                        >
                          <Globe size={13} />
                          YouTube Studio
                        </button>
                      </div>
                      {pubDraft.publishedUrl && (
                        <div className="studio-published-link">
                          <CheckCircle2 size={13} />
                          <span>{tr("Publicado no YouTube:")}</span>
                          <button
                            type="button"
                            className="text-button"
                            onClick={() =>
                              onOpenBrowserUrl(pubDraft.publishedUrl!)
                            }
                          >
                            <ExternalLink size={12} />
                            {pubDraft.publishedUrl}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {deskTab === "biblia" && selectedEpSeries && (
                    <div className="studio-desk-section">
                      <div className="studio-subhead">
                        <strong>{selectedEpSeries.name}</strong>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            setBibleSeriesId(selectedEpSeries.id);
                            setTab("biblia");
                          }}
                        >
                          {tr("Editar Bíblia completa")}
                        </button>
                      </div>
                      <pre className="studio-bible-preview">
                        {selectedEpSeries.bible || tr("Bíblia vazia.")}
                      </pre>
                      {selectedEpSeries.cast.length > 0 && (
                        <>
                          <div className="studio-subhead">
                            <span>{tr("Elenco e Estilo aprovados")}</span>
                            <small>{selectedEpSeries.cast.length}</small>
                          </div>
                          <div className="studio-cast-mini">
                            {selectedEpSeries.cast.map((c) => (
                              <div key={c.id} className="studio-cast-chip">
                                <img
                                  src={studioSeriesMediaUrl(
                                    selectedEpSeries.id,
                                    c.file,
                                  )}
                                  alt={c.name}
                                />
                                <span>{c.name}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      ) : tab === "radar" ? (
        <div className="studio-body">
          <div className="studio-radar-bars">
            <form
              className="studio-radar-search"
              onSubmit={(e) => {
                e.preventDefault();
                if (!radarQuery.trim()) return;
                setRadarSearching(true);
                void run(() =>
                  api("studio.radar.search", {
                    query: radarQuery.trim(),
                    maxResults: 6,
                    channelId: channelId || undefined,
                    seriesId: seriesId || undefined,
                  }),
                )
                  .then(() => {
                    setRadarQuery("");
                    return refreshStudio();
                  })
                  .finally(() => setRadarSearching(false));
              }}
            >
              <Search size={14} />
              <input
                placeholder={tr("Buscar vídeos ou lives no YouTube via yt-dlp…")}
                value={radarQuery}
                onChange={(e) => setRadarQuery(e.target.value)}
              />
              <button
                type="submit"
                className="primary compact"
                disabled={radarSearching || !radarQuery.trim()}
              >
                {radarSearching ? (
                  <LoaderCircle size={13} className="spin" />
                ) : (
                  <Radar size={13} />
                )}
                {tr("Garimpar")}
              </button>
            </form>

            <form
              className="studio-radar-manual"
              onSubmit={(e) => {
                e.preventDefault();
                if (!radarManualUrl.trim()) return;
                void run(() =>
                  api("studio.radar.add", {
                    title: radarManualTitle.trim() || radarManualUrl.trim(),
                    url: radarManualUrl.trim(),
                    channelId: channelId || undefined,
                    seriesId: seriesId || undefined,
                  }),
                ).then(() => {
                  setRadarManualTitle("");
                  setRadarManualUrl("");
                  return refreshStudio();
                });
              }}
            >
              <input
                placeholder={tr("Título da ideia ou live")}
                value={radarManualTitle}
                onChange={(e) => setRadarManualTitle(e.target.value)}
              />
              <input
                placeholder="https://youtube.com/watch?v=…"
                value={radarManualUrl}
                onChange={(e) => setRadarManualUrl(e.target.value)}
              />
              <button
                type="submit"
                className="quiet compact"
                disabled={!radarManualUrl.trim()}
              >
                <Plus size={13} />
                {tr("Salvar no Radar")}
              </button>
            </form>
          </div>

          <div className="studio-radar-list">
            {radarItems.map((item: StudioRadarItem) => {
              const targetSeries =
                item.seriesId || seriesId || filteredSeries[0]?.id || seriesList[0]?.id;
              return (
                <div key={item.id} className="studio-radar-card">
                  <div className="studio-radar-info">
                    <div className="studio-row-btns">
                      <span className="badge">{item.status}</span>
                      {item.channelName && <small>{item.channelName}</small>}
                      {item.durationSec ? (
                        <small>{formatDuration(item.durationSec)}</small>
                      ) : null}
                    </div>
                    <strong>{item.title}</strong>
                    <small className="truncate">{item.url}</small>
                  </div>
                  <div className="studio-row-btns">
                    <button
                      type="button"
                      className="quiet compact"
                      onClick={() => onOpenBrowserUrl(item.url)}
                    >
                      <Globe size={13} />
                      {tr("Abrir no Navegador")}
                    </button>
                    {targetSeries && item.status !== "adaptado" && (
                      <button
                        type="button"
                        className="primary compact"
                        onClick={() =>
                          void run(async () => {
                            const res = await api<{ episode: StudioEpisode }>(
                              "studio.radar.convert",
                              { radarId: item.id, seriesId: targetSeries },
                            );
                            await refreshStudio();
                            if (res?.episode?.id) {
                              setSelectedEpId(res.episode.id);
                              setTab("episodios");
                            }
                          })
                        }
                      >
                        <Clapperboard size={13} />
                        {tr("Adaptar / Criar episódio")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon danger-icon"
                      title={tr("Remover do Radar")}
                      onClick={() =>
                        void run(() =>
                          api("studio.radar.remove", { id: item.id }),
                        ).then(refreshStudio)
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
            {!radarItems.length && (
              <div className="panel-empty">
                <Radar size={28} />
                <p>{tr("Radar vazio")}</p>
                <small>
                  {tr(
                    "Busque lives/vídeos com yt-dlp ou cole links acima para transformar em episódios ou lotes de cortes.",
                  )}
                </small>
              </div>
            )}
          </div>
        </div>
      ) : tab === "agenda" ? (
        <div className="studio-body">
          <div className="studio-card">
            <div className="studio-card-head">
              <div className="studio-row-btns">
                <KeyRound size={14} />
                <strong>{tr("Contas conectadas (Envio automático)")}</strong>
                <span className="count">{accounts.length}</span>
              </div>
              <button
                type="button"
                className="quiet compact"
                onClick={() => configFileRef.current?.click()}
              >
                <Upload size={13} />
                {tr("Importar Config")}
              </button>
            </div>
            {!accounts.length ? (
              <p className="help">
                {tr(
                  "Nenhuma conta conectada ainda. Clique em Importar Config para trazer os canais e logins OAuth do Quadro (os tokens ficam cifrados).",
                )}
              </p>
            ) : (
              <div className="studio-accounts-list">
                {accounts.map((acc) => {
                  const linkedNames = channels
                    .filter((ch) => ch.accounts?.[acc.platform] === acc.id)
                    .map((ch) => ch.name);
                  const testing = testingAccountId === acc.id;
                  return (
                    <div key={acc.id} className="studio-account-row">
                      <div className="studio-schedule-info">
                        <div className="studio-row-btns">
                          <span className="badge">
                            {acc.platform === "youtube"
                              ? "YouTube"
                              : acc.platform === "instagram"
                                ? "Instagram"
                                : "TikTok"}
                          </span>
                          <strong>{acc.name}</strong>
                          <span
                            className={`studio-acc-status ${acc.tokenExpired ? "expired" : "ok"}`}
                          >
                            {acc.tokenExpired ? (
                              <>
                                <AlertTriangle size={11} />
                                {tr("Login vencido")}
                              </>
                            ) : (
                              <>
                                <CheckCircle2 size={11} />
                                {tr("Conectada")}
                              </>
                            )}
                          </span>
                        </div>
                        <small>
                          {linkedNames.length
                            ? linkedNames.join(" · ")
                            : tr("Sem canal vinculado")}
                        </small>
                      </div>
                      <div className="studio-row-btns">
                        <button
                          type="button"
                          className="quiet compact"
                          disabled={testing}
                          onClick={() => void testConnectedAccount(acc)}
                        >
                          {testing ? (
                            <LoaderCircle size={12} className="spin" />
                          ) : (
                            <RefreshCw size={12} />
                          )}
                          {tr("Testar login")}
                        </button>
                        <button
                          type="button"
                          className="icon danger-icon"
                          title={tr("Remover conta")}
                          onClick={() =>
                            void run(() =>
                              api("studio.account.remove", { id: acc.id }),
                            ).then(refreshStudio)
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="studio-card">
            <div className="studio-card-head">
              <strong>{tr("Fila de publicação e agenda")}</strong>
              <button
                type="button"
                className="quiet compact"
                onClick={() => onOpenBrowserUrl("https://studio.youtube.com/")}
              >
                <Globe size={13} />
                {tr("Abrir YouTube Studio")}
              </button>
            </div>
            {!scheduleQueue.length ? (
              <p className="help">
                {tr(
                  "Nenhum episódio agendado ou pronto para publicar. Preencha a aba Publicar na Mesa do Episódio.",
                )}
              </p>
            ) : (
              <div className="studio-schedule-list">
                {scheduleQueue.map((ep) => {
                  const ch = channels.find((c) => c.id === ep.channelId);
                  const sr = seriesList.find((s) => s.id === ep.seriesId);
                  return (
                    <div key={ep.id} className="studio-schedule-row">
                      <div className="studio-schedule-date">
                        <Calendar size={14} />
                        <span>
                          {ep.publish?.scheduledAt
                            ? new Date(ep.publish.scheduledAt).toLocaleString(
                                "pt-BR",
                                { dateStyle: "short", timeStyle: "short" },
                              )
                            : tr("Sem data")}
                        </span>
                      </div>
                      <div className="studio-schedule-info">
                        <strong>
                          #{String(ep.number).padStart(2, "0")}{" "}
                          {ep.publish?.title || ep.title}
                        </strong>
                        <small>
                          {ch?.name} · {sr?.name} ·{" "}
                          {(ep.publish?.platforms ?? ["youtube"]).join(" / ")}
                        </small>
                      </div>
                      <span className="badge">{ep.status}</span>
                      <button
                        type="button"
                        className="quiet compact"
                        onClick={() => {
                          setSelectedEpId(ep.id);
                          setDeskTab("publicar");
                          setTab("episodios");
                        }}
                      >
                        <Send size={12} />
                        {tr("Editar")}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="studio-body studio-bible-layout">
          {!activeBibleSeries ? (
            <div className="panel-empty">
              <BookOpen size={28} />
              <p>{tr("Crie uma série para editar sua Bíblia e Elenco")}</p>
              <button
                type="button"
                className="primary compact"
                onClick={openNewSeries}
              >
                <Plus size={14} />
                {tr("Nova série")}
              </button>
            </div>
          ) : (
            <>
              <section className="studio-card studio-bible-editor">
                <div className="studio-card-head">
                  <div className="studio-row-btns">
                    <select
                      value={activeBibleSeries.id}
                      onChange={(e) => setBibleSeriesId(e.target.value)}
                    >
                      {seriesList.map((s) => (
                        <option key={s.id} value={s.id}>
                          {STUDIO_FORMATS[s.format]?.icon} {s.name}
                        </option>
                      ))}
                    </select>
                    <span className="badge">
                      {STUDIO_FORMATS[activeBibleSeries.format]?.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="primary compact"
                    onClick={() =>
                      void run(() =>
                        api("studio.bible.save", {
                          seriesId: activeBibleSeries.id,
                          bible: bibleDraft,
                        }),
                      ).then(refreshStudio)
                    }
                  >
                    <Save size={13} />
                    {tr("Salvar Bíblia")}
                  </button>
                </div>
                <textarea
                  className="studio-bible-textarea"
                  value={bibleDraft}
                  onChange={(e) => setBibleDraft(e.target.value)}
                />
              </section>

              <section className="studio-card studio-cast-panel">
                <div className="studio-card-head">
                  <strong>
                    <Layers size={14} /> {tr("Elenco & Estilo aprovados")}
                  </strong>
                  <span className="count">{activeBibleSeries.cast.length}</span>
                </div>
                {!activeBibleSeries.cast.length ? (
                  <p className="help">
                    {tr(
                      "Ainda não há referências aprovadas. Na aba Assets de um episódio, clique em 'Elenco' em qualquer imagem gerada.",
                    )}
                  </p>
                ) : (
                  <div className="studio-cast-grid">
                    {activeBibleSeries.cast.map((c) => (
                      <div key={c.id} className="studio-asset-card">
                        <img
                          src={studioSeriesMediaUrl(activeBibleSeries.id, c.file)}
                          alt={c.name}
                        />
                        <div className="studio-asset-actions">
                          <div>
                            <strong>{c.name}</strong>
                            <small>
                              {c.kind === "style" ? tr("Estilo") : tr("Elenco")}
                            </small>
                          </div>
                          <button
                            type="button"
                            className="icon danger-icon"
                            title={tr("Remover referência")}
                            onClick={() =>
                              void run(() =>
                                api("studio.cast.remove", {
                                  seriesId: activeBibleSeries.id,
                                  castId: c.id,
                                }),
                              ).then(refreshStudio)
                            }
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {modal === "channel"
                  ? tr("Novo canal")
                  : modal === "series"
                    ? tr("Nova série")
                    : modal === "episode"
                      ? tr("Novo episódio")
                      : modal === "pilot"
                        ? tr("Iniciar Piloto automático")
                        : tr("Importar workspace do Quadro")}
              </h3>
              <button
                type="button"
                className="icon"
                onClick={() => setModal(null)}
              >
                <X size={16} />
              </button>
            </div>

            {modal === "channel" && (
              <form className="studio-form" onSubmit={(e) => void saveChannelSubmit(e)}>
                <label>
                  {tr("Nome do canal")}
                  <input
                    autoFocus
                    required
                    placeholder="Ex.: MangaToPixel, Missão Falhada, World In Graphs"
                    value={chName}
                    onChange={(e) => setChName(e.target.value)}
                  />
                </label>
                <div className="studio-field-row">
                  <label>
                    {tr("@Arroba (opcional)")}
                    <input
                      placeholder="@mangatopixel"
                      value={chHandle}
                      onChange={(e) => setChHandle(e.target.value)}
                    />
                  </label>
                  <label>
                    {tr("Idioma")}
                    <select value={chLang} onChange={(e) => setChLang(e.target.value)}>
                      <option value="pt-BR">Português (pt-BR)</option>
                      <option value="en">English (en)</option>
                      <option value="es">Español (es)</option>
                    </select>
                  </label>
                </div>
                <label>
                  {tr("Cor do canal")}
                  <div className="studio-color-row">
                    {CHANNEL_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`studio-color-swatch ${chColor === c ? "selected" : ""}`}
                        style={{ background: c }}
                        onClick={() => setChColor(c)}
                      />
                    ))}
                  </div>
                </label>
                <label>
                  {tr("Regras do canal (enviadas aos agentes)")}
                  <textarea
                    rows={3}
                    placeholder={tr("Tom, público, restrições de título/capa…")}
                    value={chRules}
                    onChange={(e) => setChRules(e.target.value)}
                  />
                </label>
                <div className="modal-actions">
                  <button type="button" className="quiet" onClick={() => setModal(null)}>
                    {tr("Cancelar")}
                  </button>
                  <button type="submit" className="primary">
                    {tr("Criar canal")}
                  </button>
                </div>
              </form>
            )}

            {modal === "series" && (
              <form className="studio-form" onSubmit={(e) => void saveSeriesSubmit(e)}>
                <label>
                  {tr("Canal")}
                  <select
                    required
                    value={srChannelId}
                    onChange={(e) => setSrChannelId(e.target.value)}
                  >
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr("Nome da série")}
                  <input
                    autoFocus
                    required
                    placeholder="Ex.: TBATE Pixel, Cortes GameplayRJ"
                    value={srName}
                    onChange={(e) => setSrName(e.target.value)}
                  />
                </label>
                <div className="studio-field-row">
                  <label>
                    {tr("Formato")}
                    <select
                      value={srFormat}
                      onChange={(e) =>
                        setSrFormat(e.target.value as StudioFormatId)
                      }
                    >
                      {(state?.formats ?? []).map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.icon} {f.name} ({f.aspect})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {tr("Continuidade")}
                    <select
                      value={srContinuity}
                      onChange={(e) =>
                        setSrContinuity(
                          e.target.value as "avulso" | "continuo",
                        )
                      }
                    >
                      <option value="avulso">{tr("Episódios avulsos")}</option>
                      <option value="continuo">{tr("História contínua")}</option>
                    </select>
                  </label>
                </div>
                <label>
                  {tr("Descrição curta")}
                  <input
                    value={srDesc}
                    onChange={(e) => setSrDesc(e.target.value)}
                    placeholder={tr("Premissa rápida da série")}
                  />
                </label>
                <div className="modal-actions">
                  <button type="button" className="quiet" onClick={() => setModal(null)}>
                    {tr("Cancelar")}
                  </button>
                  <button type="submit" className="primary">
                    {tr("Criar série")}
                  </button>
                </div>
              </form>
            )}

            {modal === "episode" && (
              <form className="studio-form" onSubmit={(e) => void createEpisodeSubmit(e)}>
                <label>
                  {tr("Série")}
                  <select
                    required
                    value={epSeriesId}
                    onChange={(e) => setEpSeriesId(e.target.value)}
                  >
                    {seriesList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {STUDIO_FORMATS[s.format]?.icon} {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr("Título do episódio")}
                  <input
                    autoFocus
                    required
                    placeholder="Ex.: Arthur vs Alea — Clímax da Arena"
                    value={epTitle}
                    onChange={(e) => setEpTitle(e.target.value)}
                  />
                </label>
                <label>
                  {tr("Link da live / fonte (opcional)")}
                  <input
                    placeholder="https://youtube.com/watch?v=…"
                    value={epLiveUrl}
                    onChange={(e) => setEpLiveUrl(e.target.value)}
                  />
                </label>
                <label>
                  {tr("Notas iniciais")}
                  <textarea
                    rows={3}
                    value={epNotes}
                    onChange={(e) => setEpNotes(e.target.value)}
                  />
                </label>
                <div className="modal-actions">
                  <button type="button" className="quiet" onClick={() => setModal(null)}>
                    {tr("Cancelar")}
                  </button>
                  <button type="submit" className="primary">
                    {tr("Criar episódio")}
                  </button>
                </div>
              </form>
            )}

            {modal === "pilot" && selectedEp && (
              <form className="studio-form" onSubmit={(e) => void launchPilotSubmit(e)}>
                <p className="help">
                  {tr(
                    "O Piloto automático abre a conversa de Edição em Modo Orquestrador com toda a Bíblia, Elenco e diretrizes do formato, executando do roteiro até o vídeo final e publicacao.json sem pausar para perguntas.",
                  )}
                </p>
                <label>
                  {tr("Orientação para este episódio (opcional)")}
                  <textarea
                    autoFocus
                    rows={4}
                    placeholder={tr(
                      "Ex.: Foco em batalha intensa nos primeiros 3s, 55s de duração, trilha épica sombria…",
                    )}
                    value={pilotOrientation}
                    onChange={(e) => setPilotOrientation(e.target.value)}
                  />
                </label>
                <div className="modal-actions">
                  <button type="button" className="quiet" onClick={() => setModal(null)}>
                    {tr("Cancelar")}
                  </button>
                  <button type="submit" className="primary">
                    <Zap size={14} />
                    {tr("Lançar Piloto automático")}
                  </button>
                </div>
              </form>
            )}

            {modal === "import" && (
              <form
                className="studio-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!importPath.trim()) return;
                  void run(async () => {
                    await api("studio.importWorkspace", {
                      path: importPath.trim(),
                    });
                    setModal(null);
                    await refreshStudio();
                  });
                }}
              >
                <label>
                  {tr("Caminho da pasta do Quadro no servidor")}
                  <input
                    autoFocus
                    required
                    placeholder="/content/workspace/video-works"
                    value={importPath}
                    onChange={(e) => setImportPath(e.target.value)}
                  />
                </label>
                <div className="modal-actions">
                  <button type="button" className="quiet" onClick={() => setModal(null)}>
                    {tr("Cancelar")}
                  </button>
                  <button type="submit" className="primary">
                    {tr("Importar")}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
