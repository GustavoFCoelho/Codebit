import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { createRpcHandler } from "../src/main/rpc";
import { autosave, gitErrorText, gitSavePrompt, repoWork } from "../src/main/git-save";
import type { CryptoBox } from "../src/main/platform";
import type {
  AgentId,
  Entry,
  GitSaveReport,
  Installation,
  Project,
  Task,
} from "../src/shared/types";

// Everything here stays on this machine: the "remote" of each repository is a
// bare repository in a temporary folder, and the agent is the local double.

const FIXTURE = resolve("tests/fixtures/agent.mjs");
const PYTHON = process.platform === "win32" ? "python" : "python3";
const PREPARE = resolve("cloud/colab/prepare_shutdown.py");
const cleanups: (() => Promise<void> | void)[] = [];
const savedFixtureMode = process.env.CODEBIT_FIXTURE_GIT_SAVE;
afterEach(async () => {
  if (savedFixtureMode === undefined) delete process.env.CODEBIT_FIXTURE_GIT_SAVE;
  else process.env.CODEBIT_FIXTURE_GIT_SAVE = savedFixtureMode;
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      /* ignore cleanup errors */
    }
  }
});

async function tempDir(prefix = "codebit-git-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }),
  );
  return dir;
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
// A work repository on main, pushed to a bare "remote" next to it.
async function repoWithRemote(opts: { remote?: boolean } = {}) {
  const root = await tempDir();
  const bare = join(root, "remoto.git");
  const work = join(root, "trabalho");
  mkdirSync(work);
  git(root, "init", "--bare", "-b", "main", bare);
  git(work, "init", "-b", "main");
  git(work, "config", "user.email", "teste@local.test");
  git(work, "config", "user.name", "Teste");
  git(work, "config", "commit.gpgsign", "false");
  writeFileSync(join(work, "README.md"), "# Projeto\n");
  writeFileSync(join(work, ".gitignore"), "build/\n*.log\n");
  git(work, "add", "-A");
  git(work, "commit", "-m", "inicial");
  if (opts.remote !== false) {
    git(work, "remote", "add", "origin", bare);
    git(work, "push", "-u", "origin", "main");
  }
  return { root, bare, work };
}
function leaveWork(work: string) {
  writeFileSync(join(work, "README.md"), "# Projeto\n\nAlterado e não commitado.\n");
  writeFileSync(join(work, "novo.txt"), "arquivo novo\n");
  mkdirSync(join(work, "build"), { recursive: true });
  writeFileSync(join(work, "build", "saida.bin"), "artefato de build\n");
  writeFileSync(join(work, "erro.log"), "log\n");
}

