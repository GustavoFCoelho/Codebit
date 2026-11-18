import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { open, rename, unlink, readdir, mkdir } from "node:fs/promises";
import { basename, join, isAbsolute } from "node:path";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { capture, killTree } from "./process";
import type { LocalConfig, LocalState, LocalModel } from "../shared/local";
import { z } from "zod";

const configSchema = z.object({
  enginePath: z.string(),
  engineVersion: z.string().optional(),
  context: z.number().int().min(4096).max(131072),
  gpuLayers: z.number().int().min(0).max(999),
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      bytes: z.number().nonnegative(),
    }),
  ),
});

export async function validateGguf(path: string) {
  if (!isAbsolute(path) || !/\.gguf$/i.test(path))
    throw new Error("Selecione um arquivo GGUF com caminho absoluto.");
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(8);
    const { bytesRead } = await file.read(header, 0, 8, 0);
    if (
      bytesRead !== 8 ||
      header.toString("ascii", 0, 4) !== "GGUF" ||
      ![2, 3].includes(header.readUInt32LE(4))
    )
      throw new Error("Arquivo GGUF inválido ou versão não suportada.");
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Selecione um arquivo GGUF.");
    return info.size;
  } finally {
    await file.close();
  }
}

// One owned process, bound only to loopback. Catalog reads never start it.
export class LocalModels {
  private config: LocalConfig;
  private child?: ChildProcess;
  private active?: { model: string; url: string; key: string };
  private starting?: Promise<void>;
  private startingAbort?: AbortController;
  private waiting = 0;
  private leases = 0;
  private closed = false;
  private abort = new AbortController();
  private busy?: string;
  private downloaded = 0;
  private total?: number;
  private file: string;
  constructor(
    private root: string,
    private changed = () => {},
  ) {
    this.root = join(root, "local-models");
    this.file = join(this.root, "config.json");
    this.config = { enginePath: "", context: 16384, gpuLayers: 0, models: [] };
    if (existsSync(this.file)) {
      try {
        const saved = configSchema.safeParse(
          JSON.parse(readFileSync(this.file, "utf8")),
        );
        if (saved.success) this.config = saved.data;
      } catch {
        /* A damaged optional configuration must not prevent app startup. */
      }
    }
  }
  state(): LocalState {
    return {
      ...structuredClone(this.config),
      running: this.active?.model,
      busy: this.busy,
      downloaded: this.downloaded,
      total: this.total,
    };
  }
  catalog() {
    return this.config.models
      .filter((m) => existsSync(m.path))
      .map((m) => ({
        id: m.id,
        name: m.name,
        contextWindow: this.config.context,
        description:
          "GGUF local · compatibilidade de ferramentas depende do modelo",
      }));
  }
  private save() {
    mkdirSync(this.root, { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify(this.config, null, 2));
    renameSync(this.file + ".tmp", this.file);
    this.changed();
  }
  configure(
    input: Pick<LocalConfig, "context" | "gpuLayers"> & { enginePath?: string },
  ) {
    if (this.leases || this.starting || this.busy)
      throw new Error(
        "Encerre as sessões locais e aguarde a operação atual antes de configurar o motor.",
      );
    if (
      !Number.isInteger(input.context) ||
      input.context < 4096 ||
      input.context > 131072 ||
      !Number.isInteger(input.gpuLayers) ||
      input.gpuLayers < 0 ||
      input.gpuLayers > 999
    )
      throw new Error("Contexto ou número de camadas GPU inválido.");
    if (
      input.enginePath !== undefined &&
      (!isAbsolute(input.enginePath) || !existsSync(input.enginePath))
    )
      throw new Error("Executável do llama-server não encontrado.");
    this.stop();
    this.config.context = input.context;
    this.config.gpuLayers = input.gpuLayers;
    if (input.enginePath !== undefined) {
      this.config.enginePath = input.enginePath;
      this.config.engineVersion = undefined;
    }
    this.save();
  }
  async importModel(path: string): Promise<LocalModel> {
    const bytes = await validateGguf(path);
    const existing = this.config.models.find(
      (m) => m.path.toLowerCase() === path.toLowerCase(),
    );
    if (existing) return existing;
    const model = {
      id: randomUUID(),
      name: basename(path, ".gguf"),
      path,
      bytes,
    };
    this.config.models.push(model);
    this.save();
    return model;
  }
  remove(id: string) {
    if (this.active?.model === id)
      throw new Error(
        "Encerre as sessões deste modelo antes de removê-lo da lista.",
      );
    this.config.models = this.config.models.filter((m) => m.id !== id);
    this.save(); // Only unregister; never delete a user's weights.
  }
  private async transfer(
    url: string,
    target: string,
    sha256: string,
    maxBytes: number,
  ) {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password)
      throw new Error("Use uma URL HTTPS pública sem credenciais.");
    if (!/^[a-f\d]{64}$/i.test(sha256))
      throw new Error("Informe o SHA-256 esperado do arquivo.");
    const response = await fetch(url, { signal: this.abort.signal });
    if (!response.ok || !response.body || !response.url.startsWith("https://"))
      throw new Error(`Download recusado (HTTP ${response.status}).`);
    this.total = Number(response.headers.get("content-length")) || undefined;
    if (this.total && this.total > maxBytes)
      throw new Error("Arquivo excede o limite de download.");
    const hash = createHash("sha256");
    const temporary = target + ".part";
    const file = await open(temporary, "wx");
    try {
      for await (const chunk of response.body) {
        this.abort.signal.throwIfAborted();
        const data = Buffer.from(chunk);
        this.downloaded += data.length;
        if (this.downloaded > maxBytes)
          throw new Error("Arquivo excede o limite de download.");
        hash.update(data);
        let offset = 0;
        while (offset < data.length)
          offset += (await file.write(data, offset)).bytesWritten;
      }
      if (hash.digest("hex").toLowerCase() !== sha256.toLowerCase())
        throw new Error("SHA-256 divergente. O arquivo não será utilizado.");
    } catch (error) {
      await file.close();
      await unlink(temporary).catch(() => {});
      throw error;
    }
    await file.close();
    await rename(temporary, target);
  }
  private async operation<T>(name: string, run: () => Promise<T>) {
    if (this.closed) throw new Error("Gerenciador local encerrado.");
    if (this.busy) throw new Error("Aguarde o download atual ou cancele-o.");
    this.busy = name;
    this.downloaded = 0;
    this.total = undefined;
    this.abort = new AbortController();
    this.changed();
    try {
      return await run();
    } finally {
      this.busy = undefined;
      this.changed();
    }
  }
  cancelDownload() {
    this.abort.abort();
  }
  async downloadModel(url: string, sha256: string) {
    return this.operation("Baixando modelo GGUF", async () => {
      const folder = join(this.root, "models");
      await mkdir(folder, { recursive: true });
      const path = join(folder, randomUUID() + ".gguf");
      await this.transfer(url, path, sha256, 128 * 1024 ** 3);
      try {
        const model = await this.importModel(path);
        model.name = basename(
          decodeURIComponent(new URL(url).pathname),
          ".gguf",
        );
        this.save();
        return model;
      } catch (e) {
        await unlink(path).catch(() => {});
        throw e;
      }
    });
  }
  async installEngine(backend: "cpu" | "vulkan") {
    if (process.platform !== "win32" || process.arch !== "x64")
      throw new Error(
        "Instalação automática disponível para Windows x64. Selecione um llama-server compatível manualmente.",
      );
    if (this.leases || this.starting)
      throw new Error("Encerre as sessões locais antes de instalar o motor.");
    return this.operation("Instalando llama.cpp", async () => {
      const response = await fetch(
        "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest",
        { headers: { "User-Agent": "Codebit" }, signal: this.abort.signal },
      );
      if (!response.ok)
        throw new Error(
          `Não foi possível consultar a versão do llama.cpp (HTTP ${response.status}).`,
        );
      const release: any = await response.json();
      const asset = release.assets?.find((a: any) =>
        new RegExp(`-bin-win-${backend}-x64\\.zip$`).test(a.name),
      );
      if (
        !asset ||
        !/^sha256:[a-f\d]{64}$/i.test(asset.digest || "") ||
        !String(asset.browser_download_url).startsWith(
          "https://github.com/ggml-org/llama.cpp/releases/download/",
        )
      )
        throw new Error(
          "A versão oficial não oferece o pacote solicitado com SHA-256. Selecione um motor instalado manualmente.",
        );
      const folder = join(this.root, "engines", randomUUID());
      await mkdir(folder, { recursive: true });
      const zip = join(folder, "engine.zip");
      await this.transfer(
        asset.browser_download_url,
        zip,
        asset.digest.slice(7),
        2 * 1024 ** 3,
      );
      this.abort.signal.throwIfAborted();
      const result = await capture(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Expand-Archive -LiteralPath $env:CODEBIT_LOCAL_ARCHIVE -DestinationPath $env:CODEBIT_LOCAL_DESTINATION",
        ],
        folder,
        120000,
        {
          env: {
            CODEBIT_LOCAL_ARCHIVE: zip,
            CODEBIT_LOCAL_DESTINATION: join(folder, "bin"),
          },
        },
      );
      if (result.code !== 0)
        throw new Error("Não foi possível extrair o motor local.");
      this.abort.signal.throwIfAborted();
      const files = await readdir(join(folder, "bin"), { recursive: true });
      const exe = files.find((f) => basename(f) === "llama-server.exe");
      if (!exe) throw new Error("O pacote não contém llama-server.exe.");
      this.config.enginePath = join(folder, "bin", exe);
      this.config.engineVersion = String(release.tag_name);
      this.save();
    });
  }
  async acquire(modelId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closed) throw new Error("Gerenciador local encerrado.");
    if (this.busy) throw new Error("Aguarde a instalação ou o download atual.");
    if (!this.active && this.leases)
      throw new Error(
        "O motor local encerrou inesperadamente. Encerre as sessões locais e tente novamente.",
      );
    this.waiting++;
    let cancel: (() => void) | undefined;
    try {
      if (!this.active && !this.starting) {
        this.startingAbort = new AbortController();
        this.starting = this.start(modelId, this.startingAbort.signal).finally(
          () => {
            this.starting = undefined;
          },
        );
      }
      if (this.starting)
        await Promise.race([
          this.starting,
          new Promise<never>((_, reject) => {
            cancel = () => reject(new Error("Carregamento local cancelado."));
            signal?.addEventListener("abort", cancel, { once: true });
          }),
        ]);
      signal?.throwIfAborted();
      if (this.closed || !this.active)
        throw new Error("Motor local interrompido.");
      if (this.active.model !== modelId)
        throw new Error(
          "Outro modelo local está em uso. Encerre suas sessões antes de trocar o modelo.",
        );
      this.leases++;
    } finally {
      if (cancel) signal?.removeEventListener("abort", cancel);
      this.waiting--;
      if (!this.waiting && !this.leases && this.starting) {
        this.startingAbort?.abort();
        if (this.child) killTree(this.child);
      }
    }
    let released = false;
    return {
      ...this.active!,
      context: this.config.context,
      release: () => {
        if (released) return;
        released = true;
        this.leases--;
        if (!this.leases) this.stop();
      },
    };
  }
  private async start(modelId: string, signal: AbortSignal) {
    const model = this.config.models.find((m) => m.id === modelId);
    if (!model)
      throw new Error(
        "Selecione um modelo GGUF em Configurações → Agentes → Local.",
      );
    await validateGguf(model.path);
    if (!this.config.enginePath || !existsSync(this.config.enginePath))
      throw new Error(
        "Instale o motor local ou selecione llama-server.exe nas configurações.",
      );
    const port = await new Promise<number>((resolve, reject) => {
      const socket = createServer();
      socket.on("error", reject);
      socket.listen(0, "127.0.0.1", () => {
        const port = (socket.address() as any).port;
        socket.close(() => resolve(port));
      });
    });
    if (this.closed) throw new Error("Gerenciador local encerrado.");
    signal.throwIfAborted();
    const key = randomUUID();
    // Do not pass user secrets or LLAMA_ARG_* overrides to the inference server.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|VULKAN_SDK)$/i.test(
          name,
        ),
      ),
    );
    const child = spawn(
      this.config.enginePath,
      [
        "--model",
        model.path,
        "--alias",
        model.id,
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--ctx-size",
        String(this.config.context),
        "--n-gpu-layers",
        String(this.config.gpuLayers),
        "--parallel",
        "1",
        "--jinja",
        "--api-key",
        key,
      ],
      { windowsHide: true, shell: false, stdio: "ignore", env },
    );
    this.child = child;
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.on("exit", () => {
      failed = true;
      if (this.child === child) {
        this.active = undefined;
        this.child = undefined;
        this.changed();
      }
    });
    const url = `http://127.0.0.1:${port}`;
    try {
      const deadline = Date.now() + 180000;
      while (
        Date.now() < deadline &&
        !this.closed &&
        !failed &&
        !signal.aborted
      ) {
        const response = await fetch(url + "/health", {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(1000),
        }).catch(() => undefined);
        if (response?.ok && !failed && !this.closed && !signal.aborted) {
          this.active = { model: modelId, url: url + "/v1", key };
          this.changed();
          return;
        }
        await delay(250);
      }
      throw new Error(
        "O motor local não iniciou. Confira o GGUF, a memória disponível e o executável selecionado.",
      );
    } catch (error) {
      killTree(child);
      if (this.child === child) this.child = undefined;
      throw error;
    }
  }
  stop() {
    if (this.leases || this.starting)
      throw new Error("Encerre as sessões locais antes de parar o motor.");
    if (this.child) killTree(this.child);
    this.child = undefined;
    this.active = undefined;
    this.changed();
  }
  close() {
    this.closed = true;
    this.abort.abort();
    this.startingAbort?.abort();
    if (this.child) killTree(this.child);
    this.child = undefined;
    this.active = undefined;
  }
}
