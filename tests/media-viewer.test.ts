import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  isMediaAssetFile,
  isMediaFile,
  isModel3DFile,
  isVideoFile,
  listMediaDirectory,
  readMediaDocument,
  resolveMediaAssetPath,
} from "../src/main/media-viewer";
import { startCodebitServer } from "../src/server/index";
import {
  isMediaPath,
  isModel3DPath,
  isVideoPath,
  splitPaths,
} from "../src/renderer/mentions";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempDir(prefix = "codebit-media-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("Visualizador e carregador de Vídeo e 3D (.glb/.gltf)", () => {
  it("reconhece extensões de vídeo e modelos 3D e rejeita arquivos arbitrários", () => {
    expect(isVideoFile("preview.mp4")).toBe(true);
    expect(isVideoFile("turntable.WEBM")).toBe(true);
    expect(isModel3DFile("arma_espada.glb")).toBe(true);
    expect(isModel3DFile("scene.gltf")).toBe(true);
    expect(isMediaFile("arma_espada.glb")).toBe(true);
    expect(isMediaFile("secret.env")).toBe(false);
    expect(isMediaAssetFile("buffer.bin")).toBe(true);
    expect(isMediaAssetFile("master.key")).toBe(false);

    // Chat mention detection for bare .glb and .mp4 filenames
    expect(isVideoPath("arma_espada_preview.mp4")).toBe(true);
    expect(isModel3DPath("arma_espada.glb")).toBe(true);
    expect(isMediaPath("arma_espada.glb")).toBe(true);
    const parts = splitPaths(
      "Gerei arma_espada.glb e a prévia arma_espada_preview.mp4 na pasta.",
    );
    const detected = parts
      .filter((p): p is { path: string } => typeof p !== "string")
      .map((p) => p.path);
    expect(detected).toContain("arma_espada.glb");
    expect(detected).toContain("arma_espada_preview.mp4");
  });

  it("lê metadados, lista irmãos e navega pastas com filtros seguros", async () => {
    const dir = await tempDir();
    await mkdir(join(dir, "renders"));
    await writeFile(join(dir, "arma_espada.glb"), Buffer.from("glTF-fake-glb"));
    await writeFile(
      join(dir, "arma_espada_preview.mp4"),
      Buffer.from("0123456789abcdef"),
    );
    await writeFile(join(dir, "segredo.env"), "API_KEY=123");

    const doc = await readMediaDocument("arma_espada.glb", dir);
    expect(doc.kind).toBe("model3d");
    expect(doc.name).toBe("arma_espada.glb");
    expect(doc.siblings).toHaveLength(2);

    await expect(readMediaDocument("segredo.env", dir)).rejects.toThrow(
      /Apenas arquivos de vídeo/i,
    );
    await expect(resolveMediaAssetPath("segredo.env", dir)).rejects.toThrow(
      /não permitido/i,
    );

    const listing = await listMediaDirectory(dir);
    expect(listing.entries.map((e) => e.name)).toContain("renders");
    expect(listing.entries.map((e) => e.name)).toContain("arma_espada.glb");
    expect(listing.entries.map((e) => e.name)).toContain(
      "arma_espada_preview.mp4",
    );
    expect(listing.entries.map((e) => e.name)).not.toContain("segredo.env");
  });

  it("serve .glb, vídeo com HTTP Range (206) e download autenticado no codebit-server", async () => {
    const dataDir = await tempDir("codebit-media-srv-data-");
    const mediaDir = await tempDir("codebit-media-srv-files-");
    const glbPath = join(mediaDir, "espada.glb");
    const mp4Path = join(mediaDir, "preview.mp4");
    const envPath = join(mediaDir, "token.env");
    const glbBytes = Buffer.from("glTF\x02\x00\x00\x00FAKE_BINARY_GLB");
    const mp4Bytes = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    await writeFile(glbPath, glbBytes);
    await writeFile(mp4Path, mp4Bytes);
    await writeFile(envPath, "SECRET=do-not-serve");

    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());

    // 1. RPC media.list + media.read
    const listRes = await fetch(`${srv.url}/api/call`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${srv.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method: "media.list", args: { path: mediaDir } }),
    });
    expect(listRes.status).toBe(200);
    const listBody: any = await listRes.json();
    expect(listBody.ok).toBe(true);
    expect(listBody.result.entries).toHaveLength(2);

    // 2. GLB serving with model/gltf-binary MIME + Content-Disposition when download=1
    const glbRes = await fetch(
      `${srv.url}/media/asset?path=${encodeURIComponent(glbPath)}&download=1&token=${encodeURIComponent(srv.token)}`,
    );
    expect(glbRes.status).toBe(200);
    expect(glbRes.headers.get("content-type")).toBe("model/gltf-binary");
    expect(glbRes.headers.get("content-disposition")).toContain("espada.glb");
    expect(Buffer.from(await glbRes.arrayBuffer())).toEqual(glbBytes);

    // 3. Video Range 206 streaming
    const rangeRes = await fetch(
      `${srv.url}/media/asset?path=${encodeURIComponent(mp4Path)}&token=${encodeURIComponent(srv.token)}`,
      { headers: { Range: "bytes=2-9" } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("video/mp4");
    expect(await rangeRes.text()).toBe("23456789");

    // 4. Non-media file rejected with 404
    const denied = await fetch(
      `${srv.url}/media/asset?path=${encodeURIComponent(envPath)}&token=${encodeURIComponent(srv.token)}`,
    );
    expect(denied.status).toBe(404);
  });
});
