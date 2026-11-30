import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { ImageBridge } from "../src/main/bridge";
import { postBridge } from "../src/main/bridge-client";
import { createRpcHandler } from "../src/main/rpc";
import {
  codebitInstructions,
  mcpFor,
  projectDeliveryNotes,
} from "../src/main/extensions";
import {
  deliverFile,
  listDeliveries,
  projectFolderName,
} from "../src/main/deliveries";
import type { CryptoBox } from "../src/main/platform";
import type {
  AgentId,
  Entry,
  Installation,
  Project,
  ProjectDeliveries,
  RemoteServerInfo,
  Task,
} from "../src/shared/types";

const FIXTURE = resolve("tests/fixtures/agent.mjs");
const cleanups: (() => Promise<void> | void)[] = [];
const savedProjectsDir = process.env.CODEBIT_PROJECTS_DIR;
afterEach(async () => {
  if (savedProjectsDir === undefined) delete process.env.CODEBIT_PROJECTS_DIR;
  else process.env.CODEBIT_PROJECTS_DIR = savedProjectsDir;
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore cleanup errors */
    }
  }
});

async function tempDir(prefix = "codebit-entregas-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }),
  );
  return dir;
}
const crypto: CryptoBox = {
  isAvailable: () => true,
  encrypt: (v) => Buffer.from(v, "utf8").toString("base64"),
  decrypt: (v) => Buffer.from(v, "base64").toString("utf8"),
};
function fakeInstallation(agent: AgentId): Installation {
  return {
    agent,
    path: FIXTURE,
    command: process.execPath,
    args: [FIXTURE, agent],
    version: "1.0.0",
  };
}
async function waitFor(fn: () => boolean, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Condição não atendida no tempo esperado");
}
// Every file under a folder, as sorted relative paths with "/" separators.
function tree(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? tree(join(dir, e.name), base)
        : [join(dir, e.name).slice(base.length + 1).replace(/\\/g, "/")],
    )
    .sort();
}

