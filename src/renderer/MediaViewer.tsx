import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Box,
  ChevronLeft,
  ChevronRight,
  Contrast,
  Download,
  ExternalLink,
  Film,
  Folder,
  FolderOpen,
  FolderSearch,
  Grid2x2,
  Grid3x3,
  LoaderCircle,
  Maximize,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCw,
  SkipBack,
  SkipForward,
  Sun,
  Upload,
  X,
} from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { MediaDirListing, MediaDocument } from "../shared/types";
import {
  api,
  fileDir,
  fileName,
  isRemoteConnected,
  mediaAssetUrl,
} from "./api";
import { formatBytes } from "./ImageViewer";
import { isMediaPath } from "./mentions";
import { tr, useLanguage } from "./i18n";

type StageTheme = "dark" | "neutral" | "light";
const THEME_CYCLE: StageTheme[] = ["dark", "neutral", "light"];
const THEME_BG_HEX: Record<StageTheme, number> = {
  dark: 0x0d1115,
  neutral: 0x262c33,
  light: 0xe6eaef,
};

interface ModelStats {
  triangles: number;
  vertices: number;
  meshes: number;
  materials: number;
  animations: string[];
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function Model3DStage({
  src,
  docPath,
  autoRotate,
  wireframe,
  showGrid,
  theme,
  resetTick,
  animIndex,
  animPlaying,
  onStats,
}: {
  src: string;
  docPath: string;
  autoRotate: boolean;
  wireframe: boolean;
  showGrid: boolean;
  theme: StageTheme;
  resetTick: number;
  animIndex: number;
  animPlaying: boolean;
  onStats: (stats?: ModelStats) => void;
}) {
  useLanguage();
  const hostRef = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState<number | null>(0);
  const [loadError, setLoadError] = useState("");

  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const modelRootRef = useRef<THREE.Object3D | null>(null);
  const defaultCamRef = useRef<{
    pos: THREE.Vector3;
    target: THREE.Vector3;
  } | null>(null);
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const clipsRef = useRef<THREE.AnimationClip[]>([]);
  const activeActionRef = useRef<THREE.AnimationAction | null>(null);
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const animPlayingRef = useRef(animPlaying);
  animPlayingRef.current = animPlaying;

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    setProgress(0);
    setLoadError("");
    onStats(undefined);

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 240);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(THEME_BG_HEX[theme]);
    sceneRef.current = scene;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 2000);
    camera.position.set(2.2, 1.6, 2.8);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotate = autoRotateRef.current;
    controls.autoRotateSpeed = 2.0;
    controlsRef.current = controls;

    // Subtle studio lighting complementing RoomEnvironment IBL
    const hemi = new THREE.HemisphereLight(0xffffff, 0x334155, 0.45);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(4, 7, 5);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x9bb8ff, 0.45);
    fillLight.position.set(-5, 3, -4);
    scene.add(fillLight);

    const grid = new THREE.GridHelper(6, 24, 0x3d4f5c, 0x222c34);
    grid.visible = showGrid;
    scene.add(grid);
    gridRef.current = grid;

    let disposed = false;
    const manager = new THREE.LoadingManager();
    const baseDir = fileDir(docPath);
    manager.setURLModifier((url) => {
      if (
        !url ||
        url === src ||
        /^(?:https?|blob|data|codebit):/i.test(url)
      ) {
        return url;
      }
      if (!baseDir) return url;
      return mediaAssetUrl(decodeURIComponent(url), undefined, {
        base: baseDir,
      });
    });

    const loader = new GLTFLoader(manager);
    loader.load(
      src,
      (gltf) => {
        if (disposed) return;
        const root = gltf.scene || gltf.scenes[0];
        if (!root) {
          setLoadError(tr("Não foi possível carregar o modelo 3D."));
          setProgress(null);
          return;
        }

        // Normalize position so model sits centered on the ground grid (y >= 0)
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        const scale = maxDim > 0 ? 2.0 / maxDim : 1;
        root.scale.setScalar(scale);

        const scaledBox = new THREE.Box3().setFromObject(root);
        const scaledCenter = new THREE.Vector3();
        const scaledSize = new THREE.Vector3();
        scaledBox.getCenter(scaledCenter);
        scaledBox.getSize(scaledSize);

        root.position.x -= scaledCenter.x;
        root.position.z -= scaledCenter.z;
        root.position.y -= scaledBox.min.y;

        scene.add(root);
        modelRootRef.current = root;

        // Gather triangle / vertex / mesh / material stats
        let triangles = 0;
        let vertices = 0;
        let meshes = 0;
        const matSet = new Set<THREE.Material>();
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          meshes++;
          const geom = mesh.geometry;
          if (geom) {
            const posAttr = geom.getAttribute("position");
            if (posAttr) vertices += posAttr.count;
            if (geom.index) {
              triangles += Math.floor(geom.index.count / 3);
            } else if (posAttr) {
              triangles += Math.floor(posAttr.count / 3);
            }
          }
          const mats = Array.isArray(mesh.material)
            ? mesh.material
            : mesh.material
              ? [mesh.material]
              : [];
          for (const m of mats) {
            matSet.add(m);
            if ("wireframe" in m) {
              (m as THREE.MeshStandardMaterial).wireframe = wireframe;
            }
          }
        });

        // Frame camera smoothly around normalized model
        const target = new THREE.Vector3(0, scaledSize.y * 0.48, 0);
        const radius = Math.max(
          scaledSize.length() * 0.5,
          0.6,
        );
        const fovRad = (camera.fov * Math.PI) / 180;
        const dist = (radius / Math.sin(fovRad / 2)) * 1.15;
        const camPos = new THREE.Vector3(
          dist * 0.62,
          target.y + dist * 0.36,
          dist * 0.78,
        );
        camera.near = Math.max(dist / 500, 0.005);
        camera.far = Math.max(dist * 50, 200);
        camera.updateProjectionMatrix();
        camera.position.copy(camPos);
        controls.target.copy(target);
        controls.update();
        defaultCamRef.current = {
          pos: camPos.clone(),
          target: target.clone(),
        };

        // Optional embedded GLTF animations
        clipsRef.current = gltf.animations || [];
        if (clipsRef.current.length > 0) {
          const mixer = new THREE.AnimationMixer(root);
          mixerRef.current = mixer;
          const action = mixer.clipAction(clipsRef.current[0]);
          action.play();
          activeActionRef.current = action;
        }

        onStats({
          triangles,
          vertices,
          meshes,
          materials: matSet.size,
          animations: clipsRef.current.map(
            (c, i) => c.name || `Clip ${i + 1}`,
          ),
        });
        setProgress(null);
      },
      (xhr) => {
        if (disposed) return;
        if (xhr.lengthComputable && xhr.total > 0) {
          setProgress(Math.min(99, Math.round((xhr.loaded / xhr.total) * 100)));
        }
      },
      (err) => {
        if (disposed) return;
        setProgress(null);
        setLoadError(
          (err as Error)?.message || tr("Não foi possível carregar o modelo 3D."),
        );
      },
    );

    const clock = new THREE.Clock();
    let rafId = 0;
    const animate = () => {
      if (disposed) return;
      rafId = window.requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.1);
      if (mixerRef.current && animPlayingRef.current) {
        mixerRef.current.update(dt);
      }
      controls.autoRotate = autoRotateRef.current;
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (disposed || !container) return;
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      mixerRef.current?.stopAllAction();
      mixerRef.current = null;
      activeActionRef.current = null;
      clipsRef.current = [];
      if (modelRootRef.current) {
        modelRootRef.current.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material)
            ? mesh.material
            : mesh.material
              ? [mesh.material]
              : [];
          for (const mat of mats) {
            for (const val of Object.values(mat)) {
              if (val && typeof val === "object" && "isTexture" in val) {
                (val as THREE.Texture).dispose();
              }
            }
            mat.dispose();
          }
        });
        modelRootRef.current = null;
      }
      grid.geometry.dispose();
      (grid.material as THREE.Material).dispose();
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
      sceneRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
      gridRef.current = null;
      defaultCamRef.current = null;
    };
  }, [src, docPath]);

  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.background = new THREE.Color(THEME_BG_HEX[theme]);
    }
  }, [theme]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = showGrid;
  }, [showGrid]);

  useEffect(() => {
    if (!modelRootRef.current) return;
    modelRootRef.current.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material)
        ? mesh.material
        : mesh.material
          ? [mesh.material]
          : [];
      for (const m of mats) {
        if ("wireframe" in m) {
          (m as THREE.MeshStandardMaterial).wireframe = wireframe;
        }
      }
    });
  }, [wireframe]);

  useEffect(() => {
    if (resetTick === 0) return;
    if (cameraRef.current && controlsRef.current && defaultCamRef.current) {
      cameraRef.current.position.copy(defaultCamRef.current.pos);
      controlsRef.current.target.copy(defaultCamRef.current.target);
      controlsRef.current.update();
    }
  }, [resetTick]);

  useEffect(() => {
    const mixer = mixerRef.current;
    const clip = clipsRef.current[animIndex];
    if (!mixer || !clip) return;
    activeActionRef.current?.stop();
    const action = mixer.clipAction(clip);
    action.reset().play();
    activeActionRef.current = action;
  }, [animIndex]);

  return (
    <div className="mv-3d-wrap">
      <div ref={hostRef} className="mv-3d-canvas" />
      {progress !== null && !loadError && (
        <div className="mv-overlay" role="status">
          <LoaderCircle size={22} className="spin" />
          <span>
            {progress > 0
              ? tr("Carregando modelo 3D… {percent}%", { percent: progress })
              : tr("Carregando modelo 3D…")}
          </span>
        </div>
      )}
      {loadError && (
        <div className="mv-overlay mv-error">
          <Box size={32} />
          <p>{tr("Não foi possível carregar o modelo 3D.")}</p>
          <small>{loadError}</small>
        </div>
      )}
    </div>
  );
}

