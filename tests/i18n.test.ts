import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { en } from "../src/shared/locales/en";
import { localeOf, translate } from "../src/shared/i18n";
import { effortLabels } from "../src/shared/models";
const read = (file: string) => readFileSync(file, "utf8");
const sources = (dir: string) =>
  readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join(dir, f));
// Every Portuguese text the interface and the native menus pass to tr().
function keys() {
  const found = new Set<string>();
  for (const file of [...sources("src/renderer"), ...sources("src/main")])
    for (const m of read(file).matchAll(/\btr\(\s*("(?:[^"\\]|\\.)*")/g))
      found.add(JSON.parse(m[1]));
  // Texts that reach tr() through a variable.
  for (const label of Object.values(effortLabels)) found.add(label);
  const status = /statusNames[^{]*\{([^}]*)\}/.exec(
    read("src/renderer/parts.tsx"),
  )![1];
  for (const m of status.matchAll(/:\s*("[^"]*")/g))
    found.add(JSON.parse(m[1]));
  const tabs = /\{\[("[^\]]*")\]\.map\(\(t\)/.exec(
    read("src/renderer/Inspector.tsx"),
  )![1];
  for (const m of tabs.matchAll(/"[^"]*"/g)) found.add(JSON.parse(m[0]));
  return found;
}
const marks = (text: string) => [...text.matchAll(/\{\w+\}/g)].sort();
describe("idiomas", () => {
  it("todo texto traduzível tem versão em inglês", () => {
    const missing = [...keys()].filter((k) => !(k in en));
    expect(missing).toEqual([]);
  });
  it("o dicionário não guarda textos que a interface já não usa", () => {
    const used = keys();
    expect(Object.keys(en).filter((k) => !used.has(k))).toEqual([]);
  });
  it("as traduções mantêm as mesmas marcas", () => {
    const wrong = Object.entries(en).filter(
      ([pt, text]) => marks(pt).join() !== marks(text).join(),
    );
    expect(wrong).toEqual([]);
  });
  it("traduz, preenche as marcas e cai no português sem tradução", () => {
    expect(translate("en", "Nova tarefa")).toBe("New task");
    expect(translate("pt-BR", "Nova tarefa")).toBe("Nova tarefa");
    expect(translate(undefined, "Nova tarefa")).toBe("Nova tarefa");
    expect(translate("en", "Texto sem tradução")).toBe("Texto sem tradução");
    expect(
      translate("en", "v{version} disponível · Atualizar", { version: "1.2.3" }),
    ).toBe("v1.2.3 available · Update");
    expect(translate("pt-BR", "{x} e {y}", { x: 1 })).toBe("1 e {y}");
    expect(localeOf("en")).toBe("en-US");
    expect(localeOf(undefined)).toBe("pt-BR");
  });
});
