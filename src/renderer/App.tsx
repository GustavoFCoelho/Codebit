import {
  memo,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  startTransition,
} from "react";
import {
  Code2,
  Forward,
  Plus,
  Search,
  Folder,
  FolderOpen,
  File,
  FileText,
  Settings as SettingsIcon,
  Layers,
  ChevronDown,
  ChevronRight,
  Paperclip,
  ArrowUp,
  Square,
  Trash2,
  X,
  Minus,
  Maximize2,
  Archive,
  ArchiveRestore,
  PanelRightClose,
  PanelRightOpen,
  ArrowRightLeft,
  Image as ImageIcon,
  Pencil,
  LoaderCircle,
  ShieldCheck,
  RefreshCw,
  Download,
  CircleAlert,
  TriangleAlert,
  Users,
  MessageSquare,
  ListOrdered,
  ListPlus,
  ChevronUp,
  Eye,
  EyeOff,
  Gauge,
  LayoutGrid,
  Gamepad2,
  FlaskConical,
  Zap,
  Brain,
  Network,
  CornerDownRight,
  Cloud,
  Globe,
  Clapperboard,
  Power,
  SlidersHorizontal,
  Box,
  Menu,
  Mic,
  MicOff,
  MoreHorizontal,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { selectedTaskModel } from "../shared/models";
import type {
  AgentCommand,
  AgentId,
  AgentInfo,
  Artifact,
  BoardCard,
  ColabBootResult,
  ColabState,
  Entry,
  ImageDocument,
  ImageModel,
  MarkdownDocument,
  MediaDocument,
  Model,
  Project,
  QuickRun,
  RemoteServerInfo,
  SavedPrompt,
  Snapshot,
  Task,
} from "../shared/types";
import {
  agentIds,
  agentNames,
  appVersion,
  imageProviderNames,
  codexCli,
} from "../shared/types";
import {
  api,
  artifactUrl,
  clearWebToken,
  connectRemote,
  disconnectRemote,
  fileName,
  fileUrl,
  getRemoteConfig,
  hasDesktopShell,
  isRemoteConnected,
  needsWebToken,
  onAppEvent,
  onConnectionChange,
  probeRemoteHealth,
  readBase64,
  saveWebToken,
  testRemoteConnection,
} from "./api";
import { CloudConnectModal, RemoteFolderModal } from "./CloudConnect";
import { CloudMonitor } from "./CloudMonitor";
import {
  ActivityIcon,
  AgentMark,
  formatTokens,
  RequestCard,
  SectionLabel,
  Switch,
  statusName,
  statusNames,
} from "./parts";
import { SettingsView } from "./Settings";
import { PromptList, PromptModal, QuickPanel } from "./Prompts";
import {
  isImagePath,
  isMarkdownPath,
  isMediaPath,
  isModel3DPath,
  linkedImage,
  linkMenu,
  LinkedText,
  MarkdownLink,
  markdownUrl,
  remarkFilePaths,
  isTextPath,
  type PathBase,
  type ResolvedPath,
} from "./mentions";
import { Inspector } from "./Inspector";
import { MarkdownModal } from "./MarkdownView";
import { ImageViewerModal } from "./ImageViewer";
import { MediaViewerModal } from "./MediaViewer";
import { ReviewerControl } from "./Reviewer";
import { SkillsControl } from "./SkillsManager";
import { Board, taskMime } from "./Board";
import { ContextMeter } from "./Context";
import { draftIds, getDraft, pruneDrafts, saveDraft } from "./drafts";
import { DraftInput, useEditorDraft } from "./DraftInput";
import { QuickChat, quickChatStatus, useQuickChat } from "./QuickChat";
import { VoicePanel, voicePhaseLabel } from "./Voice";
import type { VoiceState } from "../shared/voice";
import { GamingBench } from "./GamingBench";
import { SkillTester } from "./SkillTester";
import { BrowserPane } from "./BrowserPane";
import { StudioView } from "./Studio";
import { CodebitMark } from "./Mark";
import { MemberBadge } from "./MemberBadge";
import { uiLocale, effortName, setLanguage, tr, useLanguage } from "./i18n";
import { defaultLanguage } from "../shared/i18n";
type Modal = "new" | "handoff" | "rename" | "model" | null;
const MemoInspector = memo(Inspector);
// Same function identity across renders, always calling the latest version.
function useStable<T extends (...args: any[]) => any>(fn: T): T {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback(((...args) => latest.current(...args)) as T, []);
}
// Readable short model name when the CLI catalog has not resolved a label yet.
function friendlyModelName(raw: string): string {
  const id = raw.trim();
  if (!id) return "";
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)[-.](\d+)(?:[-.]\d+)?$/i.exec(id);
  if (claude) {
    const fam = claude[1].charAt(0).toUpperCase() + claude[1].slice(1).toLowerCase();
    return `${fam} ${claude[2]}.${claude[3]}`;
  }
  const gpt = /^gpt-(.+)$/i.exec(id);
  if (gpt) return `GPT-${gpt[1]}`;
  const gemini = /^gemini-([\d.]+)-(pro|flash)(?:-(high|low|medium|thinking))?$/i.exec(id);
  if (gemini) {
    const tier = gemini[2].charAt(0).toUpperCase() + gemini[2].slice(1).toLowerCase();
    return `Gemini ${gemini[1]} ${tier}`;
  }
  return id;
}
// Inline backtick code spans for short plain-text notices and warnings.
function renderInlineCode(text: string): ReactNode {
  if (!text.includes("`")) return text;
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  );
}
export default function App() {
  useLanguage();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, setSelected] = useState(
    localStorage.getItem("codebit.task") || "",
  );
  const [view, setView] = useState<
    | "workspace"
    | "settings"
    | "extensions"
    | "board"
    | "gaming"
    | "skill-tester"
    | "browser"
    | "studio"
    | "cloud"
  >("workspace");
  const [testerSkillId, setTesterSkillId] = useState<string>();
  const viewRef = useRef(view);
  viewRef.current = view;
  const [board, setBoard] = useState<BoardCard[]>([]);
  const [task, setTask] = useState<Task>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const editorDraft = useEditorDraft();
  const { text: draft, replace: setDraft } = editorDraft;
  const [attachments, setAttachments] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<Modal>(null);
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState("");
  const [newAgent, setNewAgent] = useState<AgentId>("codex");
  // The task being renamed, and the one waiting for delete confirmation.
  const [renameId, setRenameId] = useState<string>();
  const [deleting, setDeleting] = useState<Task>();
  // The project waiting for confirmation to leave Codebit.
  const [removing, setRemoving] = useState<Project>();
  const [removeWorktrees, setRemoveWorktrees] = useState(false);
  const [removeFolder, setRemoveFolder] = useState(false);
  // The composer popover open: agent and model, images, skills or reviewer.
  const [pop, setPop] = useState<
    "agent" | "images" | "skills" | "reviewer" | null
  >(null);
  // Sidebar sections the user collapsed, kept between sessions.
  const [collapsed, setCollapsed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("codebit.collapsed") || "[]");
    } catch {
      return [];
    }
  });
  const searchInput = useRef<HTMLInputElement>(null);
  const [hideContext, setHideContext] = useState(
    localStorage.getItem("codebit.hideContext") === "1",
  );
  const [hideThoughts, setHideThoughts] = useState(
    localStorage.getItem("codebit.hideThoughts") === "1",
  );
  // Commands and skills of the selected task's agent, keyed by task and agent.
  const [commands, setCommands] = useState<{
    key: string;
    list?: AgentCommand[];
    error?: string;
  }>({ key: "" });
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [paletteClosed, setPaletteClosed] = useState(false);
  const [worktree, setWorktree] = useState(false);
  const [summary, setSummary] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [panel, setPanel] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth > 820 : true,
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>();
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const mobileActionsRef = useRef<HTMLDivElement>(null);
  const [colabState, setColabState] = useState<ColabState>();
  const [webAuthRequired, setWebAuthRequired] = useState(() => needsWebToken());
  const [webAuthToken, setWebAuthToken] = useState("");
  const [webAuthBusy, setWebAuthBusy] = useState(false);
  const [webAuthError, setWebAuthError] = useState("");
  const [tab, setTab] = useState("Alterações");
  const [imageModels, setImageModels] = useState<ImageModel[]>([]);
  // How the model list is doing; a new attempt bumps retry.
  const [imageModelsLoad, setImageModelsLoad] = useState<{
    loading: boolean;
    error?: string;
    retry: number;
  }>({ loading: false, retry: 0 });
  const [imageProgress, setImageProgress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [selectedArtifact, setSelectedArtifact] = useState<string>();
  // Saved prompts: the form being edited and the panel with their runs.
  const [promptForm, setPromptForm] = useState<SavedPrompt | "new">();
  // An image file mentioned in the chat, shown in the side panel.
  const [openedImage, setOpenedImage] = useState<string>();
  // Markdown files opened in the built-in reader, as a navigation stack.
  const [markdownStack, setMarkdownStack] = useState<MarkdownDocument[]>([]);
  const [markdownLoading, setMarkdownLoading] = useState(false);
  // Image file opened in the built-in image viewer.
  const [imageDoc, setImageDoc] = useState<ImageDocument>();
  const [imageLoading, setImageLoading] = useState(false);
  // Video / 3D (.glb/.gltf) file opened in the built-in media viewer + loader.
  const [mediaDoc, setMediaDoc] = useState<MediaDocument>();
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickSelected, setQuickSelected] = useState<string>();
  const [cloudModal, setCloudModal] = useState(false);
  const [remoteFolderModal, setRemoteFolderModal] = useState(false);
  const [remoteActive, setRemoteActive] = useState(() => isRemoteConnected());
  const [remoteInfo, setRemoteInfo] = useState<RemoteServerInfo>();
  const [cloudBusy, setCloudBusy] = useState(false);
  const [remoteReachable, setRemoteReachable] = useState(false);
  // The quick chat panel; its messages live in QuickChat.tsx.
  const [chatOpen, setChatOpen] = useState(false);
  const quickChat = quickChatStatus(useQuickChat());
  const handoffDraft = useRef<{ id: string; text: string } | undefined>(
    undefined,
  );
  const [handoffSource, setHandoffSource] = useState<Task>();
  const [handoffLoading, setHandoffLoading] = useState(false);
  const [handoffError, setHandoffError] = useState("");
  const handoffRequest = useRef(0);
  const imageProgressByTask = useRef(new Map<string, string>());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const refreshing = useRef<{
    running?: Promise<void>;
    queued?: Promise<void>;
  }>({});
  // What is on screen of the open conversation, and the store revision it
  // was read at.
  const loaded = useRef<{
    id: string;
    boot: string;
    revision: number;
    entries: Entry[];
  }>(undefined);
  const bottom = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const scrollToEnd = () =>
    bottom.current?.scrollIntoView({ behavior: "instant", block: "end" });
  const run = useCallback(
    async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await work();
      } catch (e) {
        const msg = (e as Error).message.replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          "",
        );
        if (!hasDesktopShell() && /Token de acesso inválido/i.test(msg)) {
          clearWebToken();
          setWebAuthRequired(true);
          setWebAuthError(msg);
          return;
        }
        setError(msg);
      }
    },
    [],
  );
  function closeModal() {
    handoffRequest.current++;
    if (handoffLoading && handoffSource)
      void run(() => api("task.cancelHandoff", { id: handoffSource.id }));
    setHandoffLoading(false);
    setModal(null);
  }
  async function prepareHandoff(source: Task) {
    const request = ++handoffRequest.current;
    setHandoffSource(source);
    setSummary("");
    setHandoffError("");
    setHandoffLoading(true);
    setNewAgent(agentIds.find((a) => a !== source.agent) ?? "codex");
    setModal("handoff");
    try {
      const text = await api<string>("task.handoffSummary", { id: source.id });
      if (handoffRequest.current === request) setSummary(text);
    } catch (e) {
      if (handoffRequest.current === request)
        setHandoffError(
          (e as Error).message.replace(
            /^Error invoking remote method '[^']+': (?:Error: )?/, "",
          ),
        );
    } finally {
      if (handoffRequest.current === request) setHandoffLoading(false);
    }
  }
  // Streamed updates arrive many times a second, from every task at work.
  // One read runs at a time, and one more after it covers every update
  // that arrived meanwhile.
  function refresh(): Promise<void> {
    const state = refreshing.current;
    if (!state.running) {
      state.running = load().finally(() => {
        state.running = undefined;
      });
      return state.running;
    }
    state.queued ??= state.running
      .catch(() => {})
      .then(() => {
        state.queued = undefined;
        return refresh();
      });
    return state.queued;
  }
  async function load() {
    const data = await api<Snapshot>("snapshot");
    startTransition(() => setSnapshot(data));
    if (viewRef.current === "board") {
      setBoard(await api<BoardCard[]>("board.read"));
      return;
    }
    const id = selectedRef.current;
    if (id && data.tasks.some((t) => t.id === id)) {
      // With the conversation already loaded, only its changed entries come.
      const have = loaded.current?.id === id ? loaded.current : undefined;
      const value = await api<{
        task: Task;
        entries: Entry[];
        artifacts: Artifact[];
        partial: boolean;
        revision: number;
        boot: string;
      }>("task.read", {
        id,
        ...(have ? { since: have.revision, boot: have.boot } : {}),
      });
      if (selectedRef.current === id) {
        let list = value.entries;
        if (value.partial && have) {
          if (!value.entries.length) list = have.entries;
          else {
            const changed = new Map(value.entries.map((e) => [e.id, e]));
            list = have.entries.map((e) => {
              const next = changed.get(e.id);
              if (next) changed.delete(e.id);
              return next ?? e;
            });
            // The rest are new, already in the order they were created.
            list.push(...changed.values());
          }
        }
        loaded.current = {
          id,
          boot: value.boot,
          revision: value.revision,
          entries: list,
        };
        startTransition(() => {
          setTask(value.task);
          if (list !== have?.entries) setEntries(list);
          setArtifacts(value.artifacts);
        });
      }
    }
  }
  useEffect(() => {
    void run(refresh);
    void api<string | null>("markdown.pending")
      .then((pending) => {
        if (pending) void run(() => openMarkdown(pending));
      })
      .catch(() => {});
    void api<string | null>("image.pending")
      .then((pending) => {
        if (pending) void run(() => openImageModal(pending));
      })
      .catch(() => {});
    // The VM's keeper lost its long-running cells, or was never handed a
    // tunnel token: bring it a fresh one so it re-arms before Colab reclaims
    // the VM. Only the Desktop can; elsewhere the user is told.
    let healing = false;
    const healVmProtection = async () => {
      if (healing) return;
      healing = true;
      const warn = () =>
        setError(
          tr(
            "Esta VM está sem proteção contra a ociosidade do Colab e pode ser recolhida em cerca de 20 minutos. Abra Nuvem & VM e use Reiniciar serviço (manter VM).",
          ),
        );
      try {
        if (!hasDesktopShell()) return warn();
        const res = await api<ColabBootResult>("colab.attachVm", {});
        if (!res.vmProtected) warn();
      } catch {
        warn();
      } finally {
        healing = false;
      }
    };
    const syncRemoteInfo = () => {
      const active = isRemoteConnected();
      setRemoteActive(active);
      if (active) {
        void api<RemoteServerInfo>("server.info")
          .then((info) => {
            setRemoteInfo(info);
            const p = info.vmProtection;
            if (
              p &&
              (p.state !== "protegida" ||
                (p.cells < p.cellsWanted && !p.canRearm))
            )
              void healVmProtection();
          })
          .catch(() => setRemoteInfo(undefined));
      } else {
        setRemoteInfo(undefined);
      }
    };
    syncRemoteInfo();
    // While connected, look again every few minutes: a cell can be lost later.
    const protectionTimer = setInterval(() => {
      if (isRemoteConnected()) syncRemoteInfo();
    }, 5 * 60_000);
    const offConn = onConnectionChange(() => {
      loaded.current = undefined;
      setSelected("");
      setTask(undefined);
      setEntries([]);
      setArtifacts([]);
      setWebAuthRequired(needsWebToken());
      syncRemoteInfo();
      if (!needsWebToken()) void run(refresh);
    });
    const offEvents = onAppEvent((event) => {
      if (event.type === "colab") setColabState(event.state);
      if (event.type === "refresh") void run(refresh);
      // A new plan opens in the side panel of the task on screen.
      if (event.type === "plan" && event.taskId === selectedRef.current) {
        setTab("Plano");
        setPanel(true);
      }
      if (
        event.type === "browser" &&
        event.state.humanPrompt &&
        event.state.humanPrompt.taskId === selectedRef.current
      ) {
        setTab("Navegador");
        setPanel(true);
      }
      if (event.type === "open-task") {
        setSelected(event.taskId);
        setView("workspace");
      }
      if (event.type === "open-markdown") {
        void run(() => openMarkdown(event.path));
      }
      if (event.type === "open-image") {
        void run(() => openImageModal(event.path));
      }
      if (event.type === "image-progress") {
        imageProgressByTask.current.set(event.taskId, event.message);
        if (event.taskId === selectedRef.current)
          setImageProgress(event.message);
      }
    });
    void api<ColabState>("colab.state")
      .then((st) => {
        setColabState(st);
        if (st.cliInstalled) {
          return api<ColabState>("colab.refresh").then(setColabState);
        }
      })
      .catch(() => {});
    const cuPoll = setInterval(() => {
      void api<ColabState>("colab.state")
        .then((st) => {
          if (st.cliInstalled && st.authenticated) {
            return api<ColabState>("colab.refresh").then(setColabState);
          }
        })
        .catch(() => {});
    }, 120_000);
    return () => {
      clearInterval(cuPoll);
      clearInterval(protectionTimer);
      offConn();
      offEvents();
    };
  }, []);
  useEffect(() => {
    loaded.current = undefined;
    setTask(undefined);
    setEntries([]);
    setArtifacts([]);
    // The message being written in this conversation, if any.
    const saved = getDraft(selected);
    setDraft(
      handoffDraft.current?.id === selected
        ? handoffDraft.current.text
        : (saved?.text ?? ""),
    );
    handoffDraft.current = undefined;
    setAttachments(saved?.attachments ?? []);
    setImageProgress(imageProgressByTask.current.get(selected) || "");
    setSelectedArtifact(undefined);
    setOpenedImage(undefined);
    setOpenedFile(undefined);
    setPop(null);
    localStorage.setItem("codebit.task", selected);
    void run(refresh);
  }, [selected]);
  useEffect(() => {
    if (remoteActive) {
      setRemoteReachable(true);
      return;
    }
    const check = () => {
      const cfg = getRemoteConfig();
      if (!cfg.url || !cfg.token) {
        setRemoteReachable(false);
        return;
      }
      void probeRemoteHealth(cfg.url, 2200).then(setRemoteReachable);
    };
    check();
    const timer = setInterval(check, 25_000);
    return () => clearInterval(timer);
  }, [remoteActive, cloudModal]);

  async function quickSwitchCloud(toCloud: boolean) {
    if (cloudBusy) return;
    if (!toCloud) {
      if (!remoteActive || !hasDesktopShell()) return;
      disconnectRemote();
      return;
    }
    if (remoteActive) return;
    const cfg = getRemoteConfig();
    const hasSaved = !!cfg.url && !!cfg.token;
    // A VM running on the Colab account, whoever started it.
    const liveVm = hasDesktopShell() && (colabState?.sessions.length ?? 0) > 0;
    if (!hasSaved && !liveVm) {
      setCloudModal(true);
      return;
    }
    setCloudBusy(true);
    try {
      if (hasSaved) {
        try {
          const info = await testRemoteConnection(cfg.url, cfg.token);
          connectRemote(cfg.url, cfg.token, cfg.label || info.hostname);
          return;
        } catch {
          setRemoteReachable(false);
          if (!liveVm) {
            setError(
              tr(
                "VM {label} não respondeu. Ligue a VM no Colab ou clique na engrenagem para ajustar o endereço.",
                { label: cfg.label || "Nuvem" },
              ),
            );
            return;
          }
        }
      }
      // The saved address is missing or stale: read the address and token
      // straight from the VM that is on, without restarting anything on it.
      const res = await api<ColabBootResult>("colab.attachVm", {});
      connectRemote(res.url, res.token, `Colab ${res.gpu.split(" ")[0]}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCloudBusy(false);
    }
  }

  async function quickStopRemoteVm() {
    if (cloudBusy || !remoteActive) return;
    if (
      !window.confirm(
        tr(
          "Deseja salvar o backup no Google Drive e desligar a VM Colab agora? Isso encerra o consumo de Compute Units.",
        ),
      )
    )
      return;
    setCloudBusy(true);
    try {
      // The VM backs itself up and then releases itself; the Colab API is
      // only the fallback, so it never cuts that backup short.
      await api("server.stopRemote");
      if (hasDesktopShell()) disconnectRemote();
      if (colabState?.authenticated) {
        await api<ColabState>("colab.stopVm", {
          sessionName: "codebit",
          selfStopping: true,
        })
          .then(setColabState)
          .catch(() => {});
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCloudBusy(false);
    }
  }

  // Each view loads its own data when it opens.
  useEffect(() => {
    void run(refresh);
  }, [view]);
  // The interface follows the language saved in the settings.
  const language = snapshot && (snapshot.settings.language ?? defaultLanguage);
  useEffect(() => {
    if (language) setLanguage(language);
  }, [language]);
  // Conversations with an unsent message, marked in the sidebar.
  const [withDraft, setWithDraft] = useState(draftIds);
  useEffect(() => {
    if (!selected) return;
    saveDraft(selected, editorDraft.current.current.text, attachments);
    const has = draftIds().has(selected);
    setWithDraft((current) => {
      if (current.has(selected) === has) return current;
      const next = new Set(current);
      if (has) next.add(selected);
      else next.delete(selected);
      return next;
    });
  }, [draft, attachments]);
  useEffect(() => {
    if (
      snapshot &&
      pruneDrafts(
        new Set([...snapshot.tasks.map((t) => t.id), "board", "quick-chat"]),
      )
    )
      setWithDraft(draftIds());
  }, [snapshot?.tasks.length]);
  const openTask = useStable((id: string) => {
    setSelected(id);
    setView("workspace");
    setMobileNavOpen(false);
  });
  // Close mobile sidebar drawer when changing view or opening any dialog.
  useEffect(() => {
    setMobileNavOpen(false);
    setMobileActionsOpen(false);
  }, [view, modal, deleting, removing, promptForm, mediaPickerOpen, chatOpen]);
  useEffect(() => {
    setMobileActionsOpen(false);
  }, [task?.id]);
  useEffect(() => {
    if (!mobileActionsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!mobileActionsRef.current?.contains(e.target as Node))
        setMobileActionsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileActionsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [mobileActionsOpen]);
  function startRename(t: Task) {
    setRenameId(t.id);
    setTitle(t.title);
    setModal("rename");
  }
  function startDelete(t: Task) {
    setRemoveFolder(false);
    setDeleting(t);
  }
  async function deleteTask(t: Task) {
    await api("task.delete", { id: t.id, folder: removeFolder });
    setDeleting(undefined);
    if (selectedRef.current === t.id) setSelected("");
  }
  async function removeProject(p: Project) {
    await api("project.delete", { id: p.id, worktrees: removeWorktrees });
    setRemoving(undefined);
    if (task?.projectId === p.id) setSelected("");
  }
  const projectAction = useStable((p: Project, action?: string) => {
    if (action === "new") newTask(p.id);
    if (action === "folder")
      void run(() => api("project.folder", { id: p.id }));
    if (action === "delete") {
      setRemoveWorktrees(false);
      setRemoving(p);
    }
  });
  // Sidebar actions, from the row buttons or the right-click menu.
  const taskAction = useStable((t: Task, action?: string) => {
    if (action === "open") openTask(t.id);
    if (action === "rename") startRename(t);
    if (action === "archive")
      void run(() =>
        api("task.update", { id: t.id, patch: { archived: !t.archived } }),
      );
    if (action === "delete") startDelete(t);
  });
  // A search shows every match, even in collapsed sections.
  const isOpen = (key: string) => !!search || !collapsed.includes(key);
  function toggleSection(key: string) {
    const next = collapsed.includes(key)
      ? collapsed.filter((k) => k !== key)
      : [...collapsed, key];
    setCollapsed(next);
    localStorage.setItem("codebit.collapsed", JSON.stringify(next));
  }
  // Popovers close on a click outside them or with Escape.
  useEffect(() => {
    if (!pop) return;
    const click = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".chip-wrap")) setPop(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPop(null);
    };
    document.addEventListener("mousedown", click);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", click);
      document.removeEventListener("keydown", key);
    };
  }, [pop]);
  // Ctrl+K searches, Ctrl+N starts a task, Ctrl+. stops the open one.
  const shortcut = useStable((e: KeyboardEvent) => {
    if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key === "k") {
      e.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    } else if (key === "n") {
      e.preventDefault();
      newTask();
    } else if (key === "j") {
      e.preventDefault();
      toggleChat();
    } else if (key === "." && task && (active || task.background)) {
      e.preventDefault();
      void run(() => api("task.interrupt", { id: task.id }));
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  // Saved prompts borrow the open task's agent and model, never its chat.
  function runPrompt(prompt: SavedPrompt) {
    void run(async () => {
      const started = await api<QuickRun>("quick.start", {
        promptId: prompt.id,
        taskId: task?.id,
      });
      setQuickSelected(started.id);
      setChatOpen(false);
      setQuickOpen(true);
    });
  }
  const closeQuick = useStable(() => setQuickOpen(false));
  const keptQuick = useStable((id: string) => {
    setQuickOpen(false);
    openTask(id);
  });
  // Both panels take the same place.
  const toggleChat = useStable(() => {
    setQuickOpen(false);
    setChatOpen((open) => !open);
  });
  const closeChat = useStable(() => setChatOpen(false));
  const keptChat = useStable((id: string) => {
    setChatOpen(false);
    openTask(id);
  });
  // Opening a task, or returning to the chat, starts at the latest message.
  const opened = useRef("");
  useLayoutEffect(() => {
    const key = `${view}:${task?.id ?? ""}`;
    if (key !== opened.current) {
      opened.current = key;
      stickBottom.current = true;
    }
    if (stickBottom.current) scrollToEnd();
  }, [entries, view, task?.id]);
  useEffect(() => {
    setImageModels([]);
    if (!task?.images.provider) return;
    let current = true;
    setImageModelsLoad((s) => ({ ...s, loading: true, error: undefined }));
    void api<ImageModel[]>("images.models", {
      provider: task.images.provider,
    })
      .then((models) => {
        if (!current) return;
        setImageModels(models);
        setImageModelsLoad((s) => ({ ...s, loading: false }));
      })
      .catch((e) => {
        if (!current) return;
        setImageModelsLoad((s) => ({
          ...s,
          loading: false,
          error: (e as Error).message,
        }));
      });
    // A late answer for a provider no longer selected is dropped.
    return () => {
      current = false;
    };
  }, [
    task?.images.provider,
    snapshot?.agents.find((a) => a.id === "codex")?.selected?.path,
    snapshot?.settings.hasOpenAIKey,
    snapshot?.secrets.some((s) => s.name === "GEMINI_API_KEY"),
    snapshot?.secrets.some((s) => s.name === "VENICE_API_KEY"),
    snapshot?.settings.comfyUrl,
    JSON.stringify(snapshot?.settings.workflows),
    imageModelsLoad.retry,
  ]);
  const retryImageModels = () =>
    setImageModelsLoad((s) => ({ ...s, retry: s.retry + 1 }));
  const project = snapshot?.projects.find((p) => p.id === task?.projectId);
  // Conversations without a project run in a Codebit folder and need no trust.
  const trusted = !task?.projectId || !!project?.trusted;
  const active = task && ["running", "waiting", "queued"].includes(task.status);
  // A session kept open for background work keeps its settings.
  const locked = !!active || !!task?.background;
  // The chat's own sub-agents, or the default from the settings.
  const selectedInfo = snapshot?.agents.find((a) => a.id === task?.agent);
  const selectedModel = task ? selectedTaskModel(task, selectedInfo?.models) : undefined;
  const efforts = selectedModel?.efforts || [];
  // What the composer chips show.
  // The chips stay short; their titles and popovers carry the rest.
  const agentSummary = task
    ? [
        agentNames[task.agent],
        selectedModel?.name ?? friendlyModelName(task.model),
        task.effort ? effortName(task.effort) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const imageModelName = task
    ? imageModels.find(
        (m) =>
          m.id === task.images.model &&
          (m.workflow || "sdxl-text") === task.images.workflow,
      )?.name || task.images.model
    : "";
  const imageSummary = task
    ? imageModelName ||
      `${imageProviderNames[task.images.provider]} · ${tr("sem modelo")}`
    : "";
  // An approval or question still waiting, pointed to above the composer.
  const pendingRequest = entries.findLast(
    (e) => e.kind === "request" && !e.resolved,
  );
  // Claude keeps a conversation's context cached for about an hour. After
  // that the next message rereads all of it at full price, which is what
  // costs most in very long conversations.
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((m) => m + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const staleContext = useMemo(() => {
    const used = task?.context?.used ?? 0;
    const last = Date.parse(entries.at(-1)?.createdAt ?? "");
    return task?.agent === "claude" &&
      ["idle", "interrupted", "failed"].includes(task.status) &&
      used >= 200_000 &&
      Date.now() - last > 3_600_000
      ? used
      : 0;
  }, [task, entries, minute]);
  // "Ocultar contexto" keeps the conversation and drops tool runs and
  // approvals already answered; "Ocultar pensamentos" drops the thoughts.
  const visibleEntries = useMemo(
    () =>
      entries.filter(
        (e) =>
          !(
            hideContext &&
            (e.kind === "activity" || (e.kind === "request" && e.resolved))
          ) && !(hideThoughts && e.kind === "thought"),
      ),
    [entries, hideContext, hideThoughts],
  );
  // Typing "/" at the start of the message lists the agent's skills and commands.
  const slash = /^\/(\S*)$/.exec(draft)?.[1];
  const paletteOpen = !!task && slash !== undefined && !paletteClosed;
  const commandKey = task ? `${task.id}:${task.agent}` : "";
  const matches = (commandKey === commands.key ? commands.list || [] : [])
    .filter((c) => c.name.toLowerCase().includes((slash || "").toLowerCase()))
    .sort(
      (a, b) =>
        +!a.name.toLowerCase().startsWith(slash?.toLowerCase() || "") -
        +!b.name.toLowerCase().startsWith(slash?.toLowerCase() || ""),
    )
    .slice(0, 50);
  useEffect(() => {
    if (!paletteOpen || commands.key === commandKey) return;
    setCommands({ key: commandKey });
    void loadCommands(false);
  }, [paletteOpen, commandKey]);
  useEffect(() => {
    setPaletteIndex(0);
    if (slash === undefined) setPaletteClosed(false);
  }, [slash]);
  async function loadCommands(refresh: boolean) {
    if (!task) return;
    const key = commandKey;
    try {
      const list = await api<AgentCommand[]>("task.commands", {
        id: task.id,
        refresh,
      });
      setCommands({ key, list });
    } catch (e) {
      setCommands({ key, list: [], error: (e as Error).message });
    }
  }
  // Codex invokes skills with $name; Claude, Devin and Antigravity run /name.
  function chooseCommand(c: AgentCommand) {
    setDraft(`${task && codexCli(task.agent) ? "$" : "/"}${c.name} `);
  }
  async function addProject() {
    if (isRemoteConnected()) {
      setRemoteFolderModal(true);
      return;
    }
    const p = await api<Project | null>("project.add");
    if (p) {
      await refresh();
      setProjectId(p.id);
      setTitle("");
      setModal("new");
    }
  }
  async function addRemoteProject(path: string) {
    setRemoteFolderModal(false);
    const p = await api<Project | null>("project.add", { path });
    if (p) {
      await refresh();
      setProjectId(p.id);
      setTitle("");
      setModal("new");
    }
  }
  // A project created by name: the server owns the folder. A failure stays in
  // the modal, which shows it next to the name.
  async function createRemoteProject(name: string) {
    const p = await api<Project>("project.create", { name });
    setRemoteFolderModal(false);
    await refresh();
    setProjectId(p.id);
    setTitle("");
    setModal("new");
  }
  // An empty project id creates a conversation without a project.
  function newTask(p = project?.id ?? snapshot?.projects[0]?.id ?? "") {
    if (modal === "handoff") closeModal();
    setMobileNavOpen(false);
    setProjectId(p);
    setTitle("");
    setWorktree(false);
    setModal("new");
  }
  async function pasteImages(files: File[]) {
    if (!task) return;
    const types: Record<string, string> = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "image/gif": "gif",
    };
    const saved: string[] = [];
    for (const file of files) {
      if (!types[file.type])
        throw new Error(tr("Cole imagens PNG, JPEG, WebP ou GIF."));
      saved.push(
        await api<string>("attachments.paste", {
          id: task.id,
          name: `imagem-colada.${types[file.type]}`,
          data: await readBase64(file),
        }),
      );
    }
    setAttachments((current) => [...current, ...saved].slice(0, 10));
  }
  // Stable identities let the memoized chat rows and panel skip re-renders.
  const patch = useStable(async (value: Partial<Task>) => {
    if (task) await api("task.update", { id: task.id, patch: value });
  });
  const onImageLoad = useStable(() => {
    if (stickBottom.current) scrollToEnd();
  });
  const showPlan = useStable(() => {
    setTab("Plano");
    setPanel(true);
  });
  // The plan approval still waiting, if any, for the buttons in the panel.
  const planRequest = entries.findLast(
    (e) => e.kind === "request" && e.request?.plan && !e.resolved,
  )?.id;
  const openImageModal = useStable(async (path: string, base?: PathBase) => {
    setImageLoading(true);
    try {
      const doc = await api<ImageDocument>("image.read", {
        ...(base ?? {}),
        path,
      });
      setImageDoc(doc);
    } finally {
      setImageLoading(false);
    }
  });
  const refreshImage = useStable(async () => {
    if (!imageDoc) return;
    const doc = await api<ImageDocument>("image.read", {
      path: imageDoc.path,
    });
    setImageDoc(doc);
  });
  const openImage = useStable((path: string) => {
    void run(() => openImageModal(path, task ? { id: task.id } : undefined));
  });
  const openMediaModal = useStable(async (path: string, base?: PathBase) => {
    setMediaLoading(true);
    try {
      const doc = await api<MediaDocument>("media.read", {
        ...(base ?? {}),
        path,
      });
      setMediaDoc((prev) => {
        if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
        return doc;
      });
      setMediaPickerOpen(false);
    } finally {
      setMediaLoading(false);
    }
  });
  const openLocalMediaFile = useStable((file: File) => {
    const localPath = !isRemoteConnected()
      ? window.codebit?.filePath?.(file)
      : "";
    if (localPath) {
      void run(() => openMediaModal(localPath));
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    const ext = file.name.includes(".")
      ? "." + file.name.split(".").pop()!.toLowerCase()
      : "";
    setMediaDoc((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return {
        path: file.name,
        name: file.name,
        ext,
        kind: isModel3DPath(file.name) ? "model3d" : "video",
        size: file.size,
        mtimeMs: file.lastModified || Date.now(),
        siblings: [file.name],
        index: 0,
        objectUrl,
      };
    });
    setMediaPickerOpen(false);
  });
  const refreshMedia = useStable(async () => {
    if (!mediaDoc || mediaDoc.objectUrl) return;
    const doc = await api<MediaDocument>("media.read", {
      path: mediaDoc.path,
    });
    setMediaDoc(doc);
  });
  const closeMediaModal = useStable(() => {
    setMediaDoc((prev) => {
      if (prev?.objectUrl) URL.revokeObjectURL(prev.objectUrl);
      return undefined;
    });
    setMediaLoading(false);
    setMediaPickerOpen(false);
  });
  const openMarkdown = useStable(async (path: string, base?: PathBase) => {
    setMarkdownLoading(true);
    try {
      const doc = await api<MarkdownDocument>("markdown.read", {
        ...(base ?? {}),
        path,
      });
      setMarkdownStack((stack) => {
        const current = stack.at(-1);
        if (current && current.path === doc.path)
          return [...stack.slice(0, -1), doc];
        return [...stack, doc];
      });
    } finally {
      setMarkdownLoading(false);
    }
  });
  const refreshMarkdown = useStable(async () => {
    const current = markdownStack.at(-1);
    if (!current) return;
    const doc = await api<MarkdownDocument>("markdown.read", {
      path: current.path,
    });
    setMarkdownStack((stack) =>
      stack.length ? [...stack.slice(0, -1), doc] : [doc],
    );
  });
  // A file of the task folder shown in the side panel's file viewer.
  // Used once, and only in the task it was asked for.
  const [openedFile, setOpenedFile] = useState<{
    taskId: string;
    path: string;
    at: number;
  }>();
  const fileShown = useStable(() => setOpenedFile(undefined));
  // A path mentioned in chat, quick panels or inside a Markdown document:
  // Markdown files open directly in Codebit's reader, images in the side panel,
  // text/code of the task folder in the file viewer, the rest with their app.
  const openPathWithBase = useStable(async (path: string, base: PathBase) => {
    const found = await api<ResolvedPath>("file.resolve", {
      ...base,
      path,
    });
    if (found.kind === "file" && isMarkdownPath(found.path))
      return openMarkdown(found.path, base);
    if (found.kind === "file" && isImagePath(found.path))
      return openImageModal(found.path, base);
    if (found.kind === "file" && isMediaPath(found.path))
      return openMediaModal(found.path, base);
    if (
      found.kind === "file" &&
      found.relative &&
      isTextPath(found.path) &&
      task &&
      "id" in base &&
      base.id === task.id
    ) {
      setOpenedFile({ taskId: task.id, path: found.relative, at: Date.now() });
      setTab("Arquivos");
      setPanel(true);
      return;
    }
    await api("file.open", { ...base, path: found.path });
  });
  const openPath = useStable(async (path: string) => {
    if (!task) return;
    await openPathWithBase(path, { id: task.id });
  });
  const onImage = useStable((action: "open" | "edit", artifactId: string) => {
    setOpenedImage(undefined);
    if (action === "open") setSelectedArtifact(artifactId);
    else
      void run(async () => {
        await selectInputImage(artifactId);
        setDraft(tr("Edite esta imagem: "));
      });
    setTab("Imagens");
    setPanel(true);
  });
  async function selectInputImage(id?: string) {
    if (!task) return;
    await patch({
      images: {
        ...task.images,
        inputImage: id,
        workflow: task.images.workflow.startsWith("sdxl-")
          ? id
            ? "sdxl-edit"
            : "sdxl-text"
          : task.images.workflow,
      },
    });
    if (id) {
      setTab("Imagens");
      setPanel(true);
    }
  }
  async function submit() {
    if (!task || submitting) return;
    setSubmitting(true);
    try {
      // While the agent works, messages wait in the task queue.
      await api(active ? "task.enqueue" : "task.send", {
        id: task.id,
        text: editorDraft.current.current.text,
        attachments,
      });
      setDraft("");
      setAttachments([]);
      stickBottom.current = true;
    } finally {
      setSubmitting(false);
    }
  }
  async function generateImage() {
    if (!task || !editorDraft.current.current.text.trim()) return;
    setTab("Imagens");
    setPanel(true);
    const prompt = editorDraft.current.current.text;
    setDraft("");
    try {
      const result = await api<Artifact>("images.generate", {
        id: task.id,
        prompt,
      });
      setSelectedArtifact(result.id);
    } catch (e) {
      setDraft(prompt);
      throw e;
    }
  }
  async function saveModal() {
    if (modal === "new") {
      const t = await api<Task>("task.create", {
        projectId,
        title:
          title.trim() || (projectId ? tr("Nova tarefa") : tr("Nova conversa")),
        agent: newAgent,
        worktree: !!projectId && worktree,
      });
      setSelected(t.id);
      setView("workspace");
    }
    if (modal === "rename" && renameId)
      await api("task.update", {
        id: renameId,
        patch: { title: title.trim() },
      });
    if (modal === "model") await patch({ model: title.trim() });
    if (modal === "handoff") {
      if (!handoffSource || handoffLoading || !summary.trim()) return;
      const result = await api<{ task: Task; draft: string }>("task.handoff", {
        id: handoffSource.id,
        agent: newAgent,
        summary,
      });
      handoffDraft.current = { id: result.task.id, text: result.draft };
      setSelected(result.task.id);
    }
    setModal(null);
    await refresh();
  }
  if (webAuthRequired) {
    return (
      <div className="mobile-login-gate">
        <div className="mobile-login-card">
          <div className="mobile-login-brand">
            <CodebitMark size={30} />
            <h1>Codebit</h1>
          </div>
          <p>
            {tr(
              "Informe o token de acesso do servidor Codebit (ou escaneie o QR Code na aba Nuvem & VM do PC).",
            )}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!webAuthToken.trim() || webAuthBusy) return;
              setWebAuthBusy(true);
              setWebAuthError("");
              void testRemoteConnection(
                window.location.origin,
                webAuthToken.trim(),
              )
                .then(() => {
                  saveWebToken(webAuthToken.trim());
                  setWebAuthRequired(false);
                  setWebAuthToken("");
                })
                .catch((err: Error) => setWebAuthError(err.message))
                .finally(() => setWebAuthBusy(false));
            }}
          >
            <input
              type="password"
              autoFocus
              value={webAuthToken}
              onChange={(e) => setWebAuthToken(e.target.value)}
              placeholder={tr("Token de acesso (Bearer)")}
            />
            {webAuthError && (
              <div className="cloud-feedback error">{webAuthError}</div>
            )}
            <button
              type="submit"
              className="primary"
              disabled={webAuthBusy || !webAuthToken.trim()}
            >
              {webAuthBusy ? (
                <LoaderCircle size={15} className="spin" />
              ) : (
                <Cloud size={15} />
              )}
              {tr("Conectar")}
            </button>
          </form>
        </div>
      </div>
    );
  }
  return (
    <div
      className="app-shell"
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes("Files") &&
          !e.dataTransfer.types.includes(taskMime)
        )
          e.preventDefault();
      }}
      onDrop={(e) => {
        if (
          !e.dataTransfer.files?.length ||
          e.dataTransfer.types.includes(taskMime)
        )
          return;
        const files = [...e.dataTransfer.files];
        const mdFile = files.find((f) => isMarkdownPath(f.name));
        if (mdFile) {
          e.preventDefault();
          const filePath = window.codebit?.filePath?.(mdFile);
          if (filePath) void run(() => openMarkdown(filePath));
          return;
        }
        const imgFile = files.find((f) => isImagePath(f.name));
        if (imgFile) {
          e.preventDefault();
          const filePath = window.codebit?.filePath?.(imgFile);
          if (filePath) void run(() => openImageModal(filePath));
          return;
        }
        const mediaFile = files.find((f) => isMediaPath(f.name));
        if (mediaFile) {
          e.preventDefault();
          openLocalMediaFile(mediaFile);
        }
      }}
    >
      {mobileNavOpen && (
        <div
          className="mobile-sidebar-backdrop"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <aside className={`sidebar ${mobileNavOpen ? "mobile-open" : ""}`}>
        <div className="brand">
          <CodebitMark size={24} />
          <span>Codebit</span>
          <button
            type="button"
            className="icon mobile-drawer-close"
            aria-label={tr("Fechar menu")}
            onClick={() => setMobileNavOpen(false)}
          >
            <X size={18} />
          </button>
        </div>
        <button
          className="primary new-task"
          title={tr("Nova tarefa (Ctrl+N)")}
          onClick={() => newTask()}
        >
          <Plus size={17} />
          {tr("Nova tarefa")}
        </button>
        <label className="search">
          <Search size={15} />
          <input
            ref={searchInput}
            aria-label={tr("Buscar tarefas")}
            placeholder={tr("Buscar")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                e.currentTarget.blur();
              }
            }}
          />
          <kbd>Ctrl K</kbd>
        </label>
        {(() => {
          const toolsOpen = !collapsed.includes("tools");
          const activeToolLabel =
            view === "board"
              ? tr("Multitarefa")
              : view === "gaming"
                ? "Gaming Bench"
                : view === "skill-tester"
                  ? "Skill Tester"
                  : view === "studio"
                    ? tr("Estúdio de Vídeo")
                    : view === "cloud"
                      ? tr("Nuvem & VM")
                      : view === "browser"
                        ? tr("Navegador")
                        : mediaDoc || mediaPickerOpen
                          ? tr("Vídeo & 3D")
                          : chatOpen
                            ? tr("Chat rápido")
                            : "";
          return (
            <div className="sidebar-tools">
              <SectionLabel
                label={tr("FERRAMENTAS")}
                open={toolsOpen}
                onToggle={() => toggleSection("tools")}
              >
                {!toolsOpen && activeToolLabel && (
                  <span className="sidebar-tools-active truncate">
                    {activeToolLabel}
                  </span>
                )}
              </SectionLabel>
              {toolsOpen && (
                <div className="sidebar-tools-list">
                  <button
                    className={`board-link ${view === "board" ? "active-link" : ""}`}
                    onClick={() => setView("board")}
                  >
                    <LayoutGrid size={15} />
                    <span className="truncate">{tr("Multitarefa")}</span>
                    {(() => {
                      const running = snapshot?.tasks.filter(
                        (t) =>
                          t.boardAt &&
                          ["running", "waiting", "queued"].includes(t.status),
                      ).length;
                      return running ? (
                        <span className="badge success">{running}</span>
                      ) : null;
                    })()}
                  </button>
                  <button
                    className={`board-link ${view === "studio" ? "active-link" : ""}`}
                    onClick={() => setView("studio")}
                  >
                    <Clapperboard size={15} />
                    <span className="truncate">{tr("Estúdio de Vídeo")}</span>
                  </button>
                  <button
                    className={`board-link ${view === "cloud" ? "active-link" : ""}`}
                    onClick={() => setView("cloud")}
                  >
                    <Cloud size={15} />
                    <span className="truncate">{tr("Nuvem & VM")}</span>
                    {colabState?.booting ? (
                      <LoaderCircle size={12} className="spin" />
                    ) : colabState?.usage ? (
                      <span className="badge">
                        {colabState.usage.currentBalance.toFixed(1)} CU
                      </span>
                    ) : null}
                  </button>
                  <button
                    className={`board-link ${chatOpen ? "active-link" : ""}`}
                    title={tr(
                      "Perguntas e execuções rápidas, sem histórico (Ctrl+J)",
                    )}
                    onClick={toggleChat}
                  >
                    <Zap size={15} />
                    <span className="truncate">{tr("Chat rápido")}</span>
                    {quickChat && (
                      <span
                        className={`status-dot ${quickChat === "waiting" ? "amber" : ""}`}
                        title={
                          quickChat === "waiting"
                            ? tr("Aguardando você")
                            : tr("Respondendo")
                        }
                      />
                    )}
                    <kbd>Ctrl J</kbd>
                  </button>
                  {(() => {
                    const secondaryActive =
                      view === "browser" ||
                      view === "gaming" ||
                      view === "skill-tester" ||
                      !!mediaDoc ||
                      mediaPickerOpen;
                    const expandedMore = moreToolsOpen || secondaryActive;
                    return (
                      <>
                        <button
                          type="button"
                          className="board-link board-link-more"
                          aria-expanded={expandedMore}
                          onClick={() => setMoreToolsOpen((v) => !v)}
                        >
                          {expandedMore ? (
                            <ChevronDown size={13} />
                          ) : (
                            <ChevronRight size={13} />
                          )}
                          <span className="truncate">
                            {expandedMore
                              ? tr("Menos ferramentas")
                              : tr("Mais ferramentas")}
                          </span>
                        </button>
                        {expandedMore && (
                          <>
                            <button
                              className={`board-link ${view === "browser" ? "active-link" : ""}`}
                              onClick={() => setView("browser")}
                            >
                              <Globe size={15} />
                              <span className="truncate">{tr("Navegador")}</span>
                            </button>
                            <button
                              className={`board-link ${view === "gaming" ? "active-link" : ""}`}
                              onClick={() => setView("gaming")}
                            >
                              <Gamepad2 size={15} />
                              <span className="truncate">Gaming Bench</span>
                            </button>
                            <button
                              className={`board-link ${view === "skill-tester" ? "active-link" : ""}`}
                              onClick={() => setView("skill-tester")}
                            >
                              <FlaskConical size={15} />
                              <span className="truncate">Skill Tester</span>
                              {(() => {
                                const pending = (
                                  snapshot?.skillTests ?? []
                                ).filter((t) => t.outcome === "pending").length;
                                return pending ? (
                                  <span className="badge">{pending}</span>
                                ) : null;
                              })()}
                            </button>
                            <button
                              className={`board-link ${mediaDoc || mediaPickerOpen ? "active-link" : ""}`}
                              title={tr("Carregador de Vídeo e 3D")}
                              onClick={() => setMediaPickerOpen(true)}
                            >
                              <Box size={15} />
                              <span className="truncate">{tr("Vídeo & 3D")}</span>
                            </button>
                          </>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          );
        })()}
        <nav className="project-list">
          {showArchived && (
            <div className="archived-note" role="status">
              <Archive size={13} />
              {tr("Tarefas arquivadas")}
              <button
                className="text-button"
                onClick={() => setShowArchived(false)}
              >
                {tr("Voltar às ativas")}
              </button>
            </div>
          )}
          <PromptList
            prompts={snapshot?.prompts ?? []}
            projectId={task?.projectId ?? ""}
            open={isOpen("prompts")}
            onToggle={() => toggleSection("prompts")}
            onRun={runPrompt}
            onEdit={setPromptForm}
            onNew={() => setPromptForm("new")}
          />
          <SectionLabel
            label={tr("CONVERSAS")}
            open={isOpen("conversas")}
            onToggle={() => toggleSection("conversas")}
          >
            <button
              className="icon"
              title={tr("Nova conversa sem projeto")}
              aria-label={tr("Nova conversa sem projeto")}
              onClick={() => newTask("")}
            >
              <Plus size={15} />
            </button>
          </SectionLabel>
          {isOpen("conversas") && (
            <div className="project conversations">
              <TaskTree
                tasks={(snapshot?.tasks ?? []).filter(
                  (t) =>
                    !t.projectId &&
                    !t.gamingBenchBatch &&
                    !t.skillTestId &&
                    !t.title.startsWith("Gaming Bench ·") &&
                    t.archived === showArchived,
                )}
                search={search}
                selectedId={view === "workspace" ? selected : ""}
                withDraft={withDraft}
                isOpen={isOpen}
                toggleSection={toggleSection}
                onSelect={openTask}
                onAction={taskAction}
              />
            </div>
          )}
          <SectionLabel
            label={tr("PROJETOS")}
            open={isOpen("projetos")}
            onToggle={() => toggleSection("projetos")}
          >
            <button
              className="icon"
              title={tr("Adicionar projeto")}
              aria-label={tr("Adicionar projeto")}
              onClick={() => void run(addProject)}
            >
              <Plus size={15} />
            </button>
          </SectionLabel>
          {isOpen("projetos") && !snapshot?.projects.length && (
            <p className="sidebar-hint">
              {tr("Abra uma pasta para começar seu primeiro projeto.")}
            </p>
          )}
          {isOpen("projetos") && snapshot?.projects.filter((p) => !p.hidden).map((p) => (
            <div className="project" key={p.id}>
              <div
                className="project-title"
                onContextMenu={(e) => {
                  e.preventDefault();
                  void api<string | undefined>("project.menu", {
                    id: p.id,
                  }).then((action) => projectAction(p, action));
                }}
              >
                <button
                  className="project-toggle"
                  aria-expanded={isOpen(`project:${p.id}`)}
                  title={
                    isOpen(`project:${p.id}`) ? tr("Recolher") : tr("Expandir")
                  }
                  onClick={() => toggleSection(`project:${p.id}`)}
                >
                  {isOpen(`project:${p.id}`) ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                  <Folder size={16} />
                  <span>{p.name}</span>
                </button>
                <button
                  className="icon on-hover"
                  title={tr("Nova tarefa neste projeto")}
                  onClick={() => newTask(p.id)}
                >
                  <Plus size={14} />
                </button>
                <button
                  className="icon on-hover danger-icon"
                  title={tr("Remover o projeto do Codebit")}
                  aria-label={tr("Remover o projeto {name}", { name: p.name })}
                  onClick={() => projectAction(p, "delete")}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              {isOpen(`project:${p.id}`) && (
                <TaskTree
                  tasks={snapshot.tasks.filter(
                    (t) =>
                      t.projectId === p.id &&
                      !t.gamingBenchBatch &&
                      !t.skillTestId &&
                      !t.title.startsWith("Gaming Bench ·") &&
                      t.archived === showArchived,
                  )}
                  search={search}
                  selectedId={view === "workspace" ? selected : ""}
                  withDraft={withDraft}
                  isOpen={isOpen}
                  toggleSection={toggleSection}
                  onSelect={openTask}
                  onAction={taskAction}
                />
              )}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          {snapshot?.source &&
            (snapshot.source.building ||
              snapshot.source.error ||
              snapshot.source.interface ||
              snapshot.source.core) && (
              <div
                className={`update-pill ${snapshot.source.core || snapshot.source.interface || snapshot.source.building ? "" : "error"}`}
                role="status"
              >
                {snapshot.source.core ? (
                  snapshot.source.waiting ? (
                    <>
                      <LoaderCircle size={13} className="spin" />
                      <span>{tr("Reinicia quando as tarefas terminarem")}</span>
                      <button
                        className="text-button"
                        onClick={() => void run(() => api("source.cancel"))}
                      >
                        {tr("Cancelar")}
                      </button>
                    </>
                  ) : (
                    <button
                      title={tr(
                        "Fecha e reabre o Codebit com o código novo, esperando as tarefas terminarem. As conversas continuam na mesma sessão dos agentes.",
                      )}
                      onClick={() => void run(() => api("source.restart"))}
                    >
                      <RefreshCw size={14} />
                      {tr("App atualizado · Reiniciar")}
                    </button>
                  )
                ) : snapshot.source.interface ? (
                  <button
                    title={tr(
                      "Recarrega a janela com a interface nova; os agentes continuam rodando.",
                    )}
                    onClick={() => void run(() => api("source.reload"))}
                  >
                    <RefreshCw size={14} />
                    {tr("Interface atualizada · Recarregar")}
                  </button>
                ) : snapshot.source.building ? (
                  <>
                    <LoaderCircle size={13} className="spin" />
                    <span>{tr("Preparando o código novo…")}</span>
                  </>
                ) : (
                  <span title={snapshot.source.error}>
                    {tr("Código com erro · a versão atual continua")}
                  </span>
                )}
              </div>
            )}
          {snapshot?.update?.available && (
            <div className="update-pill" role="status">
              {snapshot.update.status === "idle" ? (
                <button
                  title={tr(
                    "Espera as tarefas terminarem, abre a versão nova e fecha esta. As conversas continuam na mesma sessão dos agentes.",
                  )}
                  onClick={() => void run(() => api("update.apply"))}
                >
                  <Download size={14} />
                  {tr("v{version} disponível · Atualizar", {
                    version: snapshot.update.available.version,
                  })}
                </button>
              ) : (
                <>
                  <LoaderCircle size={13} className="spin" />
                  <span>
                    {snapshot.update.status === "waiting"
                      ? tr(
                          "Atualiza para v{version} quando as tarefas terminarem",
                          { version: snapshot.update.available.version },
                        )
                      : tr("Abrindo a v{version}…", {
                          version: snapshot.update.available.version,
                        })}
                  </span>
                  {snapshot.update.status === "waiting" && (
                    <button
                      className="text-button"
                      onClick={() => void run(() => api("update.cancel"))}
                    >
                      {tr("Cancelar")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="sidebar-footer">
            <div className="sidebar-footer-env">
              {hasDesktopShell() ? (
                (() => {
                  const cfg = getRemoteConfig();
                  const hasSavedRemote = !!(cfg.url && cfg.token);
                  const cloudLabel =
                    cfg.label || remoteInfo?.hostname || tr("Nuvem");
                  return (
                    <div
                      className="cloud-switch"
                      role="group"
                      aria-label={tr(
                        "Alternar entre Workspace local e VM na nuvem (Tailscale)",
                      )}
                    >
                      <button
                        type="button"
                        className={`cloud-switch-opt ${!remoteActive ? "active" : ""}`}
                        aria-pressed={!remoteActive}
                        disabled={cloudBusy}
                        title={tr("Workspace local")}
                        onClick={() => void quickSwitchCloud(false)}
                      >
                        <span
                          className={`status-dot ${!remoteActive ? "" : "muted-dot"}`}
                        />
                        <span>{tr("Local")}</span>
                      </button>
                      <button
                        type="button"
                        className={`cloud-switch-opt ${remoteActive ? "active is-remote" : ""}`}
                        aria-pressed={remoteActive}
                        disabled={cloudBusy}
                        title={
                          hasSavedRemote
                            ? remoteActive
                              ? tr("Nuvem · {label}", { label: cloudLabel })
                              : tr("Conectar direto a {label} em 1 clique", {
                                  label: cloudLabel,
                                })
                            : tr("Configurar VM na nuvem (Tailscale)")
                        }
                        onClick={() => void quickSwitchCloud(true)}
                      >
                        {cloudBusy ? (
                          <LoaderCircle size={11} className="spin" />
                        ) : (
                          <span
                            className={`status-dot ${
                              remoteActive
                                ? "pulse"
                                : remoteReachable
                                  ? "online"
                                  : "muted-dot"
                            }`}
                          />
                        )}
                        <span className="truncate">
                          {hasSavedRemote ? cloudLabel : tr("Nuvem")}
                        </span>
                      </button>
                    </div>
                  );
                })()
              ) : (
                <>
                  <span className="local-label">
                    <span
                      className={`status-dot ${remoteActive ? "pulse" : ""}`}
                    />
                    <span className="truncate">
                      {(() => {
                        if (!remoteActive) return tr("Workspace local");
                        const rawLabel = (
                          getRemoteConfig().label ||
                          remoteInfo?.hostname ||
                          ""
                        ).trim();
                        if (
                          !rawLabel ||
                          rawLabel.toLowerCase() === tr("Nuvem").toLowerCase()
                        ) {
                          return remoteInfo?.hostname
                            ? `${tr("Nuvem")} · ${remoteInfo.hostname}`
                            : tr("Nuvem");
                        }
                        return tr("Nuvem · {label}", { label: rawLabel });
                      })()}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="icon sidebar-env-config"
                    title={tr("Configurar conexão da Nuvem (endereço e token)")}
                    aria-label={tr(
                      "Configurar conexão da Nuvem (endereço e token)",
                    )}
                    onClick={() => {
                      setMobileNavOpen(false);
                      setCloudModal(true);
                    }}
                  >
                    <SlidersHorizontal size={14} />
                  </button>
                </>
              )}
            </div>
            <div className="sidebar-footer-actions">
              <button
                className={`icon ${showArchived ? "active-link" : ""}`}
                title={
                  showArchived ? tr("Mostrar tarefas ativas") : tr("Arquivadas")
                }
                aria-label={
                  showArchived ? tr("Mostrar tarefas ativas") : tr("Arquivadas")
                }
                aria-pressed={showArchived}
                onClick={() => setShowArchived(!showArchived)}
              >
                <Archive size={16} />
                <span className="footer-icon-label">{tr("Arquivadas")}</span>
              </button>
              <button
                className={`icon ${view === "extensions" ? "active-link" : ""}`}
                title={tr("Skills e MCP")}
                aria-label={tr("Skills e MCP")}
                onClick={() => setView("extensions")}
              >
                <Layers size={16} />
                <span className="footer-icon-label">Skills</span>
              </button>
              <button
                className={`icon ${view === "settings" ? "active-link" : ""}`}
                title={tr("Configurações")}
                aria-label={tr("Configurações")}
                onClick={() => setView("settings")}
              >
                <SettingsIcon size={16} />
                <span className="footer-icon-label">{tr("Ajustes")}</span>
              </button>
            </div>
          </div>
        </div>
      </aside>
      <main className="main-shell">
        <header className="titlebar">
          <button
            type="button"
            className="icon mobile-menu-btn"
            aria-label={tr("Abrir menu")}
            onClick={() => setMobileNavOpen((v) => !v)}
          >
            <Menu size={18} />
          </button>
          <div className="title-context">
            {view === "workspace" && task ? (
              <>
                <h1
                  title={tr("Clique duas vezes para renomear")}
                  onDoubleClick={() => startRename(task)}
                >
                  {task.title}
                </h1>
                <span className="title-meta">
                  {project ? (
                    <>
                      <Folder size={12} />
                      {project.name}
                    </>
                  ) : (
                    tr("Conversa sem projeto")
                  )}
                  {task.worktree && <span className="badge">worktree</span>}
                  {task.orchestratorParentId && (() => {
                    const parentTask = snapshot?.tasks.find(
                      (p) => p.id === task.orchestratorParentId,
                    );
                    return (
                      <>
                        {parentTask ? (
                          <button
                            type="button"
                            className="badge orchestrator-parent-link"
                            title={tr("Voltar para a conversa orquestradora")}
                            onClick={() => openTask(parentTask.id)}
                          >
                            <CornerDownRight size={11} />
                            {tr("Sub-sessão de {title}", {
                              title: parentTask.title,
                            })}
                          </button>
                        ) : (
                          <span className="badge">{tr("Sub-sessão")}</span>
                        )}
                        {task.orchestratorRole && (
                          <span className="badge">{task.orchestratorRole}</span>
                        )}
                      </>
                    );
                  })()}
                  {task.parentId && (
                    <span className="badge">{tr("tarefa vinculada")}</span>
                  )}
                  {task.studio && (
                    <span className="studio-title-role-bar">
                      <button
                        type="button"
                        className="badge orchestrator-parent-link"
                        title={tr("Voltar ao Estúdio de Vídeo")}
                        onClick={() => setView("studio")}
                      >
                        <Clapperboard size={11} />
                        {task.studio.role === "edicao"
                          ? tr("Estúdio · Edição")
                          : tr("Estúdio · Assets")}
                      </button>
                      <button
                        type="button"
                        className="badge orchestrator-parent-link"
                        title={tr("Alternar para a conversa do outro papel deste episódio")}
                        onClick={() =>
                          void run(async () => {
                            const nextRole =
                              task.studio!.role === "edicao"
                                ? "assets"
                                : "edicao";
                            const res = await api<{ task: { id: string } }>(
                              "studio.episode.openChat",
                              { id: task.studio!.episodeId, role: nextRole },
                            );
                            if (res?.task?.id) openTask(res.task.id);
                          })
                        }
                      >
                        {task.studio.role === "edicao"
                          ? tr("→ Assets")
                          : tr("→ Edição")}
                      </button>
                    </span>
                  )}
                </span>
              </>
            ) : (
              <span className="title-subtle">
                {view === "board"
                  ? tr("Modo Multitarefa")
                  : view === "gaming"
                    ? "Gaming Bench"
                    : view === "skill-tester"
                      ? "Skill Tester"
                      : view === "studio"
                        ? tr("Estúdio de Vídeo (Quadro)")
                        : view === "browser"
                          ? tr("Navegador interno")
                          : view === "cloud"
                            ? tr("Nuvem, VM Colab & Celular")
                            : view === "workspace"
                              ? tr("Seu próximo projeto começa aqui")
                              : tr("Configurações")}
              </span>
            )}
          </div>
          <div className="title-actions">
            {view !== "cloud" &&
              (remoteActive ||
                colabState?.booting ||
                (colabState?.usage && collapsed.includes("tools"))) && (
              <div className="cloud-title-group">
                <button
                  type="button"
                  className="cloud-title-pill"
                  title={
                    colabState?.usage
                      ? tr(
                          "Abrir Nuvem & VM · {cu} CU disponíveis ({rate} CU/h)",
                          {
                            cu: colabState.usage.currentBalance.toFixed(1),
                            rate: colabState.usage.consumptionRateHourly.toFixed(
                              1,
                            ),
                          },
                        )
                      : remoteInfo?.gpu
                        ? `${remoteInfo.hostname} · ${remoteInfo.gpu}`
                        : tr("Nuvem · VM Colab / Tailscale")
                  }
                  onClick={() => setView("cloud")}
                >
                  {colabState?.booting ? (
                    <LoaderCircle size={12} className="spin" />
                  ) : (
                    <Cloud size={12} />
                  )}
                  <span>
                    {[
                      remoteActive
                        ? remoteInfo?.gpu
                          ? remoteInfo.gpu.split("·")[0].trim()
                          : getRemoteConfig().label ||
                            remoteInfo?.hostname ||
                            tr("Nuvem")
                        : null,
                      colabState?.usage
                        ? `${colabState.usage.currentBalance.toFixed(1)} CU${colabState.usage.consumptionRateHourly > 0 ? ` · ${colabState.usage.consumptionRateHourly.toFixed(1)}/h` : ""}`
                        : null,
                      colabState?.booting && !colabState?.usage
                        ? tr("Ligando VM…")
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
                {remoteActive && remoteInfo?.canStopRemote && (
                  <button
                    type="button"
                    className="icon cloud-stop-btn"
                    disabled={cloudBusy}
                    title={tr("Desligar VM (stop.sh)")}
                    aria-label={tr("Desligar VM (stop.sh)")}
                    onClick={() => void quickStopRemoteVm()}
                  >
                    <Power size={13} />
                  </button>
                )}
              </div>
            )}
            {task && view === "workspace" && (() => {
              const orchChildren = task.orchestrator
                ? (snapshot?.tasks ?? []).filter(
                    (c) => c.orchestratorParentId === task.id && !c.archived,
                  )
                : [];
              const orchActive = orchChildren.filter(
                (c) =>
                  ["running", "waiting", "queued"].includes(c.status) ||
                  !!c.background,
              ).length;
              return (
                <>
                  <div className="title-task-actions-desktop">
                    {!task.orchestratorParentId && (
                      <button
                        className={`quiet compact ${task.orchestrator ? "toggled" : ""}`}
                        aria-pressed={!!task.orchestrator}
                        disabled={locked}
                        title={
                          task.orchestrator
                            ? tr(
                                "Modo Orquestrador ativo: esta conversa pode abrir e coordenar sub-sessões reais na barra lateral",
                              )
                            : tr(
                                "Ativar Modo Orquestrador para esta conversa abrir e coordenar sub-sessões reais na barra lateral",
                              )
                        }
                        onClick={() =>
                          void run(() => patch({ orchestrator: !task.orchestrator }))
                        }
                      >
                        <Network size={15} />
                        <span>
                          {tr("Orquestrador")}
                          {task.orchestrator && orchChildren.length > 0
                            ? ` · ${orchActive ? `${orchActive}/` : ""}${orchChildren.length}`
                            : ""}
                        </span>
                      </button>
                    )}
                    <button
                      className={`icon title-toggle-icon ${hideContext ? "toggled" : ""}`}
                      aria-pressed={hideContext}
                      aria-label={
                        hideContext
                          ? tr("Mostrar contexto")
                          : tr("Ocultar contexto")
                      }
                      title={
                        (hideContext
                          ? tr("Mostrar contexto")
                          : tr("Ocultar contexto")) +
                        " · " +
                        tr(
                          "Mostra só a conversa, sem as execuções de ferramentas e aprovações respondidas",
                        )
                      }
                      onClick={() => {
                        localStorage.setItem(
                          "codebit.hideContext",
                          hideContext ? "0" : "1",
                        );
                        setHideContext(!hideContext);
                      }}
                    >
                      {hideContext ? <Eye size={15} /> : <EyeOff size={15} />}
                    </button>
                    <button
                      className={`icon title-toggle-icon ${hideThoughts ? "toggled" : ""}`}
                      aria-pressed={hideThoughts}
                      aria-label={
                        hideThoughts
                          ? tr("Mostrar pensamentos")
                          : tr("Ocultar pensamentos")
                      }
                      title={
                        (hideThoughts
                          ? tr("Mostrar pensamentos")
                          : tr("Ocultar pensamentos")) +
                        " · " +
                        tr(
                          "Mostra ou esconde o que o agente pensa entre as ações",
                        )
                      }
                      onClick={() => {
                        localStorage.setItem(
                          "codebit.hideThoughts",
                          hideThoughts ? "0" : "1",
                        );
                        setHideThoughts(!hideThoughts);
                      }}
                    >
                      <Brain size={15} />
                    </button>
                    <button
                      className="icon"
                      disabled={locked}
                      aria-label={tr("Continuar com outro agente")}
                      title={tr("Continuar com outro agente")}
                      onClick={() => void prepareHandoff(task)}
                    >
                      <ArrowRightLeft size={15} />
                    </button>
                    <span className="title-divider title-manage-group" aria-hidden />
                    <span className="title-manage-group">
                      <button
                        className="icon"
                        title={tr("Renomear tarefa")}
                        aria-label={tr("Renomear tarefa")}
                        onClick={() => startRename(task)}
                        disabled={locked}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon"
                        title={
                          task.archived
                            ? tr("Restaurar tarefa")
                            : tr("Arquivar tarefa")
                        }
                        aria-label={
                          task.archived
                            ? tr("Restaurar tarefa")
                            : tr("Arquivar tarefa")
                        }
                        onClick={() =>
                          void run(() => patch({ archived: !task.archived }))
                        }
                        disabled={locked}
                      >
                        {task.archived ? (
                          <ArchiveRestore size={16} />
                        ) : (
                          <Archive size={16} />
                        )}
                      </button>
                      <button
                        className="icon danger-icon"
                        title={
                          locked
                            ? tr("Interrompa a tarefa antes de excluí-la")
                            : tr("Excluir tarefa")
                        }
                        aria-label={tr("Excluir tarefa")}
                        onClick={() => startDelete(task)}
                        disabled={locked}
                      >
                        <Trash2 size={15} />
                      </button>
                    </span>
                    <span className="title-divider" aria-hidden />
                  </div>

                  <div className="mobile-actions-wrap" ref={mobileActionsRef}>
                    <button
                      type="button"
                      className={`icon mobile-more-btn ${mobileActionsOpen ? "toggled" : ""}`}
                      aria-label={tr("Ações da tarefa")}
                      aria-expanded={mobileActionsOpen}
                      title={tr("Ações da tarefa")}
                      onClick={() => setMobileActionsOpen((v) => !v)}
                    >
                      <MoreHorizontal size={18} />
                    </button>
                    {mobileActionsOpen && (
                      <div className="mobile-actions-menu" role="menu">
                        {!task.orchestratorParentId && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={locked}
                            className={task.orchestrator ? "active" : ""}
                            onClick={() => {
                              setMobileActionsOpen(false);
                              void run(() =>
                                patch({ orchestrator: !task.orchestrator }),
                              );
                            }}
                          >
                            <Network size={15} />
                            <span>
                              {tr("Orquestrador")}
                              {task.orchestrator && orchChildren.length > 0
                                ? ` · ${orchChildren.length}`
                                : ""}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            localStorage.setItem(
                              "codebit.hideContext",
                              hideContext ? "0" : "1",
                            );
                            setHideContext(!hideContext);
                            setMobileActionsOpen(false);
                          }}
                        >
                          {hideContext ? <Eye size={15} /> : <EyeOff size={15} />}
                          <span>
                            {hideContext
                              ? tr("Mostrar contexto")
                              : tr("Ocultar contexto")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            localStorage.setItem(
                              "codebit.hideThoughts",
                              hideThoughts ? "0" : "1",
                            );
                            setHideThoughts(!hideThoughts);
                            setMobileActionsOpen(false);
                          }}
                        >
                          <Brain size={15} />
                          <span>
                            {hideThoughts
                              ? tr("Mostrar pensamentos")
                              : tr("Ocultar pensamentos")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={locked}
                          onClick={() => {
                            setMobileActionsOpen(false);
                            void prepareHandoff(task);
                          }}
                        >
                          <ArrowRightLeft size={15} />
                          <span>{tr("Continuar com outro agente")}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={locked}
                          onClick={() => {
                            setMobileActionsOpen(false);
                            startRename(task);
                          }}
                        >
                          <Pencil size={15} />
                          <span>{tr("Renomear tarefa")}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={locked}
                          onClick={() => {
                            setMobileActionsOpen(false);
                            void run(() => patch({ archived: !task.archived }));
                          }}
                        >
                          {task.archived ? (
                            <ArchiveRestore size={15} />
                          ) : (
                            <Archive size={15} />
                          )}
                          <span>
                            {task.archived
                              ? tr("Restaurar tarefa")
                              : tr("Arquivar tarefa")}
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="danger"
                          disabled={locked}
                          onClick={() => {
                            setMobileActionsOpen(false);
                            startDelete(task);
                          }}
                        >
                          <Trash2 size={15} />
                          <span>{tr("Excluir tarefa")}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <button
                    className="icon"
                    title={tr("Alternar painel")}
                    aria-label={tr("Alternar painel")}
                    onClick={() => setPanel(!panel)}
                  >
                    {panel ? (
                      <PanelRightClose size={18} />
                    ) : (
                      <PanelRightOpen size={18} />
                    )}
                  </button>
                </>
              );
            })()}
            {hasDesktopShell() && (
              <div className="window-actions">
                <button
                  aria-label={tr("Minimizar")}
                  onClick={() => void api("window.minimize")}
                >
                  <Minus size={15} />
                </button>
                <button
                  aria-label={tr("Maximizar")}
                  onClick={() => void api("window.maximize")}
                >
                  <Maximize2 size={13} />
                </button>
                <button
                  aria-label={tr("Fechar")}
                  onClick={() => void api("window.close")}
                >
                  <X size={18} />
                </button>
              </div>
            )}
          </div>
        </header>
        <VoicePanel
          snapshot={snapshot}
          onOpen={openTask}
          embedded
          open={voiceOpen}
          onOpenChange={setVoiceOpen}
          onStateChange={setVoiceState}
        />
        {view === "board" && snapshot ? (
          <Board
            cards={board}
            snapshot={snapshot}
            run={run}
            onOpen={openTask}
          />
        ) : view === "gaming" && snapshot ? (
          <GamingBench snapshot={snapshot} run={run} onOpen={openTask} />
        ) : view === "skill-tester" && snapshot ? (
          <SkillTester
            snapshot={snapshot}
            initialSkillId={testerSkillId}
            onClearInitialSkill={() => setTesterSkillId(undefined)}
            run={run}
            onOpenTask={openTask}
            onOpenMarkdown={openMarkdown}
            onOpenPath={openPathWithBase}
          />
        ) : view === "studio" ? (
          <StudioView
            snapshot={snapshot}
            run={run}
            onOpenTask={(taskId, opts) => {
              openTask(taskId);
              if (opts?.openBrowser) {
                setPanel(true);
                setTab("Navegador");
              }
            }}
            onOpenBrowserUrl={(url) => {
              setView("browser");
              void run(() => api("browser.goto", { url }));
            }}
          />
        ) : view === "browser" ? (
          <div className="browser-view-shell">
            <BrowserPane run={run} />
          </div>
        ) : view === "cloud" ? (
          <CloudMonitor
            remoteActive={remoteActive}
            remoteInfo={remoteInfo}
            colab={colabState}
            onColabChange={setColabState}
            onConnected={() => void run(refresh)}
            onOpenCloudModal={() => setCloudModal(true)}
          />
        ) : view !== "workspace" ? (
          <SettingsView
            snapshot={snapshot}
            extensionsOnly={view === "extensions"}
            task={task}
            refresh={refresh}
            run={run}
            onOpenMarkdown={openMarkdown}
            onOpenImage={openImageModal}
            onTestSkill={(id) => {
              setTesterSkillId(id);
              setView("skill-tester");
            }}
            invokeSkill={(name) => {
              // Same syntax the "/" palette inserts for each agent.
              setDraft(
                `${task && codexCli(task.agent) ? "$" : "/"}${name} ${draft}`,
              );
              setView("workspace");
            }}
          />
        ) : !task ? (
          <div className="welcome">
            <div className="welcome-mark">
              <CodebitMark size={42} />
            </div>
            <span className="eyebrow">
              {tr("UM WORKSPACE. SEUS AGENTES.")}
            </span>
            <h2>{tr("O que vamos construir?")}</h2>
            <p>
              {tr(
                "Codex, Claude, Devin, Antigravity, DeepSeek, Venice e modelos locais, no mesmo lugar.",
              )}
              <br />
              {tr("Seu código, suas ferramentas e seus modelos de imagem.")}
            </p>
            <div className="button-row">
              <button className="primary" onClick={() => void run(addProject)}>
                <FolderOpen size={18} />
                {tr("Abrir um projeto")}
              </button>
              <button className="quiet" onClick={() => newTask("")}>
                <MessageSquare size={17} />
                {tr("Conversa sem projeto")}
              </button>
            </div>
            {(snapshot?.agents?.length ?? 0) > 0 && (
              <div className="welcome-providers">
                {snapshot!.agents.map((a) => (
                  <span key={a.id}>
                    <span
                      className={`status-dot ${a.selected ? "" : "muted-dot"}`}
                    />
                    {a.name}
                    <small>
                      {a.selected ? tr("Detectado") : tr("Não encontrado")}
                    </small>
                  </span>
                ))}
              </div>
            )}
            <button
              className="text-button welcome-settings-link"
              onClick={() => setView("settings")}
            >
              {tr("Configurar agentes e imagens")} <ChevronRight size={14} />
            </button>
          </div>
        ) : (
          <div className={`workspace ${panel ? "" : "no-panel"}`}>
            <section className="chat">
              {!trusted && (
                <div className="trust-banner">
                  <ShieldCheck size={19} />
                  <div>
                    <strong>{tr("Confie nesta pasta para começar")}</strong>
                    <p>
                      {tr(
                        "Os CLIs poderão carregar instruções, hooks e servidores MCP deste projeto.",
                      )}
                    </p>
                  </div>
                  <button
                    className="quiet"
                    onClick={() =>
                      void run(() =>
                        api("project.trust", {
                          id: project?.id,
                          trusted: true,
                        }),
                      )
                    }
                  >
                    {tr("Confiar no projeto")}
                  </button>
                </div>
              )}
              <div
                className="messages"
                ref={list}
                onScroll={() => {
                  const el = list.current!;
                  stickBottom.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                }}
              >
                {!entries.length && (
                  <div className="conversation-empty">
                    <CodebitMark size={31} />
                    <h2>
                      {project
                        ? tr("Vamos trabalhar em {name}.", {
                            name: project.name,
                          })
                        : tr("Uma conversa livre.")}
                    </h2>
                    <p>
                      {tr(
                        "Descreva uma mudança, peça uma revisão ou crie uma imagem.",
                      )}
                      <br />
                      {project?.deliveries
                        ? tr(
                            "O agente trabalha numa pasta própria e coloca no projeto só os arquivos finais, como entregas.",
                          )
                        : project
                        ? tr("O agente usará a pasta deste projeto.")
                        : tr(
                            "Sem projeto, o agente usa uma pasta própria do Codebit.",
                          )}
                    </p>
                    <div className="suggestions">
                      {(project
                        ? [
                            tr("Explore o projeto e explique sua estrutura."),
                            tr("Revise o código e identifique melhorias."),
                          ]
                        : [
                            tr("Me ajude a planejar uma nova ideia."),
                            tr(
                              "Crie um script pequeno para automatizar uma tarefa.",
                            ),
                          ]
                      ).map((s) => (
                        <button key={s} onClick={() => setDraft(s)}>
                          {s}
                          <ArrowUp size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <EntryList
                  entries={visibleEntries}
                  artifacts={artifacts}
                  liveId={
                    task.status === "running" ? entries.at(-1)?.id : undefined
                  }
                  agent={task.agent}
                  taskId={task.id}
                  run={run}
                  onImage={onImage}
                  onImageLoad={onImageLoad}
                  onOpenImage={openImage}
                  onOpenPath={openPath}
                  onShowPlan={showPlan}
                  onOpenBrowser={() => {
                    setPanel(true);
                    setTab("Navegador");
                  }}
                />
                {task.status === "running" && (
                  <div className="working">
                    <LoaderCircle size={15} className="spin" />
                    {tr("O agente está trabalhando…")}
                  </div>
                )}
                {task.status === "idle" && !!task.background && (
                  <div className="working">
                    <LoaderCircle size={15} className="spin" />
                    {task.background === 1
                      ? tr(
                          "1 comando segue em segundo plano. A sessão fica aberta até terminar.",
                        )
                      : tr(
                          "{count} comandos seguem em segundo plano. A sessão fica aberta até terminarem.",
                          { count: task.background },
                        )}
                    <button
                      className="text-button"
                      onClick={() =>
                        void run(() => api("task.interrupt", { id: task.id }))
                      }
                    >
                      {tr("Interromper")}
                    </button>
                  </div>
                )}
                {imageProgress && (
                  <div className="working">
                    <LoaderCircle size={15} className="spin" />
                    {imageProgress}
                    <button
                      className="text-button"
                      onClick={() =>
                        void run(() => api("images.cancel", { id: task.id }))
                      }
                    >
                      {tr("Cancelar")}
                    </button>
                  </div>
                )}
                <div ref={bottom} />
              </div>
              <div className="composer-wrap">
                {pendingRequest && (
                  <button
                    className="pending-strip"
                    onClick={() =>
                      document
                        .getElementById(`entry-${pendingRequest.id}`)
                        ?.scrollIntoView({ block: "center" })
                    }
                  >
                    <TriangleAlert size={14} />
                    <span className="truncate">
                      {tr("O agente espera sua decisão:")}{" "}
                      <strong>{pendingRequest.request?.title}</strong>
                    </span>
                    <span className="pending-go">{tr("Ver")}</span>
                  </button>
                )}
                {!!staleContext && (
                  <div className="pending-strip stale-strip" role="note">
                    <TriangleAlert size={14} />
                    <span>
                      {tr(
                        "Conversa parada há mais de 1 hora com {used} de contexto: a próxima mensagem relê tudo sem o desconto de cache. Para gastar menos, envie /compact ou use Continuar com outro agente.",
                        { used: formatTokens(staleContext) },
                      )}
                    </span>
                  </div>
                )}
                <QueuePanel task={task} run={run} notify={setError} />
                {task.images.inputImage && (
                  <div className="input-image-tag">
                    <ImageIcon size={13} />
                    {tr("Imagem de referência selecionada")}
                    <button
                      className="icon"
                      title={tr("Remover imagem de referência")}
                      onClick={() => void run(() => selectInputImage())}
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
                {attachments.length > 0 && (
                  <div className="attachment-row">
                    {attachments.map((a) => (
                      <span className="attachment" key={a}>
                        {isImagePath(a) ? (
                          <img
                            className="attachment-thumb"
                            src={fileUrl(task.id, a)}
                            alt=""
                          />
                        ) : (
                          <Paperclip size={12} />
                        )}
                        {fileName(a)}
                        {/\.(png|jpe?g|webp)$/i.test(a) && (
                          <button
                            className="icon"
                            title={tr("Usar imagem para edição")}
                            onClick={() => void run(() => selectInputImage(a))}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        <button
                          className="icon"
                          title={tr("Remover anexo")}
                          onClick={() =>
                            setAttachments(attachments.filter((x) => x !== a))
                          }
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {paletteOpen && (
                  <CommandPalette
                    agent={task.agent}
                    loading={commands.key !== commandKey || !commands.list}
                    error={commands.error}
                    trusted={trusted}
                    matches={matches}
                    index={paletteIndex}
                    onHover={setPaletteIndex}
                    onChoose={chooseCommand}
                    onRefresh={() => {
                      setCommands({ key: commandKey });
                      void loadCommands(true);
                    }}
                  />
                )}
                <div className="composer">
                  <DraftInput
                    key={selected}
                    {...editorDraft.input}
                    onEdit={(text) => saveDraft(selected, text, attachments)}
                    aria-label={tr("Mensagem")}
                    placeholder={
                      active
                        ? tr("Escreva a próxima mensagem; ela entra na fila…")
                        : task.mode === "plan"
                          ? tr("O que você quer planejar?")
                          : tr(
                              "Peça uma alteração, / para skills e comandos…",
                            )
                    }
                    onPaste={(e) => {
                      const images = [...e.clipboardData.files].filter((f) =>
                        f.type.startsWith("image/"),
                      );
                      if (!images.length) return;
                      // Keep text pasted together with an image (e.g. from a page).
                      if (!e.clipboardData.getData("text/plain"))
                        e.preventDefault();
                      void run(() => pasteImages(images));
                    }}
                    onKeyDown={(e) => {
                      if (paletteOpen && matches.length) {
                        const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
                        if (move) {
                          e.preventDefault();
                          setPaletteIndex(
                            (paletteIndex + move + matches.length) %
                              matches.length,
                          );
                          return;
                        }
                        if (
                          e.key === "Tab" ||
                          (e.key === "Enter" && !e.shiftKey)
                        ) {
                          e.preventDefault();
                          chooseCommand(matches[paletteIndex] ?? matches[0]);
                          return;
                        }
                      }
                      if (paletteOpen && e.key === "Escape") {
                        e.preventDefault();
                        setPaletteClosed(true);
                        return;
                      }
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void run(submit);
                      }
                    }}
                  />
                  <div className="composer-bar">
                    {pop && (
                      <div
                        className="popover-mobile-backdrop"
                        onClick={() => setPop(null)}
                      />
                    )}
                    <div className="composer-bar-tools">
                      <button
                        className="icon"
                        title={tr("Anexar arquivos")}
                        aria-label={tr("Anexar arquivos")}
                        onClick={() =>
                          void run(async () => {
                            const a = await api<string[]>("attachments.add", {
                              id: task.id,
                            });
                            setAttachments([...attachments, ...a].slice(0, 10));
                          })
                        }
                      >
                        <Paperclip size={17} />
                      </button>
                      <div className="chip-wrap chip-wrap-agent">
                        <button
                          className={`chip ${pop === "agent" ? "open" : ""}`}
                          aria-label={tr("Agente e modelo")}
                          aria-expanded={pop === "agent"}
                          title={`${agentSummary}${task.model ? "" : ` · ${tr("modelo padrão do CLI")}`}`}
                          onClick={() => setPop(pop === "agent" ? null : "agent")}
                        >
                          <AgentMark agent={task.agent} />
                          <span className="truncate">{agentSummary}</span>
                          {selectedInfo?.catalogStatus === "loading" ? (
                            <LoaderCircle size={12} className="spin" />
                          ) : (
                            <ChevronDown size={12} />
                          )}
                        </button>
                        {pop === "agent" && (
                          <div
                            className="popover agent-popover"
                            role="dialog"
                            aria-label={tr("Agente e modelo")}
                          >
                            <div className="popover-head">
                              <strong className="popover-title">
                                {tr("Agente e modelo")}
                              </strong>
                              <button
                                type="button"
                                className="icon popover-close"
                                aria-label={tr("Fechar")}
                                onClick={() => setPop(null)}
                              >
                                <X size={15} />
                              </button>
                            </div>
                            <label>
                              {tr("Agente")}
                              <select
                                aria-label={tr("Agente")}
                                className="agent-select"
                                disabled={locked}
                                value={task.agent}
                                onChange={(e) =>
                                  void run(() =>
                                    patch({ agent: e.target.value as AgentId }),
                                  )
                                }
                              >
                                {agentIds.map((id) => (
                                  <option
                                    key={id}
                                    value={id}
                                    disabled={
                                      !snapshot?.agents.find((a) => a.id === id)
                                        ?.selected
                                    }
                                  >
                                    {agentNames[id]}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <div className="popover-switches">
                              {(task.agent === "codex" ||
                                task.agent === "claude" ||
                                task.agent === "antigravity") && (
                                <div className="popover-toggle-item">
                                  <label
                                    className="checkbox"
                                    title={tr(
                                      "Desmarcado: usa a assinatura e troca para a API quando a cota acabar. Marcado: usa a API desde o início. A API é cobrada por consumo.",
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      className="switch"
                                      aria-label={tr("Priorizar API")}
                                      checked={!!task.apiPriority?.[task.agent]}
                                      disabled={locked}
                                      onChange={(e) =>
                                        void run(() =>
                                          patch({
                                            apiPriority: {
                                              ...task.apiPriority,
                                              [task.agent]: e.target.checked,
                                            },
                                          }),
                                        )
                                      }
                                    />
                                    <span>{tr("Priorizar API")}</span>
                                  </label>
                                  <p className="help">
                                    {!snapshot?.secrets.some(
                                      (s) =>
                                        s.name ===
                                        (task.agent === "codex"
                                          ? "CODEX_API_KEY"
                                          : task.agent === "claude"
                                            ? "CLAUDE_API_KEY"
                                            : "ANTIGRAVITY_API_KEY"),
                                    )
                                      ? tr(
                                          "Cadastre a chave em Configurações → Agentes para usar a API.",
                                        )
                                      : tr("Usa cobrança por API desde o início.")}
                                    {task.agentAccess?.agent === task.agent &&
                                      ` · ${task.agentAccess.mode === "api" ? tr("API") : tr("Assinatura")}`}
                                  </p>
                                </div>
                              )}
                              {task.agent !== "deepseek" && (
                                <div className="popover-toggle-item">
                                  <label
                                    className="checkbox"
                                    title={tr(
                                      "Marcado: o agente pode abrir sub-agentes do próprio CLI, em contextos separados, para buscas e partes independentes.",
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      className="switch"
                                      aria-label={tr("Sub-agentes do CLI")}
                                      checked={task.nativeSubagents !== false}
                                      disabled={locked}
                                      onChange={(e) =>
                                        void run(() =>
                                          patch({
                                            nativeSubagents: e.target.checked,
                                          }),
                                        )
                                      }
                                    />
                                    <span>{tr("Sub-agentes do CLI")}</span>
                                  </label>
                                  <p className="help">
                                    {tr(
                                      "Permite delegar buscas e partes independentes no CLI.",
                                    )}
                                  </p>
                                </div>
                              )}
                              {!task.orchestratorParentId && (
                                <div className="popover-toggle-item">
                                  <label
                                    className="checkbox"
                                    title={tr(
                                      "Permite que esta conversa abra, envie instruções, acompanhe e interrompa sub-sessões reais na barra lateral usando qualquer agente instalado (MCP codebit_orchestrator).",
                                    )}
                                  >
                                    <input
                                      type="checkbox"
                                      className="switch"
                                      aria-label={tr("Modo Orquestrador")}
                                      checked={!!task.orchestrator}
                                      disabled={locked}
                                      onChange={(e) =>
                                        void run(() =>
                                          patch({
                                            orchestrator: e.target.checked,
                                          }),
                                        )
                                      }
                                    />
                                    <span>{tr("Modo Orquestrador")}</span>
                                  </label>
                                  <p className="help">
                                    {tr(
                                      "Coordena sub-sessões reais na barra lateral.",
                                    )}
                                  </p>
                                </div>
                              )}
                            </div>
                          <label>
                            {tr("Modelo")}
                            <span className="field-row">
                              <select
                                aria-label={tr("Modelo do agente")}
                                title={
                                  selectedModel?.description ||
                                  tr("Selecione um modelo disponível no CLI")
                                }
                                disabled={locked}
                                value={task.model}
                                onChange={(e) => {
                                  if (e.target.value === "__manual") {
                                    setPop(null);
                                    setTitle(task.model);
                                    setModal("model");
                                  } else
                                    void run(() =>
                                      patch({ model: e.target.value }),
                                    );
                                }}
                              >
                                <option value="">{tr("Padrão do CLI")}</option>
                                {selectedInfo?.catalogStatus === "loading" && (
                                  <option disabled>
                                    {tr("Carregando modelos…")}
                                  </option>
                                )}
                                {selectedInfo?.catalogStatus === "error" && (
                                  <option disabled>
                                    {tr("Catálogo indisponível · atualize ↻")}
                                  </option>
                                )}
                                {selectedInfo?.models.map((m) => (
                                  <option
                                    key={m.id}
                                    value={m.id}
                                    title={m.description}
                                  >
                                    {m.name}
                                    {m.resolvedModel
                                      ? ` · ${m.resolvedModel}`
                                      : ""}
                                  </option>
                                ))}
                                {task.model &&
                                  !selectedInfo?.models.some(
                                    (m) => m.id === task.model,
                                  ) && (
                                    <option value={task.model}>
                                      {selectedModel?.name || task.model} · {selectedModel ? tr("salvo anteriormente") : tr("manual")}
                                    </option>
                                  )}
                                <option value="__manual">
                                  {tr("Informar modelo…")}
                                </option>
                              </select>
                              <button
                                className="icon"
                                aria-label={tr("Atualizar modelos do agente")}
                                title={
                                  selectedInfo?.catalogError ||
                                  tr("Atualizar modelos disponíveis")
                                }
                                disabled={
                                  locked ||
                                  !selectedInfo?.selected ||
                                  selectedInfo.catalogStatus === "loading"
                                }
                                onClick={() =>
                                  void run(() =>
                                    api("auth", { agent: task.agent }),
                                  )
                                }
                              >
                                <RefreshCw
                                  size={13}
                                  className={
                                    selectedInfo?.catalogStatus === "loading"
                                      ? "spin"
                                      : undefined
                                  }
                                />
                              </button>
                            </span>
                          </label>
                          <label>
                            {tr("Esforço")}
                            <select
                              aria-label={tr("Esforço do agente")}
                              title={
                                !task.model
                                  ? tr("Selecione um modelo para escolher o esforço")
                                  : !efforts.length
                                    ? tr(
                                        "O CLI não informou níveis de esforço para este modelo",
                                      )
                                    : tr(
                                        "Nível de raciocínio usado nas próximas mensagens",
                                      )
                              }
                              disabled={
                                locked ||
                                !efforts.length ||
                                selectedInfo?.catalogStatus === "loading"
                              }
                              value={task.effort || ""}
                              onChange={(e) =>
                                void run(() =>
                                  patch({ effort: e.target.value }),
                                )
                              }
                            >
                              <option value="">
                                {!task.model
                                  ? tr("Escolha um modelo")
                                  : !efforts.length
                                    ? tr("Padrão do CLI")
                                    : selectedModel?.defaultEffort
                                      ? tr("Padrão · {effort}", {
                                          effort: effortName(
                                            selectedModel.defaultEffort,
                                          ),
                                        })
                                      : tr("Padrão do CLI")}
                              </option>
                              {efforts.map((effort) => (
                                <option key={effort} value={effort}>
                                  {effortName(effort)}
                                </option>
                              ))}
                              {task.effort &&
                                !efforts.includes(task.effort) && (
                                  <option value={task.effort}>
                                    {effortName(task.effort)} ·{" "}
                                    {tr("indisponível")}
                                  </option>
                                )}
                            </select>
                          </label>
                          <p className="help">
                            {locked
                              ? tr("Bloqueado enquanto o agente trabalha.")
                              : tr(
                                  "Trocar de agente mantém esta conversa; o novo agente recebe o que perdeu.",
                                )}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="chip-wrap">
                      <button
                        className={`chip compactable ${pop === "images" ? "open" : ""}`}
                        aria-label={tr("Configurar imagens")}
                        aria-expanded={pop === "images"}
                        title={tr("Imagens: {provider} · {model}", {
                          provider: imageProviderNames[task.images.provider],
                          model: imageSummary,
                        })}
                        onClick={() => {
                          // A list that failed or came empty is asked for
                          // again whenever the popover opens.
                          if (
                            pop !== "images" &&
                            !imageModelsLoad.loading &&
                            (imageModelsLoad.error || !imageModels.length)
                          )
                            retryImageModels();
                          setPop(pop === "images" ? null : "images");
                        }}
                      >
                        {imageProgress ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : (
                          <ImageIcon size={13} />
                        )}
                        <span className="truncate">{imageSummary}</span>
                        <ChevronDown size={12} />
                      </button>
                      {pop === "images" && (
                        <div
                          className="popover"
                          role="dialog"
                          aria-label={tr("Imagens")}
                        >
                          <strong className="popover-title">
                            {tr("Imagens")}
                          </strong>
                          <label>
                            {tr("Provedor")}
                            <select
                              aria-label={tr("Provedor de imagem")}
                              disabled={locked || !!imageProgress}
                              value={task.images.provider}
                              onChange={(e) =>
                                void run(() =>
                                  patch({
                                    images: {
                                      ...task.images,
                                      provider: e.target.value as any,
                                      outputFormat: "png",
                                      frameCount: undefined,
                                      frameDurationMs: undefined,
                                      ...(e.target.value === "google" ||
                                      e.target.value === "comfyui"
                                        ? { background: "auto" as const }
                                        : {}),
                                      model:
                                        e.target.value === "codex"
                                          ? "gpt-image"
                                          : e.target.value === "openai"
                                            ? "gpt-image-2.6-flare"
                                            : e.target.value === "google"
                                              ? "gemini-3-pro-image-preview"
                                              : "",
                                      inputImage: undefined,
                                      workflow: "sdxl-text",
                                    },
                                  }),
                                )
                              }
                            >
                              <option value="codex">
                                Codex · {tr("Login local")}
                              </option>
                              <option value="openai">
                                OpenAI · {tr("Chave da API")}
                              </option>
                              <option value="google">
                                Google · {tr("Chave da API")}
                              </option>
                              <option value="comfyui">
                                ComfyUI · {tr("Local")}
                              </option>
                              <option value="venice">
                                Venice · {tr("Chave da API")}
                              </option>
                            </select>
                          </label>
                          <label>
                            {tr("Modelo")}
                            <select
                              aria-label={tr("Modelo de imagem")}
                              value={
                                task.images.model + "|" + task.images.workflow
                              }
                              disabled={locked || !!imageProgress}
                              onChange={(e) => {
                                const [model, workflow] =
                                  e.target.value.split("|");
                                void run(() =>
                                  patch({
                                    images: {
                                      ...task.images,
                                      model,
                                      ...(task.images.provider === "openai" && !/^gpt-image-2\.6-(flare|sunburst)$/.test(model) ? { outputFormat: "png" as const, frameCount: undefined, frameDurationMs: undefined } : {}),
                                      workflow: workflow || "sdxl-text",
                                    },
                                  }),
                                );
                              }}
                            >
                              <option
                                value={
                                  task.images.model + "|" + task.images.workflow
                                }
                              >
                                {imageModelName ||
                                  (imageModelsLoad.loading
                                    ? tr("Carregando modelos…")
                                    : tr("Selecionar modelo"))}
                              </option>
                              {imageModels.map((m) => (
                                <option
                                  key={m.id + "|" + m.workflow}
                                  value={
                                    m.id + "|" + (m.workflow || "sdxl-text")
                                  }
                                  disabled={!m.available}
                                >
                                  {m.name}
                                  {!m.available ? ` · ${tr("configurar")}` : ""}
                                </option>
                              ))}
                            </select>
                          </label>
                          {imageModelsLoad.loading &&
                            task.images.provider === "comfyui" && (
                              <p className="help">
                                {tr(
                                  "Consultando o ComfyUI; se ele estiver desligado, iniciá-lo pode levar alguns minutos.",
                                )}
                              </p>
                            )}
                          {imageModelsLoad.error && (
                            <p className="help amber-text" role="alert">
                              {tr("Não foi possível listar os modelos:")}{" "}
                              {imageModelsLoad.error}{" "}
                              <button
                                className="text-button"
                                onClick={retryImageModels}
                              >
                                {tr("Tentar de novo")}
                              </button>
                            </p>
                          )}
                          <button
                            className="primary compact"
                            disabled={!draft.trim() || !!imageProgress}
                            title={tr(
                              "Gerar imagem diretamente com o modelo selecionado",
                            )}
                            onClick={() => {
                              setPop(null);
                              void run(generateImage);
                            }}
                          >
                            <ImageIcon size={14} />
                            {tr("Gerar imagem")}
                          </button>
                          <p className="help">
                            {draft.trim()
                              ? tr(
                                  "Usa o texto da mensagem como descrição da imagem.",
                                )
                              : tr(
                                  "Escreva a descrição da imagem na mensagem para gerar.",
                                )}{" "}
                            {tr(
                              "Dimensões e qualidade ficam na aba Imagens do painel.",
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                    <SkillsControl
                      task={task}
                      skills={snapshot?.skills ?? []}
                      open={pop === "skills"}
                      disabled={locked}
                      onToggle={() => setPop(pop === "skills" ? null : "skills")}
                      onChange={(skillIds) =>
                        void run(() => patch({ skillIds: skillIds as any }))
                      }
                      onManage={() => {
                        setPop(null);
                        setView("extensions");
                      }}
                    />
                    <ReviewerControl task={task} agents={snapshot?.agents ?? []} settings={snapshot?.settings} disabled={locked} onChange={reviewer => void run(() => patch({ reviewer }))} onShow={() => { setPanel(true); setTab("Revisor"); }} />
                    </div>
                    <span className="composer-spacer" />
                    <div className="composer-bar-end">
                      <div
                        className="mode-toggle"
                        role="group"
                        aria-label={tr("Modo")}
                      >
                        <button
                          className={task.mode === "plan" ? "selected" : ""}
                          aria-pressed={task.mode === "plan"}
                          disabled={locked}
                          title={tr(
                            "O agente só lê e propõe um plano para você aprovar.",
                          )}
                          onClick={() => void run(() => patch({ mode: "plan" }))}
                        >
                          {tr("Planejar")}
                        </button>
                        <button
                          className={task.mode === "execute" ? "selected" : ""}
                          aria-pressed={task.mode === "execute"}
                          disabled={locked}
                          title={tr(
                            "O agente pede permissão antes de comandos e alterações sensíveis.",
                          )}
                          onClick={() =>
                            void run(() => patch({ mode: "execute" }))
                          }
                        >
                          {tr("Executar")}
                        </button>
                        <button
                          className={`bypass ${task.mode === "bypass" ? "selected" : ""}`}
                          aria-pressed={task.mode === "bypass"}
                          disabled={locked}
                          title={tr(
                            "Executa comandos e altera arquivos sem pedir permissão. Use apenas em projetos em que você confia.",
                          )}
                          onClick={() =>
                            void run(() => patch({ mode: "bypass" }))
                          }
                        >
                          Bypass
                        </button>
                      </div>
                      <div className="composer-send-group">
                        {active && (
                          <button
                            className="send queue"
                            title={tr("Adicionar à fila (Enter)")}
                            aria-label={tr("Adicionar à fila")}
                            disabled={
                              submitting || (!draft.trim() && !attachments.length)
                            }
                            onClick={() => void run(submit)}
                          >
                            <ListPlus size={18} />
                          </button>
                        )}
                        {active ? (
                          <button
                            className="send stop"
                            title={tr("Interromper (Ctrl+.)")}
                            aria-label={tr("Interromper")}
                            onClick={() =>
                              void run(() =>
                                api("task.interrupt", { id: task.id }),
                              )
                            }
                          >
                            <Square size={15} />
                          </button>
                        ) : (
                          <button
                            className="send"
                            title={tr(
                              "Enviar (Enter) · Shift+Enter para nova linha",
                            )}
                            aria-label={tr("Enviar mensagem")}
                            disabled={
                              submitting ||
                              (!draft.trim() && !attachments.length) ||
                              !trusted
                            }
                            onClick={() => void run(submit)}
                          >
                            <ArrowUp size={19} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
            {panel && (
              <MemoInspector
                task={task}
                artifacts={artifacts}
                selectedArtifact={selectedArtifact}
                setSelectedArtifact={setSelectedArtifact}
                openedImage={openedImage}
                openedFile={openedFile}
                onFileShown={fileShown}
                planRequest={planRequest}
                setOpenedImage={setOpenedImage}
                onOpenPath={openPath}
                onOpenMarkdown={openMarkdown}
                onOpenImageModal={openImageModal}
                onOpenMediaModal={openMediaModal}
                tab={tab}
                setTab={setTab}
                patch={patch}
                run={run}
                setDraft={setDraft}
                imageProgress={imageProgress}
                onClose={() => setPanel(false)}
                deliveryProject={project?.deliveries ? project : undefined}
              />
            )}
          </div>
        )}
        <footer className="statusbar">
          <span className="status-state">
            <span
              className={`status-dot ${task?.status === "waiting" ? "amber" : task?.status === "failed" ? "red" : ""}`}
            />
            {view === "workspace" && task ? statusName(task) : tr("Pronto")}
          </span>
          {task && view === "workspace" && (
            <>
              <span className="status-divider status-desktop-only" />
              <button
                className="status-folder status-desktop-only"
                onClick={() =>
                  void run(() => api("folder.open", { id: task.id }))
                }
              >
                <Folder size={13} />
                <span className="truncate">
                  {project
                    ? `${project.name} / ${task.worktree ? tr("worktree isolada") : project.deliveries ? tr("pasta de trabalho") : tr("pasta original")}`
                    : tr("Pasta da conversa")}
                </span>
              </button>
            </>
          )}
          <span className="status-spacer" />
          {task && view === "workspace" && (
            <>
              {selectedInfo && (
                <QuotaMeter info={selectedInfo} run={run} />
              )}
              <ContextMeter task={task} model={selectedModel} details />
              <span className="status-divider status-desktop-only" />
              <span className="status-desktop-only">{agentNames[task.agent]}</span>
              <span className="status-divider status-desktop-only" />
              <span className="status-desktop-only status-images">
                {imageProviderNames[task.images.provider]} ·{" "}
                {task.images.model || tr("Configurar imagens")}
              </span>
            </>
          )}
          <span className="status-divider" />
          <button
            type="button"
            className={`status-voice-btn ${voiceState?.enabled ? "active" : ""}`}
            aria-expanded={voiceOpen}
            aria-label={`${tr("Voz")} · ${voicePhaseLabel(voiceState?.phase ?? "off")}`}
            title={`${tr("Voz")} · ${voicePhaseLabel(voiceState?.phase ?? "off")}`}
            onClick={() => setVoiceOpen((v) => !v)}
          >
            {voiceState?.enabled ? <Mic size={12} /> : <MicOff size={12} />}
            <span>{tr("Voz")}</span>
          </button>
        </footer>
      </main>
      {error && (
        <div className="toast" role="alert">
          <CircleAlert size={19} />
          <span>{error}</span>
          <button
            className="icon"
            onClick={() => setError("")}
            aria-label={tr("Fechar aviso")}
          >
            <X size={17} />
          </button>
        </div>
      )}
      {chatOpen && snapshot && (
        <QuickChat
          snapshot={snapshot}
          projectId={task?.projectId ?? ""}
          onClose={closeChat}
          onOpenTask={keptChat}
          onOpenPath={openPathWithBase}
          run={run}
        />
      )}
      {quickOpen && (
        <QuickPanel
          selected={quickSelected}
          onSelect={setQuickSelected}
          onClose={closeQuick}
          onOpenTask={keptQuick}
          onOpenPath={openPathWithBase}
          run={run}
        />
      )}
      {(markdownStack.length > 0 || markdownLoading) && (
        <MarkdownModal
          doc={markdownStack.at(-1)}
          loading={markdownLoading}
          canBack={markdownStack.length > 1}
          taskId={task?.id}
          run={run}
          onBack={() => setMarkdownStack((s) => s.slice(0, -1))}
          onRefresh={refreshMarkdown}
          onOpenPath={openPathWithBase}
          onOpenImage={openImageModal}
          onClose={() => {
            setMarkdownStack([]);
            setMarkdownLoading(false);
          }}
        />
      )}
      {(imageDoc || imageLoading) && (
        <ImageViewerModal
          doc={imageDoc}
          loading={imageLoading}
          run={run}
          onNavigate={(path) => openImageModal(path)}
          onRefresh={refreshImage}
          onClose={() => {
            setImageDoc(undefined);
            setImageLoading(false);
          }}
        />
      )}
      {(mediaDoc || mediaLoading || mediaPickerOpen) && (
        <MediaViewerModal
          doc={mediaDoc}
          loading={mediaLoading}
          pickerOpen={mediaPickerOpen}
          taskId={task?.id}
          run={run}
          onOpenPath={(path) => openMediaModal(path)}
          onOpenLocalFile={openLocalMediaFile}
          onRefresh={refreshMedia}
          onTogglePicker={setMediaPickerOpen}
          onClose={closeMediaModal}
        />
      )}
      {promptForm && snapshot && (
        <PromptModal
          key={promptForm === "new" ? "new" : promptForm.id}
          prompt={promptForm === "new" ? undefined : promptForm}
          projects={snapshot.projects}
          onClose={() => setPromptForm(undefined)}
          run={run}
        />
      )}
      {removing &&
        (() => {
          const tasks =
            snapshot?.tasks.filter((t) => t.projectId === removing.id) ?? [];
          const chats = tasks.length;
          const prompts = (snapshot?.prompts ?? []).filter(
            (p) => p.projectId === removing.id,
          ).length;
          const worktrees = tasks.filter((t) => t.worktree).length;
          const count = (n: number, one: string, many: string) =>
            `${n} ${n === 1 ? one : many}`;
          return (
            <div
              className="modal-backdrop"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setRemoving(undefined);
              }}
            >
              <form
                className="modal"
                role="dialog"
                aria-label={tr("Remover projeto")}
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() => removeProject(removing));
                }}
              >
                <div className="modal-header">
                  <h2>
                    {tr("Remover “{name}” do Codebit?", {
                      name: removing.name,
                    })}
                  </h2>
                  <button
                    type="button"
                    className="icon"
                    aria-label={tr("Fechar")}
                    onClick={() => setRemoving(undefined)}
                  >
                    <X size={19} />
                  </button>
                </div>
                <p className="help">
                  {tr(
                    "O Codebit apaga o que guarda deste projeto: {chats} (com imagens, anexos e planos), {prompts} do projeto e as contas de redes sociais conectadas a ele. Não dá para desfazer.",
                    {
                      chats: count(chats, tr("conversa"), tr("conversas")),
                      prompts: count(
                        prompts,
                        tr("prompt salvo"),
                        tr("prompts salvos"),
                      ),
                    },
                  )}
                </p>
                <p className="help">
                  {tr("A pasta")} <code>{removing.path}</code>{" "}
                  {tr(
                    "não é alterada: você pode abri-la de novo depois, como um projeto novo.",
                  )}
                </p>
                {worktrees > 0 && (
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={removeWorktrees}
                      onChange={(e) => setRemoveWorktrees(e.target.checked)}
                    />
                    {tr(
                      "Remover também as {worktrees} que o Codebit criou (alterações não commitadas nelas serão perdidas; os branches continuam no repositório)",
                      { worktrees: count(worktrees, "worktree", "worktrees") },
                    )}
                  </label>
                )}
                <div className="modal-actions">
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => setRemoving(undefined)}
                  >
                    {tr("Cancelar")}
                  </button>
                  <button className="primary danger-button" type="submit">
                    <Trash2 size={15} />
                    {tr("Remover projeto")}
                  </button>
                </div>
              </form>
            </div>
          );
        })()}
      {deleting && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeleting(undefined);
          }}
        >
          <form
            className="modal"
            role="dialog"
            aria-label={tr("Excluir tarefa")}
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => deleteTask(deleting));
            }}
          >
            <div className="modal-header">
              <h2>{tr("Excluir “{title}”?", { title: deleting.title })}</h2>
              <button
                type="button"
                className="icon"
                aria-label={tr("Fechar")}
                onClick={() => setDeleting(undefined)}
              >
                <X size={19} />
              </button>
            </div>
            <p className="help">
              {tr(
                "Apaga o histórico da conversa, os anexos copiados para ela, as imagens geradas nela e o plano salvo. Não dá para desfazer; para guardar uma imagem, exporte antes. Se só quiser tirá-la da lista, use Arquivar.",
              )}
            </p>
            <p className="help">
              {deleting.projectId
                ? tr("Os arquivos do projeto não são alterados.")
                : tr(
                    "Conversas sem projeto trabalham numa pasta própria do Codebit.",
                  )}
            </p>
            {deleting.worktree && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={removeFolder}
                  onChange={(e) => setRemoveFolder(e.target.checked)}
                />
                {tr(
                  "Remover também a worktree da tarefa (alterações não commitadas nela serão perdidas; o branch continua no repositório)",
                )}
              </label>
            )}
            {!deleting.projectId && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={removeFolder}
                  onChange={(e) => setRemoveFolder(e.target.checked)}
                />
                {tr(
                  "Apagar também a pasta da conversa, com os arquivos criados nela",
                )}
              </label>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="quiet"
                onClick={() => setDeleting(undefined)}
              >
                {tr("Cancelar")}
              </button>
              <button className="primary danger-button" type="submit" autoFocus>
                <Trash2 size={15} />
                {tr("Excluir")}
              </button>
            </div>
          </form>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <form
            className={`modal ${modal === "handoff" ? "wide" : ""}`}
            onSubmit={(e) => {
              e.preventDefault();
              void run(saveModal);
            }}
          >
            <div className="modal-header">
              <h2>
                {modal === "new"
                  ? tr("Nova tarefa")
                  : modal === "rename"
                    ? tr("Renomear tarefa")
                    : modal === "model"
                      ? tr("Selecionar modelo manualmente")
                      : tr("Continuar com outro agente")}
              </h2>
              <button
                type="button"
                className="icon"
                onClick={closeModal}
              >
                <X size={19} />
              </button>
            </div>
            {modal === "new" && (
              <>
                <label>
                  {tr("Projeto")}
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                  >
                    <option value="">{tr("Sem projeto · conversa")}</option>
                    {snapshot?.projects.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr("Título")}
                  <input
                    autoFocus
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={tr("O que vamos construir?")}
                  />
                </label>
                <label>
                  {tr("Agente")}
                  <AgentSelect value={newAgent} onChange={setNewAgent} />
                </label>
                <Switch
                  checked={!!projectId && worktree}
                  disabled={
                    !snapshot?.projects.find((p) => p.id === projectId)?.git
                  }
                  onChange={setWorktree}
                >
                  {tr("Criar worktree isolada")}
                </Switch>
                <p className="help">
                  {!projectId
                    ? tr(
                        "A conversa usará uma pasta própria do Codebit, sem vínculo com projetos.",
                      )
                    : snapshot?.projects.find((p) => p.id === projectId)
                          ?.deliveries
                      ? tr(
                          "A tarefa trabalha numa pasta própria e temporária. A pasta do projeto recebe só os arquivos finais, como entregas.",
                        )
                      : worktree
                      ? tr(
                          "A worktree parte do commit atual. Alterações ainda não commitadas ficam na pasta original.",
                        )
                      : tr(
                          "A tarefa trabalhará diretamente na pasta original do projeto.",
                        )}
                </p>
              </>
            )}
            {modal === "rename" && (
              <label>
                {tr("Título")}
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  autoFocus
                />
              </label>
            )}
            {modal === "model" && (
              <>
                <label>
                  {tr("Identificador do modelo")}
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    required
                    autoFocus
                    placeholder={tr("Identificador aceito pelo CLI")}
                  />
                </label>
                <p className="help">
                  {tr(
                    "A disponibilidade será verificada pelo agente na próxima execução. Para consultar o catálogo antes de executar, use Verificar acesso em Configurações.",
                  )}
                </p>
              </>
            )}
            {modal === "handoff" && (
              <>
                <p className="help">
                  {tr(
                    "A IA desta sessão revisa a conversa e prepara o prompt de transferência. Você pode editá-lo antes de criar a tarefa vinculada.",
                  )}
                </p>
                {handoffLoading && (
                  <p className="help handoff-progress" role="status">
                    <LoaderCircle size={16} className="spin" />
                    {tr("Revisando a conversa e preparando o prompt…")}
                  </p>
                )}
                {handoffError && (
                  <div className="error-card" role="alert">
                    <p>{handoffError}</p>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => handoffSource && void prepareHandoff(handoffSource)}
                    >
                      {tr("Tentar de novo")}
                    </button>
                  </div>
                )}
                <label>
                  {tr("Novo agente")}
                  <AgentSelect value={newAgent} onChange={setNewAgent} />
                </label>
                <label>
                  {tr("Prompt de transferência")}
                  <textarea
                    className="handoff-text"
                    value={summary}
                    disabled={handoffLoading}
                    required
                    maxLength={30000}
                    onChange={(e) => setSummary(e.target.value)}
                  />
                </label>
              </>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="quiet"
                onClick={closeModal}
              >
                {tr("Cancelar")}
              </button>
              <button
                className="primary"
                type="submit"
                disabled={modal === "handoff" && (handoffLoading || !summary.trim())}
              >
                {modal === "handoff"
                  ? tr("Criar tarefa vinculada")
                  : modal === "new"
                    ? tr("Criar tarefa")
                    : tr("Salvar")}
              </button>
            </div>
          </form>
        </div>
      )}
      <CloudConnectModal
        open={cloudModal}
        serverInfo={remoteInfo}
        onClose={() => setCloudModal(false)}
        onConnected={() => {
          void run(refresh);
        }}
      />
      <RemoteFolderModal
        open={remoteFolderModal}
        onClose={() => setRemoteFolderModal(false)}
        onSelect={(path) => void run(() => addRemoteProject(path))}
        onCreate={createRemoteProject}
      />
    </div>
  );
}
// Plan usage of the task's agent, read from its CLI.
function QuotaMeter({ info, run }: { info: AgentInfo; run: any }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const load = (refresh: boolean) => {
    setLoading(true);
    return api("agent.quota", { agent: info.id, refresh }).finally(() =>
      setLoading(false),
    );
  };
  useEffect(() => {
    if (info.selected) void load(false).catch(() => {});
  }, [info.id, !!info.selected]);
  const quota = info.quota;
  if (!info.selected && !quota && !info.quotaError) return null;
  const top = Math.max(0, ...(quota?.windows ?? []).map((w) => w.usedPercent));
  const level = top >= 90 ? "high" : top >= 70 ? "mid" : "";
  return (
    <>
      <span className="quota status-desktop-only">
        <button
          className={`quota-meter ${level}`}
          aria-expanded={open}
          title={tr("Uso do plano do agente")}
          onClick={() => setOpen(!open)}
        >
          <Gauge size={13} />
          {quota?.windows.length
            ? tr("Cota: {percent}% usada", { percent: Math.round(top) })
            : quota
              ? tr("Plano: {plan}", { plan: quota.plan ?? tr("sem dados") })
              : info.quotaError
                ? tr("Cota indisponível")
                : tr("Cota…")}
        </button>
      {open && (
        <div
          className="quota-popover"
          role="dialog"
          aria-label={tr("Cota do agente")}
        >
          <div className="quota-head">
            <strong>
              {agentNames[info.id]}
              {quota?.plan ? ` · ${quota.plan}` : ""}
            </strong>
            <button
              className="icon"
              title={tr("Atualizar")}
              aria-label={tr("Atualizar cota")}
              onClick={() => void run(() => load(true))}
            >
              <RefreshCw size={13} className={loading ? "spin" : undefined} />
            </button>
          </div>
          {quota?.windows.map((w) => (
            <div className="quota-window" key={w.label}>
              <span>{w.label}</span>
              <span className="meter">
                <span
                  className={
                    w.usedPercent >= 90
                      ? "high"
                      : w.usedPercent >= 70
                        ? "mid"
                        : ""
                  }
                  style={{ width: `${Math.min(100, w.usedPercent)}%` }}
                />
              </span>
              <small>
                {tr("{percent}% usado", {
                  percent: Math.round(w.usedPercent),
                })}
                {w.resetsAt
                  ? ` · ${tr("renova {date}", {
                      date: new Date(w.resetsAt * 1000).toLocaleString(
                        uiLocale(),
                        {
                          weekday: "short",
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        },
                      ),
                    })}`
                  : ""}
              </small>
            </div>
          ))}
          {quota?.note && <p className="help">{quota.note}</p>}
          {info.quotaError && <p className="help">{info.quotaError}</p>}
          {quota && (
            <small>
              {tr("Consultado às {time}", {
                time: new Date(quota.checkedAt).toLocaleTimeString(
                  uiLocale(),
                  { hour: "2-digit", minute: "2-digit" },
                ),
              })}
            </small>
          )}
        </div>
      )}
      </span>
      <span className="status-divider status-desktop-only" />
    </>
  );
}
function CommandPalette({
  agent,
  loading,
  error,
  trusted,
  matches,
  index,
  onHover,
  onChoose,
  onRefresh,
}: {
  agent: AgentId;
  loading: boolean;
  error?: string;
  trusted: boolean;
  matches: AgentCommand[];
  index: number;
  onHover: (index: number) => void;
  onChoose: (command: AgentCommand) => void;
  onRefresh: () => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(
    () => selected.current?.scrollIntoView({ block: "nearest" }),
    [index],
  );
  return (
    <div
      className="command-palette"
      role="listbox"
      aria-label={tr("Skills e comandos")}
    >
      <div className="command-palette-head">
        <span>
          {tr("Skills e comandos")} · {agentNames[agent]}
        </span>
        <button
          className="icon"
          title={tr("Atualizar lista")}
          aria-label={tr("Atualizar skills e comandos")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRefresh}
        >
          <RefreshCw size={13} className={loading ? "spin" : undefined} />
        </button>
      </div>
      {!trusted ? (
        <p className="help">
          {tr("Confie no projeto para listar as skills dele.")}
        </p>
      ) : loading ? (
        <p className="help">{tr("Consultando o CLI…")}</p>
      ) : error ? (
        <p className="help">{error}</p>
      ) : !matches.length ? (
        <p className="help">{tr("Nenhuma skill ou comando encontrado.")}</p>
      ) : (
        matches.map((c, i) => (
          <button
            key={c.kind + c.name}
            ref={i === index ? selected : undefined}
            role="option"
            aria-selected={i === index}
            className={`command-item ${i === index ? "selected" : ""}`}
            // Keep focus in the message field while choosing.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(i)}
            onClick={() => onChoose(c)}
          >
            <strong>
              {codexCli(agent) ? "$" : "/"}
              {c.name}
            </strong>
            {c.hint && <code>{c.hint}</code>}
            <span className="badge">
              {c.kind === "skill" ? "skill" : tr("comando")}
            </span>
            <small>{c.description}</small>
          </button>
        ))
      )}
    </div>
  );
}
// Chat rows re-render only when their own content changes, so typing in a
// long conversation does not re-render every message.
const EntryView = memo(
  function EntryView({
    entry: e,
    live,
    agent,
    taskId,
    artifact,
    run,
    onImage,
    onImageLoad,
    onOpenImage,
    onOpenPath,
    onShowPlan,
    onOpenBrowser,
    who,
    toText,
  }: {
    entry: Entry;
    // A thought still arriving.
    live?: boolean;
    // The member of a former team or specialist who wrote it, by handle.
    who?: string;
    // Who a message of the user went to, in a former team conversation.
    toText?: string;
    agent: AgentId;
    taskId: string;
    artifact?: Artifact;
    run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
    onImage: (action: "open" | "edit", artifactId: string) => void;
    onImageLoad: () => void;
    // Opens an image file mentioned in the chat in the side panel.
    onOpenImage: (path: string) => void;
    // Opens any path the chat mentions where it belongs.
    onOpenPath: (path: string) => Promise<void>;
    onShowPlan: () => void;
    onOpenBrowser?: () => void;
  }) {
    useLanguage();
    return (
      <div className={`entry entry-${e.kind}`} id={`entry-${e.id}`}>
        {["user", "assistant"].includes(e.kind) && (
          <>
            <div
              className={`avatar ${e.kind === "assistant" ? `agent-avatar ${e.agent ?? agent}` : ""}`}
            >
              {e.kind === "user" ? (
                tr("Você")[0]
              ) : (e.agent ?? agent) === "codex" ? (
                <Code2 size={18} />
              ) : (
                agentNames[e.agent ?? agent][0]
              )}
            </div>
            <div className="entry-body">
              <div className="entry-meta">
                <strong>
                  {e.kind === "user" ? tr("Você") : agentNames[e.agent ?? agent]}
                </strong>
                {who && <MemberBadge handle={who} />}
                {toText && <span className="entry-to">{toText}</span>}
                <time>
                  {new Date(e.createdAt).toLocaleTimeString(uiLocale(), {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <div className="markdown">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkFilePaths]}
                  urlTransform={markdownUrl}
                  components={{
                    a: ({ href, children }) => (
                      <MarkdownLink
                        href={href}
                        base={{ id: taskId }}
                        run={run}
                        onOpenPath={onOpenPath}
                      >
                        {children}
                      </MarkdownLink>
                    ),
                    // Local images show in the chat through Codebit.
                    img: ({ src, alt }) => {
                      const path =
                        typeof src === "string" ? linkedImage(src) : undefined;
                      return path ? (
                        <img
                          className="chat-image"
                          src={fileUrl(taskId, path)}
                          alt={alt ?? ""}
                          title={tr("Abrir imagem no Codebit")}
                          onClick={() => onOpenImage(path)}
                        />
                      ) : (
                        <img src={src} alt={alt ?? ""} />
                      );
                    },
                  }}
                >
                  {e.text || "…"}
                </ReactMarkdown>
              </div>
              {e.attachments?.map((a) =>
                isImagePath(a) ? (
                  <a
                    key={a}
                    href="#"
                    className="attachment"
                    title={tr("Abrir imagem no Codebit")}
                    onClick={(ev) => {
                      ev.preventDefault();
                      onOpenImage(a);
                    }}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      void run(() => linkMenu({ id: taskId }, a, true));
                    }}
                  >
                    <ImageIcon size={12} />
                    {fileName(a)}
                  </a>
                ) : isMarkdownPath(a) ? (
                  <a
                    key={a}
                    href="#"
                    className="attachment"
                    title={tr("Abrir no Codebit")}
                    onClick={(ev) => {
                      ev.preventDefault();
                      void run(() => onOpenPath(a));
                    }}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      void run(() => linkMenu({ id: taskId }, a, true));
                    }}
                  >
                    <FileText size={12} />
                    {fileName(a)}
                  </a>
                ) : (
                  <span key={a} className="attachment">
                    <Paperclip size={12} />
                    {fileName(a)}
                  </span>
                ),
              )}
            </div>
          </>
        )}
        {e.kind === "thought" && <ThoughtView text={e.text} live={!!live} />}
        {e.kind === "activity" && (
          <>
            <ActivityIcon text={e.text} ok={e.ok} />
            <span>
              {who && <MemberBadge handle={who} />}
              <LinkedText
                text={e.text}
                onOpen={(path) => void run(() => onOpenPath(path))}
                onMenu={(path) =>
                  void run(() => linkMenu({ id: taskId }, path, true))
                }
              />
            </span>
          </>
        )}
        {e.kind === "warning" && (
          <div className="warning-card" role="status">
            <TriangleAlert size={18} />
            <div>
              <strong>{e.title ?? tr("Conflito com outra conversa")}</strong>
              <p>
                {renderInlineCode(
                  e.text.charAt(0).toUpperCase() + e.text.slice(1),
                )}
              </p>
            </div>
          </div>
        )}
        {e.kind === "error" && (
          <div className="error-card">
            <CircleAlert size={18} />
            <div>
              <strong>{errorTitle(e.text)}</strong>
              <p>{e.text}</p>
            </div>
          </div>
        )}
        {e.kind === "request" && e.request && (
          <RequestCard
            entry={e}
            taskId={taskId}
            run={run}
            onShowPlan={onShowPlan}
            onOpenBrowser={onOpenBrowser}
          />
        )}
        {e.kind === "image" &&
          (() => {
            const a = artifact;
            return a ? (
              <div className="image-message">
                <img
                  src={artifactUrl(a.id)}
                  alt={a.prompt}
                  // Images grow the chat after the first scroll.
                  onLoad={onImageLoad}
                  onClick={() => onImage("open", a.id)}
                />
                <div className="image-caption">
                  <div>
                    <strong>imagem-{a.id.slice(0, 8)}.png</strong>
                    <span>
                      {imageProviderNames[a.provider]} · {a.model}
                    </span>
                  </div>
                  <button
                    className="quiet compact"
                    onClick={() => onImage("edit", a.id)}
                  >
                    <Pencil size={13} />
                    {tr("Editar")}
                  </button>
                  <button
                    className="quiet compact"
                    onClick={() =>
                      void run(() => api("images.export", { id: a.id }))
                    }
                  >
                    <Download size={13} />
                    {tr("Exportar")}
                  </button>
                </div>
              </div>
            ) : null;
          })()}
      </div>
    );
  },
  (a, b) =>
    a.entry.id === b.entry.id &&
    a.entry.text === b.entry.text &&
    a.live === b.live &&
    a.entry.resolved === b.entry.resolved &&
    a.entry.ok === b.entry.ok &&
    a.entry.agent === b.entry.agent &&
    a.agent === b.agent &&
    a.taskId === b.taskId &&
    a.artifact?.id === b.artifact?.id &&
    a.who === b.who &&
    a.toText === b.toText,
);
// Keep typing independent of history length: memoizing individual rows still
// creates and compares thousands of elements on every composer keystroke.
const EntryList = memo(function EntryList({
  entries,
  artifacts,
  liveId,
  ...props
}: Omit<
  ComponentProps<typeof EntryView>,
  "entry" | "artifact" | "live" | "who" | "toText"
> & {
  entries: Entry[];
  artifacts: Artifact[];
  liveId?: string;
}) {
  const byId = useMemo(
    () => new Map(artifacts.map((artifact) => [artifact.id, artifact])),
    [artifacts],
  );
  // Containment per row still makes Chromium visit thousands of boxes on
  // layout. Group them so offscreen layout can skip whole sections at once.
  // The last two batches, at least 100 rows, are always drawn: opening a
  // chat scrolls to its end before Chromium measures new batches, and an
  // estimated height there left the view in the middle of the last one.
  const recent = Math.floor((entries.length - 1) / 100) * 100 - 100;
  const batches: ReactNode[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    const batch = entries.slice(i, i + 100);
    batches.push(
      <div
        className={`entry-batch ${i >= recent ? "recent" : ""}`}
        key={batch[0].id}
        style={{ containIntrinsicBlockSize: `auto ${batch.length * 80}px` }}
      >
        {batch.map((entry) => (
          <EntryView
            key={entry.id}
            {...props}
            entry={entry}
            artifact={entry.artifactId ? byId.get(entry.artifactId) : undefined}
            live={entry.kind === "thought" && entry.id === liveId}
            who={entry.member}
            toText={
              entry.kind === "user" && entry.to?.length
                ? entry.to.includes("*")
                  ? tr("para todos")
                  : `→ ${entry.to.map((id) => "@" + id).join(" ")}`
                : undefined
            }
          />
        ))}
      </div>,
    );
  }
  return batches;
});
// What the agent thought between actions: open while it arrives, then one
// line that opens with a click.
function ThoughtView({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState<boolean>();
  const shown = open ?? live;
  const first = text
    .trim()
    .split("\n")[0]
    .replace(/[*_`#]/g, "")
    .trim();
  return (
    <div className="thought">
      <button
        className="thought-head"
        aria-expanded={shown}
        onClick={() => setOpen(!shown)}
      >
        <Brain size={13} aria-hidden />
        <strong>{live ? tr("Pensando…") : tr("Pensamento")}</strong>
        {!shown && <span className="thought-preview">{first}</span>}
        {shown ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {shown && (
        <div className="thought-text markdown">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              // Plain text: a thought is no place to follow links from.
              a: ({ children }) => <>{children}</>,
              img: () => null,
            }}
          >
            {text}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
}
// A known cause as the error card title; otherwise a general one.
function errorTitle(text: string) {
  if (/cota|quota|rate limit|usage limit|limite de uso/i.test(text))
    return tr("Limite de uso atingido");
  if (/ENOTFOUND|resolve host|ECONNREFUSED|ECONNRESET|sem conexão/i.test(text))
    return tr("Falha de rede");
  if (/tempo esgotado|timed out|timeout/i.test(text))
    return tr("Tempo esgotado");
  if (/CLI não encontrado|ENOENT|not recognized/i.test(text))
    return tr("CLI não encontrado");
  if (/not logged|unauthori[sz]ed|login necessário/i.test(text))
    return tr("Login necessário");
  return tr("A execução precisa de atenção");
}
function AgentSelect({
  value,
  onChange,
}: {
  value: AgentId;
  onChange: (agent: AgentId) => void;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as AgentId)}>
      {agentIds.map((id) => (
        <option key={id} value={id}>
          {agentNames[id]}
        </option>
      ))}
    </select>
  );
}
// Messages waiting to be sent after the current response.
function QueuePanel({
  task,
  run,
  notify,
}: {
  task: Task;
  run: any;
  notify: (message: string) => void;
}) {
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [dragged, setDragged] = useState("");
  const queue = task.queue ?? [];
  if (!queue.length) return null;
  const items = queue.map(({ id, text }) => ({ id, text }));
  const save = (next: typeof items) =>
    run(() => api("task.queue", { id: task.id, items: next }));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    void save(next);
  };
  return (
    <div
      className="queue-panel"
      role="list"
      aria-label={tr("Fila de mensagens")}
    >
      <div className="queue-head">
        <ListOrdered size={14} />
        <strong>
          {tr("Fila")} · {queue.length}
        </strong>
        <small>{tr("Enviadas em ordem quando o agente terminar.")}</small>
      </div>
      {queue.map((q, i) => (
        <div
          key={q.id}
          role="listitem"
          className={`queue-item ${dragged === q.id ? "dragging" : ""}`}
          draggable={editing?.id !== q.id}
          onDragStart={() => setDragged(q.id)}
          onDragEnd={() => setDragged("")}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            move(
              items.findIndex((x) => x.id === dragged),
              i,
            );
            setDragged("");
          }}
        >
          <span className="queue-index">{i + 1}</span>
          {editing?.id === q.id ? (
            <textarea
              aria-label={tr("Editar mensagem da fila")}
              autoFocus
              rows={2}
              value={editing.text}
              onChange={(e) => setEditing({ ...editing, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(undefined);
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void save(
                    items.map((x) =>
                      x.id === q.id ? { ...x, text: editing.text } : x,
                    ),
                  ).then(() => setEditing(undefined));
                }
              }}
            />
          ) : (
            <p title={q.text}>
              {q.text || tr("Somente anexos")}
              {q.attachments.length > 0 && (
                <span className="queue-attachments">
                  <Paperclip size={11} />
                  {q.attachments.length}
                </span>
              )}
            </p>
          )}
          <div className="queue-actions">
            <button
              className="icon"
              title={tr("Enviar agora")}
              aria-label={tr("Enviar agora")}
              onClick={() =>
                void run(async () => {
                  const result = await api<string>("task.sendQueued", {
                    id: task.id,
                    itemId: q.id,
                  });
                  if (result === "next")
                    notify(
                      tr(
                        "{agent} responde uma mensagem por vez. Ela será enviada assim que a resposta atual terminar.",
                        { agent: agentNames[task.agent] },
                      ),
                    );
                })
              }
            >
              <ArrowUp size={14} />
            </button>
            <button
              className="icon"
              title={tr("Mover para cima")}
              aria-label={tr("Mover para cima")}
              disabled={i === 0}
              onClick={() => move(i, i - 1)}
            >
              <ChevronUp size={14} />
            </button>
            <button
              className="icon"
              title={tr("Mover para baixo")}
              aria-label={tr("Mover para baixo")}
              disabled={i === queue.length - 1}
              onClick={() => move(i, i + 1)}
            >
              <ChevronDown size={14} />
            </button>
            <button
              className="icon"
              title={tr("Editar")}
              aria-label={tr("Editar")}
              onClick={() => setEditing({ id: q.id, text: q.text })}
            >
              <Pencil size={13} />
            </button>
            <button
              className="icon"
              title={tr("Remover da fila")}
              aria-label={tr("Remover da fila")}
              onClick={() => void save(items.filter((x) => x.id !== q.id))}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
// How long ago, short enough for the sidebar.
function ago(iso: string) {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return tr("agora");
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days < 30
    ? `${days} d`
    : new Date(iso).toLocaleDateString(uiLocale(), {
        day: "2-digit",
        month: "short",
      });
}
function TaskTree({
  tasks,
  search,
  selectedId,
  withDraft,
  isOpen,
  toggleSection,
  onSelect,
  onAction,
}: {
  tasks: Task[];
  search: string;
  selectedId: string;
  withDraft: Set<string>;
  isOpen: (key: string) => boolean;
  toggleSection: (key: string) => void;
  onSelect: (id: string) => void;
  onAction: (task: Task, action?: string) => void;
}) {
  const q = search.trim().toLowerCase();
  const visibleIds = new Set(tasks.map((t) => t.id));
  const childrenByParent = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const t of tasks) {
    if (t.orchestratorParentId && visibleIds.has(t.orchestratorParentId)) {
      const list = childrenByParent.get(t.orchestratorParentId) ?? [];
      list.push(t);
      childrenByParent.set(t.orchestratorParentId, list);
    } else {
      roots.push(t);
    }
  }
  const matches = (t: Task) =>
    !q ||
    t.title.toLowerCase().includes(q) ||
    (t.orchestratorRole?.toLowerCase().includes(q) ?? false);

  return (
    <>
      {roots.map((root) => {
        const allChildren = childrenByParent.get(root.id) ?? [];
        const shownChildren = q
          ? matches(root)
            ? allChildren
            : allChildren.filter(matches)
          : allChildren;
        if (q && !matches(root) && shownChildren.length === 0) return null;
        const hasChildSelected = allChildren.some((c) => c.id === selectedId);
        const expanded =
          allChildren.length > 0 &&
          (!!q || hasChildSelected || isOpen(`orch:${root.id}`));
        const activeChildCount = allChildren.filter(
          (c) =>
            ["running", "waiting", "queued"].includes(c.status) ||
            !!c.background,
        ).length;
        const waitingChild = allChildren.some((c) => c.status === "waiting");
        return (
          <div className="task-group" key={root.id}>
            <TaskItem
              task={root}
              selected={root.id === selectedId}
              draft={withDraft.has(root.id)}
              hasChildren={allChildren.length > 0}
              expanded={expanded}
              childCount={allChildren.length}
              activeChildCount={activeChildCount}
              waitingChild={waitingChild}
              onToggleChildren={() => toggleSection(`orch:${root.id}`)}
              onSelect={() => onSelect(root.id)}
              onAction={onAction}
            />
            {expanded && shownChildren.length > 0 && (
              <div className="task-children" role="group">
                {shownChildren.map((child) => (
                  <TaskItem
                    key={child.id}
                    task={child}
                    child
                    selected={child.id === selectedId}
                    draft={withDraft.has(child.id)}
                    onSelect={() => onSelect(child.id)}
                    onAction={onAction}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
function TaskItem({
  task,
  selected,
  draft,
  child,
  hasChildren,
  expanded,
  childCount = 0,
  activeChildCount = 0,
  waitingChild = false,
  onToggleChildren,
  onSelect,
  onAction,
}: {
  task: Task;
  selected: boolean;
  // A message written and not sent yet.
  draft?: boolean;
  child?: boolean;
  hasChildren?: boolean;
  expanded?: boolean;
  childCount?: number;
  activeChildCount?: number;
  waitingChild?: boolean;
  onToggleChildren?: () => void;
  onSelect: () => void;
  onAction: (task: Task, action?: string) => void;
}) {
  const busy = ["running", "waiting", "queued"].includes(task.status);
  const flagged = busy || ["failed", "interrupted"].includes(task.status);
  const locked = busy || !!task.background;
  return (
    <div
      className={`task-row ${child ? "task-row-child" : ""}`}
      onContextMenu={(e) => {
        e.preventDefault();
        void api<string | undefined>("task.menu", { id: task.id }).then(
          (action) => onAction(task, action),
        );
      }}
    >
      {hasChildren && onToggleChildren && (
        <button
          type="button"
          className="task-branch-toggle"
          aria-expanded={expanded}
          title={expanded ? tr("Recolher sub-sessões") : tr("Expandir sub-sessões")}
          aria-label={
            expanded ? tr("Recolher sub-sessões") : tr("Expandir sub-sessões")
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleChildren();
          }}
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      )}
      <button
        className={`task-item ${selected ? "selected" : ""} ${child ? "task-item-child" : ""} ${hasChildren ? "has-children" : ""}`}
        title={`${task.title}${task.orchestratorRole ? ` (${task.orchestratorRole})` : ""} · ${agentNames[task.agent]} · ${tr(statusNames[task.status])}`}
        onClick={onSelect}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(taskMime, task.id);
          e.dataTransfer.effectAllowed = "copy";
        }}
      >
        <AgentMark agent={task.agent} />
        <span className="task-title">{task.title}</span>
        {task.orchestrator && (
          <span
            className={`task-orch-pill ${activeChildCount > 0 ? "active" : ""} ${waitingChild ? "waiting" : ""}`}
            title={
              childCount > 0
                ? tr("Orquestrador · {count} sub-sessões", { count: childCount })
                : tr("Modo Orquestrador")
            }
          >
            <Network size={10} aria-hidden />
            {childCount > 0 && <span>{childCount}</span>}
          </span>
        )}
        {draft && (
          <span className="task-draft" title={tr("Mensagem não enviada")}>
            <Pencil size={11} aria-hidden />
          </span>
        )}
        {flagged ? (
          <span
            className={`status-dot ${task.status === "waiting" ? "amber" : task.status === "failed" ? "red" : task.status === "interrupted" ? "muted-dot" : "pulse"}`}
            aria-hidden
          />
        ) : !expanded && activeChildCount > 0 ? (
          <span
            className={`status-dot ${waitingChild ? "amber" : "pulse"}`}
            title={tr("{count} sub-sessões ativas", { count: activeChildCount })}
            aria-hidden
          />
        ) : (
          <time className="task-time" aria-hidden>
            {ago(task.updatedAt)}
          </time>
        )}
      </button>
      {!locked && (
        <span className="task-actions">
          <button
            className="icon"
            title={task.archived ? tr("Restaurar") : tr("Arquivar")}
            aria-label={task.archived ? tr("Restaurar") : tr("Arquivar")}
            onClick={() => onAction(task, "archive")}
          >
            {task.archived ? (
              <ArchiveRestore size={14} />
            ) : (
              <Archive size={14} />
            )}
          </button>
          <button
            className="icon danger-icon"
            title={tr("Excluir")}
            aria-label={tr("Excluir")}
            onClick={() => onAction(task, "delete")}
          >
            <Trash2 size={14} />
          </button>
        </span>
      )}
    </div>
  );
}