describe("Trabalho em Git que ainda não está no remoto", () => {
  it("mede alterações sem commit e commits sem push, ignorando o que o .gitignore exclui", async () => {
    const plain = await tempDir();
    expect(await repoWork(plain)).toBeUndefined();

    const { work } = await repoWithRemote();
    expect(await repoWork(work)).toMatchObject({
      branch: "main",
      remote: "origin",
      dirty: 0,
      unpushed: 0,
    });
    leaveWork(work);
    // README.md changed and novo.txt is new; build/ and *.log are ignored.
    expect(await repoWork(work)).toMatchObject({ dirty: 2, unpushed: 0 });
    git(work, "add", "-A");
    git(work, "commit", "-m", "trabalho");
    expect(await repoWork(work)).toMatchObject({ dirty: 0, unpushed: 1 });

    const local = await repoWithRemote({ remote: false });
    expect(await repoWork(local.work)).toMatchObject({ remote: "", unpushed: 1 });
  }, 90_000);

  it("salva tudo numa branch própria sem tocar na pasta, no índice nem na branch de trabalho", async () => {
    const { bare, work } = await repoWithRemote();
    leaveWork(work);
    git(work, "add", "novo.txt");
    const headBefore = git(work, "rev-parse", "HEAD");
    const statusBefore = git(work, "status", "--porcelain");
    const stagedBefore = git(work, "diff", "--cached", "--name-only");

    const saved = await autosave((await repoWork(work))!);
    expect(saved).toMatchObject({ branch: "codebit-autosave/main", unchanged: false });
    // The remote branch holds the work as it was on disk.
    expect(git(bare, "show", "codebit-autosave/main:README.md")).toContain(
      "Alterado e não commitado.",
    );
    expect(git(bare, "show", "codebit-autosave/main:novo.txt")).toBe("arquivo novo");
    expect(git(bare, "ls-tree", "-r", "--name-only", "codebit-autosave/main").split("\n")).toEqual(
      [".gitignore", "README.md", "novo.txt"],
    );
    expect(git(bare, "log", "-1", "--format=%s", "codebit-autosave/main")).toBe(
      "codebit: salvamento automático antes do desligamento da VM",
    );
    expect(git(bare, "rev-parse", "codebit-autosave/main")).toBe(saved.commit);
    // The working branch on the remote and everything local stayed as it was.
    expect(git(bare, "rev-parse", "main")).toBe(headBefore);
    expect(git(work, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(work, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(work, "status", "--porcelain")).toBe(statusBefore);
    expect(git(work, "diff", "--cached", "--name-only")).toBe(stagedBefore);
    expect(existsSync(join(work, ".git", "codebit-autosave.index"))).toBe(false);
    expect(() => git(work, "rev-parse", "--verify", "refs/codebit/autosave-anterior")).toThrow();

    // Nothing new: no second commit.
    const again = await autosave((await repoWork(work))!);
    expect(again).toMatchObject({ commit: saved.commit, unchanged: true });

    // More work: the new save continues from the previous one, without force.
    writeFileSync(join(work, "novo.txt"), "arquivo novo, segunda versão\n");
    const next = await autosave((await repoWork(work))!);
    expect(next.unchanged).toBe(false);
    expect(next.commit).not.toBe(saved.commit);
    expect(git(bare, "rev-list", "--parents", "-n", "1", "codebit-autosave/main").split(" ")).toEqual(
      [next.commit, headBefore, saved.commit],
    );
    expect(git(bare, "show", "codebit-autosave/main:novo.txt")).toBe(
      "arquivo novo, segunda versão",
    );
  }, 90_000);

  it("envia commits sem push como estão e recusa com erro sem credenciais quando o remoto falha", async () => {
    const { bare, work } = await repoWithRemote();
    writeFileSync(join(work, "feito.txt"), "commitado, não enviado\n");
    git(work, "add", "-A");
    git(work, "commit", "-m", "feat: trabalho commitado");
    const head = git(work, "rev-parse", "HEAD");
    const saved = await autosave((await repoWork(work))!);
    // A clean tree needs no extra commit: the autosave branch points at HEAD.
    expect(saved).toMatchObject({ commit: head, unchanged: false });
    expect(git(bare, "rev-parse", "codebit-autosave/main")).toBe(head);
    expect(git(bare, "log", "-1", "--format=%s", "main")).toBe("inicial");
    // The commits are safe now, so they no longer count as work at risk.
    expect(await repoWork(work)).toMatchObject({ dirty: 0, unpushed: 0 });

    const broken = await repoWithRemote();
    leaveWork(broken.work);
    git(broken.work, "remote", "set-url", "origin", "https://usuario:segredo123@127.0.0.1:1/x.git");
    const failure = await autosave((await repoWork(broken.work))!, {
      pushTimeoutMs: 15_000,
    }).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure!.message).not.toContain("segredo123");
    expect(gitErrorText("fatal: unable to access 'https://u:tok3n@github.com/a/b.git/'")).toBe(
      "fatal: unable to access 'https://***@github.com/a/b.git/'",
    );
    await expect(autosave({ ...(await repoWork(broken.work))!, remote: "" })).rejects.toThrow(
      /não tem remoto/,
    );
  }, 90_000);
});

describe("Salvamento antes do desligamento da VM (server.prepareShutdown)", () => {
  const crypto: CryptoBox = {
    isAvailable: () => true,
    encrypt: (v) => Buffer.from(v, "utf8").toString("base64"),
    decrypt: (v) => Buffer.from(v, "base64").toString("utf8"),
  };
  const fakeInstallation = (agent: AgentId): Installation => ({
    agent,
    path: FIXTURE,
    command: process.execPath,
    args: [FIXTURE, agent],
    version: "1.0.0",
  });
  async function setup(mode: "headless" | "desktop" = "headless") {
    const data = await tempDir("codebit-dados-");
    const store = new Store(data);
    cleanups.push(() => store.close());
    const rt = new Runtime(store, () => {}, () => undefined);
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
      mode,
      startedAt: Date.now(),
      store,
      runtime: rt,
      crypto,
      emit: () => {},
    });
    cleanups.push(() => rpc.closeTerminals());
    return { store, rt, rpc };
  }
  // A trusted project with one idle conversation, as after a day of work.
  async function projectIn(rt: Runtime, store: Store, work: string, trusted = true) {
    const project = await rt.project(work);
    store.put<Project>("project", { ...project, trusted });
    const task = await rt.createTask({ projectId: project.id, title: "trabalho", agent: "codex" });
    return { project, task };
  }
  const save = async (rpc: { handle: (m: string, a?: any) => Promise<any> }, args: any = {}) =>
    ((await rpc.handle("server.prepareShutdown", args)) as { git: GitSaveReport[] }).git;
  const notes = (store: Store, task: Task) =>
    store
      .entries(task.id)
      .filter((e: Entry) => e.kind === "activity" || e.kind === "warning")
      .map((e: Entry) => `${e.kind}: ${e.text}`);

  it("o agente faz o commit e o push na branch de trabalho, como se o usuário tivesse pedido", async () => {
    const { store, rt, rpc } = await setup();
    const { bare, work } = await repoWithRemote();
    const { task } = await projectIn(rt, store, work);
    leaveWork(work);
    process.env.CODEBIT_FIXTURE_GIT_SAVE = "commit";

    const reports = await save(rpc);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      project: "trabalho",
      branch: "main",
      dirty: 2,
      unpushed: 0,
      result: "agente",
    });
    expect(reports[0].savedTo).toBeUndefined();
    // The commit is on the working branch of the remote, not on a side branch.
    expect(git(bare, "log", "-1", "--format=%s", "main")).toBe(
      "feat: salva o trabalho antes do desligamento",
    );
    expect(git(bare, "show", "main:novo.txt")).toBe("arquivo novo");
    expect(git(bare, "branch", "--list", "codebit-autosave/*")).toBe("");
    expect(reports[0].commit).toBe(git(bare, "rev-parse", "--short=7", "main"));
    expect(await repoWork(work)).toMatchObject({ dirty: 0, unpushed: 0 });
    expect(notes(store, task)).toEqual([
      `activity: Antes do desligamento da VM, o trabalho deste repositório foi commitado e enviado por um agente (main · ${reports[0].commit}).`,
    ]);

    // Asked again with nothing pending: nothing to report, no agent turn.
    expect(await save(rpc)).toEqual([]);
  }, 90_000);

  it("o que o agente não enviou vai para a branch codebit-autosave, sem mexer na branch de trabalho", async () => {
    const { store, rt, rpc } = await setup();
    const idle = await repoWithRemote();
    const a = await projectIn(rt, store, idle.work);
    leaveWork(idle.work);
    const half = await repoWithRemote();
    const b = await projectIn(rt, store, half.work);
    leaveWork(half.work);

    // The agent answers without doing anything.
    delete process.env.CODEBIT_FIXTURE_GIT_SAVE;
    let reports = await save(rpc);
    const first = reports.find((r) => r.path === a.project.path)!;
    expect(first).toMatchObject({
      result: "autosave",
      savedTo: "codebit-autosave/main",
      detail: "o agente terminou sem enviar o trabalho",
    });
    expect(git(idle.bare, "log", "-1", "--format=%s", "main")).toBe("inicial");
    expect(git(idle.bare, "show", "codebit-autosave/main:novo.txt")).toBe("arquivo novo");
    expect(notes(store, a.task)[0]).toMatch(
      /^activity: Antes do desligamento da VM, o trabalho não enviado deste repositório foi salvo na branch codebit-autosave\/main \([0-9a-f]{7}\); a branch main não foi alterada\. Motivo: o agente terminou sem enviar o trabalho\.$/,
    );

    // The agent commits but the push does not happen: its commit is saved too.
    process.env.CODEBIT_FIXTURE_GIT_SAVE = "commit-only";
    writeFileSync(join(half.work, "mais.txt"), "outra alteração\n");
    reports = await save(rpc);
    const second = reports.find((r) => r.path === b.project.path)!;
    expect(second).toMatchObject({
      result: "autosave",
      savedTo: "codebit-autosave/main",
      detail: "o agente fez o commit, mas o push não passou",
    });
    expect(git(half.bare, "log", "-1", "--format=%s", "main")).toBe("inicial");
    expect(git(half.bare, "show", "codebit-autosave/main:mais.txt")).toBe("outra alteração");
    expect(git(half.bare, "log", "--format=%s", "codebit-autosave/main")).toContain(
      "feat: salva o trabalho antes do desligamento",
    );
  }, 90_000);

  it("não deixa um agente lento, uma conversa ativa ou um projeto não confiável impedirem o salvamento", async () => {
    const { store, rt, rpc } = await setup();
    const slow = await repoWithRemote();
    const a = await projectIn(rt, store, slow.work);
    leaveWork(slow.work);
    process.env.CODEBIT_FIXTURE_GIT_SAVE = "slow";
    const started = Date.now();
    let reports = await save(rpc, { agentSec: 0.6 });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(reports.find((r) => r.path === a.project.path)).toMatchObject({
      result: "autosave",
      detail: "o agente não terminou a tempo",
    });

    // A conversation still working there: no second agent in the same folder.
    process.env.CODEBIT_FIXTURE_GIT_SAVE = "commit";
    const busy = await repoWithRemote();
    const b = await projectIn(rt, store, busy.work);
    leaveWork(busy.work);
    store.put<Task>("task", { ...rt.task(b.task.id), status: "running" });
    const untrusted = await repoWithRemote();
    const c = await projectIn(rt, store, untrusted.work, false);
    leaveWork(untrusted.work);
    reports = await save(rpc);
    expect(reports.find((r) => r.path === b.project.path)).toMatchObject({
      result: "autosave",
      detail: "havia uma conversa trabalhando neste repositório",
    });
    expect(reports.find((r) => r.path === c.project.path)).toMatchObject({
      result: "autosave",
      detail: "o projeto não é confiável para agentes",
    });
    // No agent ran in either of them: their working branches were not touched.
    expect(git(busy.bare, "log", "-1", "--format=%s", "main")).toBe("inicial");
    expect(git(untrusted.bare, "log", "-1", "--format=%s", "main")).toBe("inicial");
    expect(git(busy.work, "log", "-1", "--format=%s")).toBe("inicial");
  }, 90_000);

  it("avisa quando não há para onde enviar e só roda no servidor da nuvem", async () => {
    const { store, rt, rpc } = await setup();
    const local = await repoWithRemote({ remote: false });
    const { task } = await projectIn(rt, store, local.work);
    leaveWork(local.work);
    process.env.CODEBIT_FIXTURE_GIT_SAVE = "commit";
    const reports = await save(rpc);
    expect(reports).toEqual([
      expect.objectContaining({
        result: "sem-remoto",
        detail: "o repositório não tem remoto configurado",
      }),
    ]);
    expect(notes(store, task)).toEqual([
      "warning: Antes do desligamento da VM não foi possível salvar o trabalho não enviado deste repositório (2 arquivo(s) alterado(s), 1 commit(s) sem push): o repositório não tem remoto configurado.",
    ]);
    // Nothing was committed on its own in a repository that cannot be pushed.
    expect(git(local.work, "log", "-1", "--format=%s")).toBe("inicial");

    const desktop = await setup("desktop");
    await expect(desktop.rpc.handle("server.prepareShutdown", {})).rejects.toThrow(
      /apenas no servidor da nuvem/,
    );
    const prompt = gitSavePrompt((await repoWork(local.work))!);
    expect(prompt).toContain("O Codebit vai desligar esta VM agora");
    expect(prompt).toContain("não use --force");
  }, 90_000);
});