describe("Projeto de entregas: versões no projeto", () => {
  it("mantém a versão atual e exatamente uma anterior, trocando só depois que a nova entrou", async () => {
    const project = await tempDir("codebit-projeto-");
    const work = await tempDir("codebit-trabalho-");
    const file = join(work, "armadura.blend");

    await writeFile(file, "conteudo v1");
    const v1 = await deliverFile(project, { source: file });
    expect(v1.delivery).toMatchObject({
      name: "armadura",
      group: "entrega",
      version: 1,
      file: "entregas/armadura-v1.blend",
      size: 11,
    });
    expect(v1.delivery.previous).toBeUndefined();
    expect(tree(project)).toEqual(["entregas/armadura-v1.blend"]);

    await writeFile(file, "conteudo v2!");
    const v2 = await deliverFile(project, { source: file });
    expect(v2.delivery.version).toBe(2);
    expect(v2.delivery.previous).toEqual({
      version: 1,
      file: "anterior/entregas/armadura-v1.blend",
      size: 11,
    });
    expect(v2.removed).toEqual([]);
    expect(tree(project)).toEqual([
      "anterior/entregas/armadura-v1.blend",
      "entregas/armadura-v2.blend",
    ]);

    await writeFile(file, "conteudo v3!!");
    const v3 = await deliverFile(project, { source: file });
    expect(v3.delivery.version).toBe(3);
    expect(v3.delivery.previous?.version).toBe(2);
    // v1 leaves the project: only one previous version stays.
    expect(v3.removed).toEqual(["anterior/entregas/armadura-v1.blend"]);
    expect(tree(project)).toEqual([
      "anterior/entregas/armadura-v2.blend",
      "entregas/armadura-v3.blend",
    ]);
    expect(readFileSync(join(project, "entregas", "armadura-v3.blend"), "utf8")).toBe(
      "conteudo v3!!",
    );
    expect(
      readFileSync(join(project, "anterior", "entregas", "armadura-v2.blend"), "utf8"),
    ).toBe("conteudo v2!");
    // The work file is untouched: delivering copies, it never moves.
    expect(readFileSync(file, "utf8")).toBe("conteudo v3!!");

    const listing = await listDeliveries("p1", project);
    expect(listing.items).toHaveLength(1);
    expect(listing.items[0]).toMatchObject({
      name: "armadura",
      version: 3,
      previous: { version: 2 },
    });
    expect(listing.files).toBe(2);
    expect(listing.strayFiles).toBe(0);
  });

  it("separa peças e scripts, deriva o nome sem a versão e preserva extensões compostas", async () => {
    const project = await tempDir("codebit-projeto-");
    const work = await tempDir("codebit-trabalho-");
    await writeFile(join(work, "elmo_v7.glb"), "glb");
    await writeFile(join(work, "exportar.py"), "print('ok')");
    await writeFile(join(work, "pacote.tar.gz"), "tgz");

    const peca = await deliverFile(project, {
      source: join(work, "elmo_v7.glb"),
      group: "peca",
    });
    // The agent's own "_v7" is not part of the name: versions are Codebit's.
    expect(peca.delivery.file).toBe("pecas/elmo-v1.glb");
    const script = await deliverFile(project, {
      source: join(work, "exportar.py"),
      group: "script",
      name: "Exportar GLB",
    });
    expect(script.delivery.file).toBe("scripts/Exportar GLB-v1.py");
    const pacote = await deliverFile(project, { source: join(work, "pacote.tar.gz") });
    expect(pacote.delivery.file).toBe("entregas/pacote-v1.tar.gz");

    // The same name in another group is another delivery.
    const again = await deliverFile(project, {
      source: join(work, "elmo_v7.glb"),
      name: "elmo",
    });
    expect(again.delivery.file).toBe("entregas/elmo-v1.glb");

    const listing = await listDeliveries("p1", project);
    expect(listing.items.map((d) => `${d.group}:${d.name}:v${d.version}`)).toEqual([
      "entrega:elmo:v1",
      "entrega:pacote:v1",
      "peca:elmo:v1",
      "script:Exportar GLB:v1",
    ]);
  });

  it("recusa arquivos de construção, pastas, vazios e caminhos que sairiam do projeto", async () => {
    const root = await tempDir("codebit-raiz-");
    const project = join(root, "projeto");
    await mkdir(project);
    const work = await tempDir("codebit-trabalho-");
    await writeFile(join(work, "armadura.blend1"), "backup do blender");
    await writeFile(join(work, "render.log"), "log");
    await writeFile(join(work, "vazio.blend"), "");
    await writeFile(join(work, "ok.blend"), "ok");
    await mkdir(join(work, "pasta"));
    await writeFile(join(work, "grande.py"), Buffer.alloc(5 * 1024 * 1024 + 1, 97));

    await expect(
      deliverFile(project, { source: join(work, "armadura.blend1") }),
    ).rejects.toThrow(/de construção/);
    await expect(
      deliverFile(project, { source: join(work, "render.log") }),
    ).rejects.toThrow(/de construção/);
    await expect(
      deliverFile(project, { source: join(work, "vazio.blend") }),
    ).rejects.toThrow(/vazio/);
    await expect(
      deliverFile(project, { source: join(work, "pasta") }),
    ).rejects.toThrow(/um arquivo por vez/);
    await expect(
      deliverFile(project, { source: join(work, "nao-existe.blend") }),
    ).rejects.toThrow(/não encontrado/);
    await expect(
      deliverFile(project, { source: join(work, "grande.py"), group: "script" }),
    ).rejects.toThrow(/até 5 MB/);
    await expect(
      deliverFile(project, { source: join(work, "ok.blend"), group: "outro" as any }),
    ).rejects.toThrow(/Tipo de entrega inválido/);
    await expect(
      deliverFile(join(root, "sumiu"), { source: join(work, "ok.blend") }),
    ).rejects.toThrow(/Pasta do projeto não encontrada/);
    expect(tree(project)).toEqual([]);

    // A name with path separators cannot leave the project folder.
    const escaped = await deliverFile(project, {
      source: join(work, "ok.blend"),
      name: "../../fora",
    });
    expect(escaped.delivery.file).toBe("entregas/fora-v1.blend");
    expect(tree(root)).toEqual(["projeto/entregas/fora-v1.blend"]);

    // What is already in the project is not delivered again from there.
    await expect(
      deliverFile(project, { source: join(project, "entregas", "fora-v1.blend") }),
    ).rejects.toThrow(/já está dentro do projeto/);
    expect(() => projectFolderName("  ///  ")).toThrow(/nome válido/);
    expect(projectFolderName("  Armadura: Cavaleiro/Negro  ")).toBe(
      "Armadura Cavaleiro Negro",
    );
  });

  it("mostra o que entrou sem ser entregue e se recupera de uma pasta mexida à mão", async () => {
    const project = await tempDir("codebit-projeto-");
    const work = await tempDir("codebit-trabalho-");
    const file = join(work, "capa.blend");
    await writeFile(file, "a");
    await deliverFile(project, { source: file });
    await deliverFile(project, { source: file });
    // Written straight into the project, bypassing the delivery.
    await writeFile(join(project, "rascunho.txt"), "x");
    await mkdir(join(project, "cache"));
    await writeFile(join(project, "cache", "bake.tmp"), "y");

    let listing = await listDeliveries("p1", project);
    expect(listing.files).toBe(4);
    expect(listing.strayFiles).toBe(2);

    // The user removed the current version by hand: the folder is the truth, so
    // the next delivery follows the versions still there and keeps the previous.
    await rm(join(project, "entregas", "capa-v2.blend"));
    const next = await deliverFile(project, { source: file });
    expect(next.delivery.version).toBe(2);
    expect(next.delivery.previous?.version).toBe(1);
    expect(next.removed).toEqual([]);
    listing = await listDeliveries("p1", project);
    expect(listing.items[0]).toMatchObject({ version: 2, previous: { version: 1 } });
  });
});

