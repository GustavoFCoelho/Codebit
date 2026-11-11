import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/main/store";
import type { Entry } from "../src/shared/types";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function open() {
  const root = await mkdtemp(join(tmpdir(), "codebit-store-"));
  const store = new Store(root);
  cleanup.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  cleanup.push(() => store.close());
  return store;
}
const entry = (
  id: string,
  taskId: string,
  text: string,
  extra: Partial<Entry> = {},
): Entry => ({ id, taskId, kind: "assistant", text, createdAt: "", ...extra });

describe("leitura incremental da conversa", () => {
  it("devolve só o que mudou desde a revisão lida, na ordem de criação", async () => {
    const store = await open();
    store.put("entry", entry("a", "t1", "primeira"));
    store.put("entry", entry("b", "t1", "segunda"));
    store.put("entry", entry("x", "t2", "outra conversa"));
    const read = store.revision;
    expect(store.entriesSince("t1", 0)!.map((e) => e.id)).toEqual(["a", "b"]);
    expect(store.entriesSince("t1", read)).toEqual([]);
    // A streamed reply rewrites its entry; a new one comes after it.
    store.put("entry", entry("c", "t1", "terceira"));
    store.put("entry", entry("a", "t1", "primeira, continuada"));
    expect(store.entriesSince("t1", read)!.map((e) => [e.id, e.text])).toEqual([
      ["a", "primeira, continuada"],
      ["c", "terceira"],
    ]);
    // Another conversation's writes do not come along.
    expect(store.entriesSince("t2", read)).toEqual([]);
  });
  it("pede a leitura completa quando entradas foram removidas ou a revisão é de outra execução", async () => {
    const store = await open();
    store.put("entry", entry("a", "t1", "primeira"));
    store.put("entry", entry("b", "t1", "segunda"));
    const read = store.revision;
    store.delete("entry", "a");
    expect(store.entriesSince("t1", read)).toBeUndefined();
    // Whoever read after the removal has the right list again.
    expect(store.entriesSince("t1", store.revision)).toEqual([]);
    expect(store.entriesSince("t1", store.revision + 50)).toBeUndefined();
    expect(new Set([store.boot, (await open()).boot]).size).toBe(2);
  });
  it("lê só o fim da conversa e os pedidos em aberto para o quadro", async () => {
    const store = await open();
    for (let i = 0; i < 12; i++)
      store.put("entry", entry(`m${i}`, "t1", `mensagem ${i}`));
    store.put("entry", entry("th", "t1", "pensando", { kind: "thought" }));
    const request = {
      id: "r",
      kind: "approval",
      title: "Permitir?",
      detail: "",
    };
    store.put(
      "entry",
      entry("open", "t1", "Permitir?", { kind: "request", request } as any),
    );
    store.put(
      "entry",
      entry("done", "t1", "Permitir?", {
        kind: "request",
        request,
        resolved: true,
      } as any),
    );
    expect(
      store.tail("t1", 3, ["request", "thought"]).map((e) => e.id),
    ).toEqual(["m9", "m10", "m11"]);
    expect(store.openRequests("t1").map((e) => e.id)).toEqual(["open"]);
    expect(store.tail("t2", 3)).toEqual([]);
  });
});