export function MediaViewerModal({
  doc,
  loading,
  pickerOpen,
  taskId,
  run,
  onOpenPath,
  onOpenLocalFile,
  onRefresh,
  onTogglePicker,
  onClose,
}: {
  doc?: MediaDocument;
  loading?: boolean;
  pickerOpen: boolean;
  taskId?: string;
  run: any;
  onOpenPath: (path: string) => Promise<void>;
  onOpenLocalFile: (file: File) => void;
  onRefresh: () => Promise<void>;
  onTogglePicker: (open: boolean) => void;
  onClose: () => void;
}) {
  useLanguage();
  // 3D state
  const [autoRotate, setAutoRotate] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [theme, setTheme] = useState<StageTheme>("dark");
  const [resetTick, setResetTick] = useState(0);
  const [modelStats, setModelStats] = useState<ModelStats>();
  const [animIndex, setAnimIndex] = useState(0);
  const [animPlaying, setAnimPlaying] = useState(true);

  // Video state
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoMeta, setVideoMeta] = useState<{
    w: number;
    h: number;
    duration: number;
  }>();
  const [videoBroken, setVideoBroken] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);

  // Picker / VM browser state
  const [listing, setListing] = useState<MediaDirListing>();
  const [dirInput, setDirInput] = useState("");
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  const siblings = doc?.siblings ?? [];
  const index = doc?.index ?? 0;
  const hasPrev = !pickerOpen && siblings.length > 1 && index > 0;
  const hasNext =
    !pickerOpen && siblings.length > 1 && index < siblings.length - 1;
  const remote = isRemoteConnected();

  useEffect(() => {
    setModelStats(undefined);
    setAnimIndex(0);
    setAnimPlaying(true);
    setVideoMeta(undefined);
    setVideoBroken(false);
  }, [doc?.path, doc?.mtimeMs, doc?.objectUrl]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, doc?.path]);

  async function loadListing(targetDir?: string) {
    setListBusy(true);
    setListError("");
    try {
      const data = await api<MediaDirListing>("media.list", {
        path: targetDir,
        taskId,
      });
      setListing(data);
      setDirInput(data.path);
    } catch (e) {
      setListError((e as Error).message);
    } finally {
      setListBusy(false);
    }
  }

  useEffect(() => {
    if (!pickerOpen) return;
    const initialDir =
      doc && !doc.objectUrl ? fileDir(doc.path) || undefined : undefined;
    void loadListing(initialDir);
  }, [pickerOpen, taskId]);

  function stepSibling(delta: number) {
    if (!doc || siblings.length <= 1) return;
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= siblings.length) return;
    void run(() => onOpenPath(siblings[nextIdx]));
  }

  function stepVideoFrame(delta: -1 | 1) {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    const step = 1 / 30;
    v.currentTime = Math.max(
      0,
      Math.min(v.duration || 0, v.currentTime + delta * step),
    );
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        e.preventDefault();
        if (pickerOpen && doc) onTogglePicker(false);
        else onClose();
        return;
      }
      if (inInput || pickerOpen) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepSibling(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepSibling(1);
      } else if (doc?.kind === "model3d" && (e.key === "r" || e.key === "R")) {
        e.preventDefault();
        setResetTick((t) => t + 1);
      } else if (doc?.kind === "video") {
        if (e.key === " ") {
          e.preventDefault();
          const v = videoRef.current;
          if (v) {
            if (v.paused) void v.play().catch(() => {});
            else v.pause();
          }
        } else if (e.key === ",") {
          e.preventDefault();
          stepVideoFrame(-1);
        } else if (e.key === ".") {
          e.preventDefault();
          stepVideoFrame(1);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc?.path, doc?.kind, index, siblings.length, pickerOpen, onClose]);

  async function doRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleAddressSubmit(e: React.FormEvent) {
    e.preventDefault();
    const raw = dirInput.trim();
    if (!raw) return;
    if (isMediaPath(raw)) {
      await run(async () => {
        await onOpenPath(raw);
        onTogglePicker(false);
      });
      return;
    }
    await loadListing(raw);
  }

  const mediaSrc = doc
    ? doc.objectUrl || mediaAssetUrl(doc.path, doc.mtimeMs)
    : "";
  const downloadSrc = doc
    ? doc.objectUrl || mediaAssetUrl(doc.path, doc.mtimeMs, { download: true })
    : "";
  const docBase = doc && !doc.objectUrl ? { cwd: fileDir(doc.path) || "." } : { cwd: "." };
  const themeIcon =
    theme === "dark" ? (
      <Moon size={14} />
    ) : theme === "neutral" ? (
      <Contrast size={14} />
    ) : (
      <Sun size={14} />
    );
  const themeLabel =
    theme === "dark"
      ? tr("Estúdio escuro")
      : theme === "neutral"
        ? tr("Fundo neutro")
        : tr("Fundo claro");

  const statsLabel = modelStats
    ? modelStats.meshes === 1
      ? tr("{tris} tris · {verts} verts · 1 malha", {
          tris: formatCompactCount(modelStats.triangles),
          verts: formatCompactCount(modelStats.vertices),
        })
      : tr("{tris} tris · {verts} verts · {meshes} malhas", {
          tris: formatCompactCount(modelStats.triangles),
          verts: formatCompactCount(modelStats.vertices),
          meshes: modelStats.meshes,
        })
    : "";

  return (
    <div
      className="modal-backdrop iv-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.mp4,.webm,.mov,.m4v,.mkv,.ogg,.ogv,video/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) {
            onOpenLocalFile(file);
            onTogglePicker(false);
          }
        }}
      />
      <div
        className="iv-modal mv-modal"
        role="dialog"
        aria-label={
          pickerOpen
            ? tr("Carregador de Vídeo e 3D")
            : doc?.name ?? tr("Visualizador de Vídeo e 3D")
        }
        onDragOver={(e) => {
          if ([...e.dataTransfer.types].includes("Files")) {
            e.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragActive(false);
        }}
        onDrop={(e) => {
          setDragActive(false);
          const files = [...(e.dataTransfer.files || [])];
          const hit = files.find((f) => isMediaPath(f.name));
          if (!hit) return;
          e.preventDefault();
          e.stopPropagation();
          onOpenLocalFile(hit);
          onTogglePicker(false);
        }}
      >
        <div className="iv-toolbar">
          {doc?.kind === "model3d" ? (
            <Box size={15} className="iv-file-icon" />
          ) : (
            <Film size={15} className="iv-file-icon" />
          )}
          <div className="iv-title-wrap">
            <div className="iv-title-line">
              <strong className="truncate" title={doc?.path}>
                {pickerOpen
                  ? tr("Carregador de Vídeo e 3D")
                  : doc?.name ?? tr("Visualizador de Vídeo e 3D")}
              </strong>
              {!pickerOpen && doc && (
                <span className="iv-meta">
                  {doc.kind === "model3d" && statsLabel ? `${statsLabel} · ` : ""}
                  {doc.kind === "video" && videoMeta
                    ? `${videoMeta.w} × ${videoMeta.h}${videoMeta.duration ? ` · ${formatDuration(videoMeta.duration)}` : ""} · `
                    : ""}
                  {formatBytes(doc.size)}
                  {siblings.length > 1
                    ? ` · ${index + 1}/${siblings.length}`
                    : ""}
                </span>
              )}
            </div>
            {!pickerOpen && doc && (
              <span className="iv-path truncate" title={doc.path}>
                {doc.path}
              </span>
            )}
          </div>

          {!pickerOpen && doc?.kind === "model3d" && (
            <div className="iv-controls" role="group">
              <button
                type="button"
                className={`icon ${autoRotate ? "mv-active" : ""}`}
                title={tr("Auto-girar")}
                aria-pressed={autoRotate}
                onClick={() => setAutoRotate((v) => !v)}
              >
                <RotateCw size={14} />
              </button>
              <button
                type="button"
                className={`icon ${wireframe ? "mv-active" : ""}`}
                title={tr("Wireframe")}
                aria-pressed={wireframe}
                onClick={() => setWireframe((v) => !v)}
              >
                <Grid3x3 size={14} />
              </button>
              <button
                type="button"
                className={`icon ${showGrid ? "mv-active" : ""}`}
                title={tr("Mostrar grade")}
                aria-pressed={showGrid}
                onClick={() => setShowGrid((v) => !v)}
              >
                <Grid2x2 size={14} />
              </button>
              <button
                type="button"
                className="icon"
                title={themeLabel}
                onClick={() =>
                  setTheme(
                    (cur) =>
                      THEME_CYCLE[
                        (THEME_CYCLE.indexOf(cur) + 1) % THEME_CYCLE.length
                      ],
                  )
                }
              >
                {themeIcon}
              </button>
              <button
                type="button"
                className="icon"
                title={tr("Resetar câmera (R)")}
                onClick={() => setResetTick((t) => t + 1)}
              >
                <Maximize size={13} />
              </button>
              {modelStats && modelStats.animations.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`icon ${animPlaying ? "mv-active" : ""}`}
                    title={
                      animPlaying
                        ? tr("Pausar animação")
                        : tr("Reproduzir animação")
                    }
                    onClick={() => setAnimPlaying((p) => !p)}
                  >
                    {animPlaying ? <Pause size={13} /> : <Play size={13} />}
                  </button>
                  {modelStats.animations.length > 1 && (
                    <select
                      className="mv-select"
                      value={animIndex}
                      onChange={(e) => setAnimIndex(Number(e.target.value))}
                    >
                      {modelStats.animations.map((name, i) => (
                        <option key={`${name}-${i}`} value={i}>
                          {name}
                        </option>
                      ))}
                    </select>
                  )}
                </>
              )}
            </div>
          )}

          {!pickerOpen && doc?.kind === "video" && (
            <div className="iv-controls" role="group">
              <button
                type="button"
                className="icon"
                title={tr("Quadro anterior (,)")}
                onClick={() => stepVideoFrame(-1)}
              >
                <SkipBack size={13} />
              </button>
              <button
                type="button"
                className="icon"
                title={tr("Próximo quadro (.)")}
                onClick={() => stepVideoFrame(1)}
              >
                <SkipForward size={13} />
              </button>
              <button
                type="button"
                className={`icon ${loop ? "mv-active" : ""}`}
                title={tr("Repetir vídeo (loop)")}
                aria-pressed={loop}
                onClick={() => setLoop((v) => !v)}
              >
                <Repeat size={13} />
              </button>
              <select
                className="mv-select"
                aria-label={tr("Velocidade de reprodução")}
                title={tr("Velocidade de reprodução")}
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
              >
                {[0.25, 0.5, 1, 1.25, 1.5, 2].map((r) => (
                  <option key={r} value={r}>
                    {r}×
                  </option>
                ))}
              </select>
            </div>
          )}

          {pickerOpen && doc ? (
            <button
              type="button"
              className="quiet compact"
              onClick={() => onTogglePicker(false)}
            >
              <ArrowLeft size={13} />
              {tr("Voltar ao visualizador")}
            </button>
          ) : (
            <button
              type="button"
              className="quiet compact"
              title={tr("Abrir outro vídeo ou modelo 3D")}
              onClick={() => onTogglePicker(true)}
            >
              <FolderSearch size={13} />
              {tr("Carregar")}
            </button>
          )}

          {!pickerOpen && doc && (
            <>
              {!doc.objectUrl && (
                <button
                  type="button"
                  className="icon"
                  title={tr("Recarregar arquivo de mídia")}
                  onClick={() => void run(doRefresh)}
                >
                  <RefreshCw
                    size={14}
                    className={refreshing ? "spin" : undefined}
                  />
                </button>
              )}
              <a
                className="icon mv-download-link"
                href={downloadSrc}
                download={doc.name}
                title={tr("Baixar cópia")}
                aria-label={tr("Baixar cópia")}
              >
                <Download size={14} />
              </a>
              {!remote && !doc.objectUrl && (
                <>
                  <button
                    type="button"
                    className="icon"
                    title={tr("Mostrar na pasta")}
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

        {pickerOpen ? (
          <div className={`mv-picker ${dragActive ? "drag-active" : ""}`}>
            <div className="mv-picker-head">
              <div className="mv-roots">
                {(listing?.roots ?? []).map((r) => (
                  <button
                    key={r.path}
                    type="button"
                    className={`studio-pill ${listing?.path === r.path ? "active" : ""}`}
                    onClick={() => void loadListing(r.path)}
                  >
                    <Folder size={12} />
                    {r.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="studio-pill ghost"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={12} />
                  {tr("Abrir arquivo do PC (.glb, .gltf, .mp4…)")}
                </button>
              </div>

              <form className="mv-path-bar" onSubmit={(e) => void handleAddressSubmit(e)}>
                <button
                  type="button"
                  className="quiet compact"
                  disabled={listBusy || !listing?.parent}
                  title={tr("Pasta anterior")}
                  onClick={() => listing?.parent && void loadListing(listing.parent)}
                >
                  <ArrowUp size={14} />
                </button>
                <input
                  value={dirInput}
                  onChange={(e) => setDirInput(e.target.value)}
                  placeholder={tr(
                    "Caminho de pasta ou arquivo (.glb, .mp4) na VM ou local…",
                  )}
                />
                <button
                  type="submit"
                  className="primary compact"
                  disabled={listBusy || !dirInput.trim()}
                >
                  {tr("Ir")}
                </button>
                <button
                  type="button"
                  className="icon"
                  disabled={listBusy}
                  title={tr("Atualizar")}
                  onClick={() => void loadListing(listing?.path)}
                >
                  <RefreshCw size={14} className={listBusy ? "spin" : undefined} />
                </button>
              </form>
              <p className="mv-drop-hint">
                {tr(
                  "Arraste um arquivo .glb/.mp4 aqui ou navegue pelas pastas da VM / computador.",
                )}
              </p>
              {listError && <div className="cloud-feedback error">{listError}</div>}
            </div>

            <div className="mv-dir-list">
              {listBusy && !listing ? (
                <div className="iv-empty" role="status">
                  <LoaderCircle size={20} className="spin" />
                  <span>{tr("Carregando…")}</span>
                </div>
              ) : listing?.entries.length ? (
                listing.entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    className={`mv-entry-row kind-${entry.kind}`}
                    onClick={() => {
                      if (entry.kind === "dir") {
                        void loadListing(entry.path);
                      } else {
                        void run(async () => {
                          await onOpenPath(entry.path);
                          onTogglePicker(false);
                        });
                      }
                    }}
                  >
                    {entry.kind === "dir" ? (
                      <Folder size={15} className="mv-entry-icon dir" />
                    ) : entry.kind === "model3d" ? (
                      <Box size={15} className="mv-entry-icon model3d" />
                    ) : (
                      <Film size={15} className="mv-entry-icon video" />
                    )}
                    <span className="truncate">{entry.name}</span>
                    {entry.kind !== "dir" && (
                      <span className="badge">
                        {entry.kind === "model3d"
                          ? tr("Modelo 3D")
                          : tr("Vídeo")}
                      </span>
                    )}
                    {typeof entry.size === "number" && (
                      <span className="mv-entry-size">
                        {formatBytes(entry.size)}
                      </span>
                    )}
                  </button>
                ))
              ) : (
                <div className="iv-empty">
                  <Box size={28} />
                  <p>
                    {tr(
                      "Nenhum vídeo ou modelo 3D (.glb/.gltf) nesta pasta.",
                    )}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className={`iv-stage mv-stage ${dragActive ? "drag-active" : ""}`}>
            {loading && !doc ? (
              <div className="iv-empty" role="status">
                <LoaderCircle size={20} className="spin" />
                <span>{tr("Abrindo mídia…")}</span>
              </div>
            ) : doc?.kind === "model3d" ? (
              <Model3DStage
                key={`${doc.path}:${doc.mtimeMs}:${doc.objectUrl || ""}`}
                src={mediaSrc}
                docPath={doc.path}
                autoRotate={autoRotate}
                wireframe={wireframe}
                showGrid={showGrid}
                theme={theme}
                resetTick={resetTick}
                animIndex={animIndex}
                animPlaying={animPlaying}
                onStats={setModelStats}
              />
            ) : doc?.kind === "video" ? (
              videoBroken ? (
                <div className="iv-empty">
                  <Film size={32} />
                  <p>{tr("Não foi possível reproduzir este vídeo.")}</p>
                  <small>
                    {tr(
                      "Formatos compatíveis: MP4 (H.264/H.265), WebM, MOV e OGG.",
                    )}
                  </small>
                </div>
              ) : (
                <video
                  ref={videoRef}
                  key={`${doc.path}:${doc.mtimeMs}:${doc.objectUrl || ""}`}
                  className="mv-video"
                  controls
                  playsInline
                  preload="metadata"
                  loop={loop}
                  src={mediaSrc}
                  onLoadedMetadata={(e) => {
                    const el = e.currentTarget;
                    el.playbackRate = playbackRate;
                    setVideoMeta({
                      w: el.videoWidth || 0,
                      h: el.videoHeight || 0,
                      duration: el.duration || 0,
                    });
                  }}
                  onError={() => setVideoBroken(true)}
                />
              )
            ) : null}

            {hasPrev && (
              <button
                type="button"
                className="iv-nav iv-nav-prev"
                title={tr("Arquivo anterior (←)")}
                aria-label={tr("Arquivo anterior (←)")}
                onClick={() => stepSibling(-1)}
              >
                <ChevronLeft size={22} />
              </button>
            )}
            {hasNext && (
              <button
                type="button"
                className="iv-nav iv-nav-next"
                title={tr("Próximo arquivo (→)")}
                aria-label={tr("Próximo arquivo (→)")}
                onClick={() => stepSibling(1)}
              >
                <ChevronRight size={22} />
              </button>
            )}
          </div>
        )}

        {!pickerOpen && doc && (
          <div className="iv-footer">
            <span className="iv-hints">
              {doc.kind === "model3d"
                ? tr(
                    "Arrastar: girar · Botão direito: mover · Scroll: zoom · R: resetar câmera",
                  )
                : tr("Espaço: play/pausa · , / .: quadro a quadro")}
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