describe("Projeto de entregas: criação pelo nome e ferramenta do agente", () => {
  async function setup() {
    const data = await tempDir("codebit-dados-");
    const projects = await tempDir("codebit-projetos-");
    const store = new Store(data);
    cleanups.push(() => store.close());
    const events: any[] = [];
    const rt = new Runtime(store, (e) => events.push(e), () => undefined);
    cleanups.push(() => rt.close());
    rt.agents = [
      {
        id: "codex",
        name: "Codex",
        auth: "ready",
        models: [],
        installations: [fakeInstallation("codex")],
        selected: fakeInstallation("codex"),
      },
    ];
    const rpc = createRpcHandler({
      mode: "headless",
      startedAt: Date.now(),
      store,
      runtime: rt,
      crypto,
      emit: () => {},
    });
    cleanups.push(() => rpc.closeTerminals());
    const bridge = new ImageBridge(rt, process.execPath, "noop.js");
    await bridge.start();
    cleanups.push(() => bridge.close());
    return { data, projects, store, rt, rpc, bridge };
  }

  it("cria o projeto pelo nome só onde há pasta de projetos, e a conversa trabalha fora dele", async () => {
    const { data, projects, store, rpc } = await setup();

    // Without a projects folder (Drive not mounted) the feature stays off.
    delete process.env.CODEBIT_PROJECTS_DIR;
    await expect(rpc.handle("project.create", { name: "Armadura" })).rejects.toThrow(
      /pasta de projetos do Codebit/,
    );
    expect(
      ((await rpc.handle("server.info")) as RemoteServerInfo).projectsDir,
    ).toBeUndefined();
    process.env.CODEBIT_PROJECTS_DIR = join(projects, "nao-montado");
    await expect(rpc.handle("project.create", { name: "Armadura" })).rejects.toThrow(
      /pasta de projetos do Codebit/,
    );
    expect(existsSync(join(projects, "nao-montado"))).toBe(false);

    process.env.CODEBIT_PROJECTS_DIR = projects;
    expect(((await rpc.handle("server.info")) as RemoteServerInfo).projectsDir).toBe(
      projects,
    );
    await expect(rpc.handle("project.create", { name: "   " })).rejects.toThrow();
    const project = (await rpc.handle("project.create", {
      name: "Armadura do Cavaleiro",
    })) as Project;
    expect(project).toMatchObject({
      name: "Armadura do Cavaleiro",
      deliveries: true,
      trusted: true,
      git: false,
    });
    expect(resolve(project.path)).toBe(resolve(join(projects, "Armadura do Cavaleiro")));
    expect(existsSync(project.path)).toBe(true);
    // Asking again gives the same project, not a second one.
    const again = (await rpc.handle("project.create", {
      name: "Armadura do Cavaleiro",
    })) as Project;
    expect(again.id).toBe(project.id);
    expect(store.all<Project>("project")).toHaveLength(1);

    const task = (await rpc.handle("task.create", {
      projectId: project.id,
      title: "v1",
      agent: "codex",
    })) as Task;
    expect(task.projectId).toBe(project.id);
    // The conversation gets a folder of its own; the project folder stays clean.
    expect(resolve(task.cwd)).toBe(resolve(join(data, "scratch", task.id)));
    expect(existsSync(task.cwd)).toBe(true);
    expect(tree(project.path)).toEqual([]);

    // A regular project (an existing folder) still works inside its folder.
    const plain = await tempDir("codebit-pasta-");
    const regular = (await rpc.handle("project.add", { path: plain })) as Project;
    expect(regular.deliveries).toBeUndefined();
    const inPlace = (await rpc.handle("task.create", {
      projectId: regular.id,
      title: "t",
      agent: "codex",
    })) as Task;
    expect(resolve(inPlace.cwd)).toBe(resolve(regular.path));
    await expect(rpc.handle("project.deliveries", { id: regular.id })).rejects.toThrow(
      /não é uma área de entregas/,
    );
  });

  it("entrega pelo MCP codebit_project com nota, registro na conversa e isolamento por projeto", async () => {
    const { projects, store, rt, rpc, bridge } = await setup();
    process.env.CODEBIT_PROJECTS_DIR = projects;
    const project = (await rpc.handle("project.create", { name: "Elmo" })) as Project;
    const task = (await rpc.handle("task.create", {
      projectId: project.id,
      title: "modelar",
      agent: "codex",
    })) as Task;
    const cfg = bridge.config(task.id, "project");
    const call = (tool: string, args: any = {}) =>
      postBridge(
        cfg.env.CODEBIT_TOOL_URL,
        cfg.env.CODEBIT_TOOL_TOKEN,
        JSON.stringify({ tool, args }),
        10_000,
      );

    // The agent builds in the conversation folder and hands over by relative path.
    await writeFile(join(task.cwd, "elmo.blend"), "malha v1");
    await writeFile(join(task.cwd, "elmo.blend1"), "backup");
    const first = await call("project_deliver", {
      file: "elmo.blend",
      name: "elmo",
      note: "Primeira versão",
    });
    expect(first.ok).toBe(true);
    const delivered = JSON.parse(first.data.content[0].text);
    expect(delivered.delivered).toMatchObject({
      name: "elmo",
      version: 1,
      file: "entregas/elmo-v1.blend",
      note: "Primeira versão",
    });
    expect(delivered.message).toContain("v1");
    expect(tree(project.path)).toEqual(["entregas/elmo-v1.blend"]);

    const refused = await call("project_deliver", { file: "elmo.blend1" });
    expect(refused.ok).toBe(false);
    expect(refused.data.error).toMatch(/de construção/);
    const badKind = await call("project_deliver", { file: "elmo.blend", kind: "lixo" });
    expect(badKind.ok).toBe(false);
    expect(badKind.data.error).toMatch(/Chamada de entrega inválida/);
    const unknown = await call("project_apagar", {});
    expect(unknown.ok).toBe(false);

    await writeFile(join(task.cwd, "elmo.blend"), "malha v2 maior");
    const second = await call("project_deliver", {
      file: join(task.cwd, "elmo.blend"),
      name: "elmo",
      note: "Viseira ajustada",
    });
    expect(second.ok).toBe(true);
    expect(JSON.parse(second.data.content[0].text).message).toMatch(
      /v2.*v1 foi mantida como versão anterior/,
    );

    const listed = await call("project_deliveries");
    const listing = JSON.parse(listed.data.content[0].text) as ProjectDeliveries;
    expect(listing.items).toHaveLength(1);
    expect(listing.items[0]).toMatchObject({
      name: "elmo",
      version: 2,
      note: "Viseira ajustada",
      taskId: task.id,
      previous: { version: 1, file: "anterior/entregas/elmo-v1.blend" },
    });
    // The same listing reaches the interface through the RPC.
    const viaRpc = (await rpc.handle("project.deliveries", {
      id: project.id,
    })) as ProjectDeliveries;
    expect(viaRpc.items[0].note).toBe("Viseira ajustada");
    expect(viaRpc.strayFiles).toBe(0);

    // Each delivery leaves a line in the conversation.
    const lines = store
      .entries(task.id)
      .filter((e: Entry) => e.kind === "activity")
      .map((e: Entry) => e.text);
    expect(lines).toEqual([
      "Entrega registrada em Elmo: entregas/elmo-v1.blend",
      "Entrega registrada em Elmo: entregas/elmo-v2.blend (anterior mantida: v1)",
    ]);

    // A conversation outside a delivery project has no way in.
    const loose = await rt.createTask({ title: "solta", agent: "codex" });
    const looseCfg = bridge.config(loose.id, "project");
    await writeFile(join(loose.cwd, "x.blend"), "x");
    const denied = await postBridge(
      looseCfg.env.CODEBIT_TOOL_URL,
      looseCfg.env.CODEBIT_TOOL_TOKEN,
      JSON.stringify({ tool: "project_deliver", args: { file: "x.blend" } }),
      10_000,
    );
    expect(denied.ok).toBe(false);
    expect(denied.data.error).toMatch(/não está em um projeto de entregas/);
    expect(tree(project.path)).toEqual([
      "anterior/entregas/elmo-v1.blend",
      "entregas/elmo-v2.blend",
    ]);
  });

  it("assume uma pasta que já existe no Drive e lista o que ela guarda", async () => {
    const { projects, rpc } = await setup();
    process.env.CODEBIT_PROJECTS_DIR = projects;
    // The folder outlived the database (restored from an older backup).
    await mkdir(join(projects, "Escudo", "entregas"), { recursive: true });
    await mkdir(join(projects, "Escudo", "anterior", "entregas"), { recursive: true });
    await writeFile(join(projects, "Escudo", "entregas", "escudo-v4.blend"), "atual");
    await writeFile(
      join(projects, "Escudo", "anterior", "entregas", "escudo-v3.blend"),
      "anterior",
    );
    const project = (await rpc.handle("project.create", { name: "Escudo" })) as Project;
    expect(project.deliveries).toBe(true);
    const listing = (await rpc.handle("project.deliveries", {
      id: project.id,
    })) as ProjectDeliveries;
    expect(listing.items).toEqual([
      expect.objectContaining({
        name: "escudo",
        version: 4,
        file: "entregas/escudo-v4.blend",
        previous: expect.objectContaining({ version: 3 }),
      }),
    ]);
  });

  it("liga a ferramenta, o ambiente e as instruções só nas conversas de projetos de entregas", async () => {
    const { projects, rt, rpc, bridge } = await setup();
    process.env.CODEBIT_PROJECTS_DIR = projects;
    const project = (await rpc.handle("project.create", { name: "Botas" })) as Project;
    const inProject = (await rpc.handle("task.create", {
      projectId: project.id,
      title: "a",
      agent: "codex",
    })) as Task;
    const loose = await rt.createTask({ title: "b", agent: "codex" });
    const kinds = new Map<string, string[]>();
    rt.bridgeConfig = (id, kind, env) => {
      kinds.set(id, [...(kinds.get(id) ?? []), kind]);
      return bridge.config(id, kind, env);
    };
    await rt.send(inProject.id, "oi");
    await rt.send(loose.id, "oi");
    await waitFor(
      () =>
        rt.task(inProject.id).status === "idle" && rt.task(loose.id).status === "idle",
    );
    expect(kinds.get(inProject.id)).toContain("project");
    expect(kinds.get(loose.id)).not.toContain("project");

    const notes = projectDeliveryNotes(project, inProject.cwd);
    expect(notes).toContain(project.path);
    expect(notes).toContain(inProject.cwd);
    expect(notes).toContain("project_deliver");
    expect(codebitInstructions({})).not.toContain("codebit_project");
    expect(codebitInstructions({ codebit_project: {} })).toContain("codebit_project");
    expect(() =>
      mcpFor(
        "codex",
        [
          {
            id: "x",
            name: "project",
            agent: "both",
            enabled: true,
            transport: "http",
            url: "http://127.0.0.1:9999",
          },
        ],
        {},
      ),
    ).toThrow(/reservados/);
  });
});