describe("Pedido de salvamento feito pelo stop.sh (cloud/colab/prepare_shutdown.py)", () => {
  const servers: Server[] = [];
  const children: ChildProcess[] = [];
  afterEach(async () => {
    for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });
  // The two endpoints of codebit-server the script uses.
  async function fakeServer(answer: (body: any, auth: string) => { status?: number; body: any }) {
    const calls: { body: any; auth: string }[] = [];
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/health") {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        const auth = String(req.headers.authorization || "");
        calls.push({ body, auth });
        const out = answer(body, auth);
        res.writeHead(out.status ?? 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out.body));
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    return { calls, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }
  function run(dir: string, env: Record<string, string>) {
    let out = "";
    const child = spawn(PYTHON, ["-u", PREPARE], {
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        CODEBIT_STATE_DIR: dir,
        CODEBIT_VM_ENV: join(dir, "sem-vm-env"),
        CODEBIT_VM_JOURNAL: join(dir, "journal.log"),
        CODEBIT_SERVER_TOKEN_FILE: join(dir, "server.token"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    children.push(child);
    child.stdout?.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => (out += d.toString("utf8")));
    return new Promise<{ code: number; out: string; journal: string }>((done) =>
      child.on("close", (code) =>
        done({
          code: code ?? -1,
          out,
          journal: existsSync(join(dir, "journal.log"))
            ? readFileSync(join(dir, "journal.log"), "utf8")
            : "",
        }),
      ),
    );
  }

  it("mostra e registra no diário o que aconteceu com cada repositório", async () => {
    const dir = await tempDir("codebit-prep-");
    writeFileSync(join(dir, "server.token"), "token-local\n");
    const reports: GitSaveReport[] = [
      { project: "Pokecube", path: "/w/poke", branch: "main", dirty: 3, unpushed: 0, result: "agente", commit: "abc1234" },
      { project: "Arcane", path: "/w/arcane", branch: "dev", dirty: 1, unpushed: 2, result: "autosave", savedTo: "codebit-autosave/dev", commit: "def5678", detail: "o agente não terminou a tempo" },
      { project: "Solto", path: "/w/solto", branch: "", dirty: 4, unpushed: 1, result: "sem-remoto", detail: "o repositório não tem remoto configurado" },
    ];
    const server = await fakeServer(() => ({ body: { ok: true, result: { git: reports } } }));
    const res = await run(dir, { CODEBIT_SERVER_BASE: server.base, CODEBIT_GIT_SAVE_MAX_SEC: "120" });
    expect(server.calls).toEqual([
      {
        auth: "Bearer token-local",
        body: { method: "server.prepareShutdown", args: { maxSec: 120 } },
      },
    ]);
    expect(res.out).toContain("[git] Pokecube (main): commit e push feitos por um agente (abc1234).");
    expect(res.out).toContain(
      "[git] Arcane (dev): salvo na branch codebit-autosave/dev (def5678); a branch de trabalho não foi alterada. Motivo: o agente não terminou a tempo.",
    );
    expect(res.out).toContain(
      "[git] Solto (HEAD): NÃO foi salvo — o repositório não tem remoto configurado.",
    );
    expect(res.journal).toMatch(/git-save projeto="Pokecube" branch=main resultado=agente arquivos=3 commits=0/);
    expect(res.journal).toMatch(
      /git-save projeto="Arcane" branch=dev resultado=autosave arquivos=1 commits=2 salvo_em=codebit-autosave\/dev detalhe="o agente não terminou a tempo"/,
    );
    expect(res.journal).toMatch(/git-save projeto="Solto" branch=HEAD resultado=sem-remoto/);
    // Something was left unsaved.
    expect(res.code).toBe(2);

    const clean = await fakeServer(() => ({ body: { ok: true, result: { git: [] } } }));
    const none = await run(await tempDirWithToken(), { CODEBIT_SERVER_BASE: clean.base });
    expect(none.code).toBe(0);
    expect(none.out).toContain("Nenhum repositório com trabalho não enviado.");
    expect(none.journal).toMatch(/git-save ok repositorios=0/);
  }, 90_000);
  async function tempDirWithToken() {
    const dir = await tempDir("codebit-prep-");
    writeFileSync(join(dir, "server.token"), "token-local");
    return dir;
  }

  it("nunca impede o desligamento: sem servidor, sem token, desligado ou com servidor antigo", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", () => r()));
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((r) => closed.close(() => r(undefined)));

    const down = await run(await tempDirWithToken(), { CODEBIT_SERVER_BASE: dead });
    expect(down.code).toBe(0);
    expect(down.out).toContain("codebit-server fora do ar");
    expect(down.journal).toMatch(/git-save indisponivel motivo=servidor-fora/);

    const noToken = await run(await tempDir("codebit-prep-"), { CODEBIT_SERVER_BASE: dead });
    expect(noToken.code).toBe(0);
    expect(noToken.journal).toMatch(/motivo=sem-token/);

    const off = await run(await tempDirWithToken(), {
      CODEBIT_SERVER_BASE: dead,
      CODEBIT_GIT_SAVE: "0",
    });
    expect(off.code).toBe(0);
    expect(off.out).toContain("desligado");
    expect(off.journal).toBe("");

    // A server from before this feature answers that it does not know the call.
    const old = await fakeServer(() => ({
      status: 400,
      body: { ok: false, error: "Método não permitido: server.prepareShutdown" },
    }));
    const refused = await run(await tempDirWithToken(), { CODEBIT_SERVER_BASE: old.base });
    expect(refused.code).toBe(0);
    expect(refused.out).toContain("O servidor não fez o salvamento");
    expect(refused.journal).toMatch(/git-save indisponivel motivo=recusado/);
    rmSync(join(tmpdir(), "nao-existe"), { force: true });
  }, 90_000);
});
