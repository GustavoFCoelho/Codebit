import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  imageArg,
  imageOpenCommand,
  isImageFile,
  readImageDocument,
} from "../src/main/image-viewer";
import { forgetListings } from "../src/main/mentions";
import { isImagePath } from "../src/renderer/mentions";
import {
  clampZoom,
  formatBytes,
  ImageViewerModal,
} from "../src/renderer/ImageViewer";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  forgetListings();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "codebit-img-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Minimal valid 1x1 PNG header bytes.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

describe("suporte ao visualizador de imagens no Codebit", () => {
  it("reconhece extensões de imagem suportadas e ignora outros arquivos ou URLs", () => {
    expect(isImageFile("sprite.png")).toBe(true);
    expect(isImageFile("foto.JPG")).toBe(true);
    expect(isImageFile("anim.webp")).toBe(true);
    expect(isImageFile("logo.svg")).toBe(true);
    expect(isImageFile("favicon.ico")).toBe(true);
    expect(isImageFile("render.avif")).toBe(true);
    expect(isImageFile("README.md")).toBe(false);
    expect(isImageFile(".env")).toBe(false);

    expect(isImagePath("assets/hero.png")).toBe(true);
    expect(isImagePath("icon.ico")).toBe(true);
    expect(isImagePath("photo.avif")).toBe(true);
    expect(isImagePath("https://example.com/pic.png")).toBe(false);
    expect(isImagePath("src/app.tsx")).toBe(false);
  });

  it("lê metadados, lista vizinhos na mesma pasta em ordem natural e bloqueia não-imagens", async () => {
    const taskDir = await tempDir();
    const outsideDir = await tempDir();

    await mkdir(join(taskDir, "assets"), { recursive: true });
    await writeFile(join(taskDir, "assets", "frame10.png"), TINY_PNG);
    await writeFile(join(taskDir, "assets", "frame2.png"), TINY_PNG);
    await writeFile(join(taskDir, "assets", "frame1.png"), TINY_PNG);
    await writeFile(join(taskDir, "assets", "notes.md"), "# ignore");
    await writeFile(join(taskDir, ".env"), "SECRET=1");
    await writeFile(join(outsideDir, "externa.webp"), TINY_PNG);

    const doc = await readImageDocument("assets/frame2.png", taskDir);
    expect(doc.name).toBe("frame2.png");
    expect(doc.ext).toBe(".png");
    expect(doc.relative).toBe(join("assets", "frame2.png"));
    expect(doc.size).toBe(TINY_PNG.length);
    expect(doc.siblings).toEqual([
      join(taskDir, "assets", "frame1.png"),
      join(taskDir, "assets", "frame2.png"),
      join(taskDir, "assets", "frame10.png"),
    ]);
    expect(doc.index).toBe(1);

    const externalUrl = pathToFileURL(join(outsideDir, "externa.webp")).href;
    const outside = await readImageDocument(externalUrl, taskDir);
    expect(outside.name).toBe("externa.webp");
    expect(outside.relative).toBeUndefined();
    expect(outside.siblings).toEqual([join(outsideDir, "externa.webp")]);
    expect(outside.index).toBe(0);

    const direct = await readImageDocument(join(outsideDir, "externa.webp"));
    expect(direct.path).toBe(join(outsideDir, "externa.webp"));

    await expect(readImageDocument(".env", taskDir)).rejects.toThrow(
      "Apenas arquivos de imagem",
    );
    await expect(readImageDocument("assets/notes.md", taskDir)).rejects.toThrow(
      "Apenas arquivos de imagem",
    );
    await expect(readImageDocument("missing.png", taskDir)).rejects.toThrow(
      "Arquivo não encontrado",
    );
  });

  it("extrai argumento de imagem da linha de comando e monta comando de associação", async () => {
    const dir = await tempDir();
    const img = join(dir, "captura.png");
    await writeFile(img, TINY_PNG);

    expect(imageArg(["electron.exe", ".", "--inspect", img], false, dir)).toBe(
      img,
    );
    expect(
      imageArg(["Codebit.exe", pathToFileURL(img).href], true, dir),
    ).toBe(img);
    expect(
      imageArg(["Codebit.exe", join(dir, "sumiu.png"), "README.md"], true, dir),
    ).toBeUndefined();

    expect(
      imageOpenCommand({
        execPath: "C:\\Codebit\\Codebit.exe",
        appPath: "C:\\Codebit\\app",
        isPackaged: true,
      }),
    ).toBe(`"${resolve("C:\\Codebit\\Codebit.exe")}" "%1"`);
  });

  it("formata tamanhos, limita zoom e renderiza o modal do visualizador com navegação", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.00 MB");

    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(12)).toBe(8);
    expect(clampZoom(1.236)).toBe(1.24);

    const html = renderToStaticMarkup(
      createElement(ImageViewerModal, {
        doc: {
          path: "D:\\imagens\\cena2.png",
          name: "cena2.png",
          ext: ".png",
          size: 4096,
          mtimeMs: 1700000000000,
          siblings: [
            "D:\\imagens\\cena1.png",
            "D:\\imagens\\cena2.png",
            "D:\\imagens\\cena3.png",
          ],
          index: 1,
        },
        run: () => {},
        onNavigate: async () => {},
        onRefresh: async () => {},
        onClose: () => {},
      }),
    );

    expect(html).toContain("cena2.png");
    expect(html).toContain("4.0 KB");
    expect(html).toContain("2/3");
    expect(html).toContain("codebit://file/_abs?path=");
    expect(html).toContain("iv-nav-prev");
    expect(html).toContain("iv-nav-next");
    expect(html).toContain("Ajustar");
  });
});
