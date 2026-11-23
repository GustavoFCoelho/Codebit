import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  isMarkdownFile,
  markdownArg,
  markdownOpenCommand,
  MAX_MARKDOWN_BYTES,
  readMarkdownFile,
} from "../src/main/markdown";
import { forgetListings } from "../src/main/mentions";
import { isMarkdownPath, linkedPath } from "../src/renderer/mentions";
import { headingSlug, MarkdownRenderer } from "../src/renderer/MarkdownView";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  forgetListings();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "codebit-md-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("suporte a arquivos Markdown (.md)", () => {
  it("reconhece extensões Markdown e ignora outros arquivos e URLs web", () => {
    expect(isMarkdownFile("README.md")).toBe(true);
    expect(isMarkdownFile("docs/GUIA.MARKDOWN")).toBe(true);
    expect(isMarkdownFile("page.mdx")).toBe(true);
    expect(isMarkdownFile(".env")).toBe(false);
    expect(isMarkdownFile("index.ts")).toBe(false);

    expect(isMarkdownPath("file:///C:/docs/relatorio.md#L10-L20")).toBe(true);
    expect(isMarkdownPath("README.md:12")).toBe(true);
    expect(isMarkdownPath("https://example.com/readme.md")).toBe(false);
    expect(isMarkdownPath("src/app.tsx")).toBe(false);

    expect(linkedPath("file:///D:/a%20b/c.md#L10-L20")).toBe(
      "file:///D:/a b/c.md",
    );
  });

  it("lê .md dentro ou fora da pasta da tarefa e bloqueia arquivos não-Markdown", async () => {
    const taskDir = await tempDir();
    const outsideDir = await tempDir();

    await mkdir(join(taskDir, "docs"), { recursive: true });
    await writeFile(join(taskDir, "docs", "guia.md"), "# Guia\n\nConteúdo");
    await writeFile(join(taskDir, ".env"), "SECRET=123");
    await writeFile(
      join(outsideDir, "relatorio.md"),
      "# Relatório externo\n\nOk",
    );
    await writeFile(join(outsideDir, "grande.md"), "a".repeat(MAX_MARKDOWN_BYTES + 10));

    const inside = await readMarkdownFile("docs/guia.md", taskDir);
    expect(inside.name).toBe("guia.md");
    expect(inside.relative).toBe(join("docs", "guia.md"));
    expect(inside.text).toContain("# Guia");

    const externalUrl = pathToFileURL(join(outsideDir, "relatorio.md")).href;
    const outside = await readMarkdownFile(externalUrl, taskDir);
    expect(outside.name).toBe("relatorio.md");
    expect(outside.relative).toBeUndefined();
    expect(outside.text).toContain("# Relatório externo");

    const direct = await readMarkdownFile(join(outsideDir, "relatorio.md"));
    expect(direct.path).toBe(join(outsideDir, "relatorio.md"));

    await expect(readMarkdownFile(".env", taskDir)).rejects.toThrow(
      "Apenas arquivos Markdown (.md)",
    );
    await expect(
      readMarkdownFile(join(outsideDir, "grande.md")),
    ).rejects.toThrow("até 2 MB");
    await expect(
      readMarkdownFile("nao-existe.md", taskDir),
    ).rejects.toThrow("Arquivo não encontrado");
  });

  it("extrai argumento .md da linha de comando e monta comando de associação", async () => {
    const dir = await tempDir();
    const doc = join(dir, "notas.md");
    await writeFile(doc, "# Notas");

    expect(
      markdownArg(
        ["electron.exe", ".", "--inspect", doc],
        false,
        dir,
      ),
    ).toBe(doc);
    expect(
      markdownArg(
        ["Codebit.exe", pathToFileURL(doc).href],
        true,
        dir,
      ),
    ).toBe(doc);
    expect(
      markdownArg(
        ["Codebit.exe", join(dir, "sumiu.md"), "index.ts"],
        true,
        dir,
      ),
    ).toBeUndefined();

    expect(
      markdownOpenCommand({
        execPath: "C:\\Codebit\\electron.exe",
        appPath: "D:\\Git\\Codebit",
        isPackaged: false,
      }),
    ).toBe(`"${resolve("C:\\Codebit\\electron.exe")}" "${resolve("D:\\Git\\Codebit")}" "%1"`);
    expect(
      markdownOpenCommand({
        execPath: "C:\\Temp\\Codebit.exe",
        appPath: "C:\\Temp\\app",
        isPackaged: true,
        portableExe: "D:\\Apps\\Codebit-0.2.7-Windows.exe",
      }),
    ).toBe(`"${resolve("D:\\Apps\\Codebit-0.2.7-Windows.exe")}" "%1"`);
  });

  it("renderiza headings com âncoras, alerts GFM, tabelas com wrapper e blocos de código", () => {
    expect(headingSlug("Seção de Análise 2.0")).toBe("secao-de-analise-20");

    const sample = [
      "# Título Principal",
      "",
      "> [!IMPORTANT]",
      "> Ponto crítico de atenção.",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        text: sample,
        base: { cwd: "." },
        run: () => {},
      }),
    );

    expect(html).toContain('id="titulo-principal"');
    expect(html).toContain("md-alert-important");
    expect(html).toContain("Importante");
    expect(html).toContain("Ponto crítico de atenção.");
    expect(html).toContain("md-table-wrap");
    expect(html).toContain("md-code-block");
    expect(html).toContain("<span>ts</span>");
  });
});
