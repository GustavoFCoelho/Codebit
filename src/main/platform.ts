import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { capture } from "./process";
import type { RemoteDirListing } from "../shared/types";

export interface CryptoBox {
  isAvailable(): boolean;
  encrypt(value: string): string;
  decrypt(value: string): string;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;

function loadOrCreateMasterKey(keyFilePath: string, envKey?: string): Buffer {
  if (envKey && envKey.trim()) {
    return createHash("sha256").update(envKey.trim(), "utf8").digest();
  }
  if (existsSync(keyFilePath)) {
    const raw = readFileSync(keyFilePath, "utf8").trim();
    const buf = Buffer.from(raw, "base64");
    if (buf.length === KEY_BYTES) return buf;
  }
  mkdirSync(dirname(keyFilePath), { recursive: true });
  const key = randomBytes(KEY_BYTES);
  writeFileSync(keyFilePath, key.toString("base64"), { mode: 0o600 });
  try {
    chmodSync(keyFilePath, 0o600);
  } catch {
    /* Windows ignores POSIX chmod modes. */
  }
  return key;
}

// Authenticated AES-256-GCM storage for headless/Linux servers where Electron's
// Windows safeStorage is unavailable. Format: "v1:<iv>:<tag>:<ciphertext>".
export function createFileCrypto(
  keyFilePath: string,
  envKey = process.env.CODEBIT_MASTER_KEY,
): CryptoBox {
  let cached: Buffer | undefined;
  const getKey = () => (cached ??= loadOrCreateMasterKey(keyFilePath, envKey));
  return {
    isAvailable: () => true,
    encrypt(value: string) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
      const encrypted = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      return [
        "v1",
        iv.toString("base64"),
        tag.toString("base64"),
        encrypted.toString("base64"),
      ].join(":");
    },
    decrypt(encoded: string) {
      const parts = encoded.split(":");
      if (parts.length !== 4 || parts[0] !== "v1")
        throw new Error("Formato de segredo incompatível com o cofre headless.");
      const iv = Buffer.from(parts[1], "base64");
      const tag = Buffer.from(parts[2], "base64");
      const ciphertext = Buffer.from(parts[3], "base64");
      const decipher = createDecipheriv("aes-256-gcm", getKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}

let cachedGpu: { checkedAt: number; value?: string } | undefined;

// Best-effort NVIDIA GPU detection for server status banners (e.g. Colab G4).
export async function detectGpuSummary(): Promise<string | undefined> {
  if (cachedGpu && Date.now() - cachedGpu.checkedAt < 60_000)
    return cachedGpu.value;
  try {
    const r = await capture(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader"],
      process.cwd(),
      3000,
    );
    const line = r.code === 0 ? r.stdout.trim().split(/\r?\n/)[0]?.trim() : "";
    const value = line ? line.replace(/\s*,\s*/, " · ") : undefined;
    cachedGpu = { checkedAt: Date.now(), value };
    return value;
  } catch {
    cachedGpu = { checkedAt: Date.now(), value: undefined };
    return undefined;
  }
}

// Headless preview for generated images without Electron's nativeImage.
export async function headlessImagePreview(bytes: Buffer, alpha: boolean) {
  const mimeType = alpha ? "image/png" : "image/jpeg";
  const ext = alpha ? "png" : "jpg";
  const stamp = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const inFile = join(tmpdir(), `codebit-prev-in-${stamp}.img`);
  const outFile = join(tmpdir(), `codebit-prev-out-${stamp}.${ext}`);
  try {
    await writeFile(inFile, bytes);
    const r = await capture(
      "ffmpeg",
      [
        "-y",
        "-i",
        inFile,
        "-vf",
        "scale='min(768,iw)':'min(768,ih)':force_original_aspect_ratio=decrease",
        ...(alpha ? [] : ["-q:v", "4"]),
        outFile,
      ],
      tmpdir(),
      10_000,
    );
    if (r.code === 0 && existsSync(outFile)) {
      const out = await readFile(outFile);
      return { mimeType, data: out.toString("base64") };
    }
  } catch {
    /* ffmpeg optional: fall back to the original image bytes. */
  } finally {
    await Promise.all([
      rm(inFile, { force: true }).catch(() => {}),
      rm(outFile, { force: true }).catch(() => {}),
    ]);
  }
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  return {
    mimeType: isJpeg ? "image/jpeg" : "image/png",
    data: bytes.toString("base64"),
  };
}

// Headless Instagram JPEG conversion via ffmpeg (no Electron nativeImage).
export async function headlessPrepareInstagramImage(
  src: string,
  kind: "feed" | "story",
  out: string,
) {
  const vf =
    kind === "feed"
      ? "crop='min(iw,ih*1.91)':'min(ih,iw/0.8)',scale='min(1440,iw)':-2"
      : "scale='min(1440,iw)':-2";
  const r = await capture(
    "ffmpeg",
    ["-y", "-i", src, "-vf", vf, "-q:v", "3", out],
    dirname(out),
    20_000,
  );
  if (r.code !== 0 || !existsSync(out)) {
    throw new Error(
      `Falha ao converter imagem para JPEG no modo headless (verifique se o ffmpeg está instalado): ${r.stderr.slice(-240)}`,
    );
  }
  return { width: 1080, height: 1080 };
}

// Lists subdirectories on the host so a remote Desktop/Mobile client can pick
// a project folder on the cloud VM without a native Electron file dialog.
export async function browseDirectory(
  rawPath?: string,
): Promise<RemoteDirListing> {
  const fallback =
    process.env.CODEBIT_WORKSPACE_DIR ||
    (existsSync("/content/workspace") ? "/content/workspace" : homedir());
  const target = resolve(rawPath?.trim() ? rawPath.trim() : fallback);
  const info = await stat(target).catch(() => null);
  if (!info?.isDirectory()) {
    throw new Error(`Pasta não encontrada no servidor: ${target}`);
  }
  const items = await readdir(target, { withFileTypes: true });
  const entries = items
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 200)
    .map((d) => {
      const full = join(target, d.name);
      return {
        name: d.name,
        path: full,
        isGit: existsSync(join(full, ".git")),
      };
    });
  const parent = dirname(target);
  return {
    path: target,
    parent: parent !== target ? parent : undefined,
    entries,
  };
}
