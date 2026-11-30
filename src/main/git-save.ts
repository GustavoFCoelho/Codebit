import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";

// Work in a Git repository that would be lost with an ephemeral VM: files not
// yet committed and commits no remote branch has. Before the VM shuts down,
// Codebit first asks an agent to commit and push as the user would have asked;
// whatever is still pending after that is saved here, mechanically, to a branch
// of its own. The mechanical save never touches the work tree, the index or the
// current branch, so it cannot leave half-done work on the user's branch.

export interface RepoWork {
  path: string;
  // Empty on a detached HEAD.
  branch: string;
  // Empty in a repository without commits.
  head: string;
  // Empty when the repository has no remote: nothing can be pushed.
  remote: string;
  // Changed and untracked files (ignored files do not count).
  dirty: number;
  // Commits on HEAD that no remote branch has.
  unpushed: number;
}
export const workPending = (w: RepoWork) => w.dirty > 0 || w.unpushed > 0;

export interface AutosaveResult {
  // The remote branch that received the save, without "refs/heads/".
  branch: string;
  commit: string;
  // Nothing new since the previous save: no commit was pushed.
  unchanged: boolean;
}

// What the agent is asked right before the VM goes away: the same "commit and
// push" the user would have asked for, with nobody there to approve anything.
export function gitSavePrompt(work: RepoWork) {
  return [
    "O Codebit vai desligar esta VM agora e o disco dela será apagado.",
    `Este repositório (${work.path}) tem trabalho que ainda não está no remoto: ${work.dirty} arquivo(s) com alterações sem commit e ${work.unpushed} commit(s) sem push${work.branch ? ` na branch ${work.branch}` : ""}.`,
    'Faça agora o que o usuário pediria com "commit e push":',
    "1. Veja o que mudou com `git status` e `git diff`.",
    "2. Faça commit do trabalho legítimo, com uma mensagem clara no padrão do histórico do repositório. Deixe de fora segredos, arquivos temporários e artefatos de build (ajuste o .gitignore se for preciso).",
    `3. Envie a branch atual com \`git push\` (use \`git push -u ${work.remote} <branch>\` se ela ainda não existir no remoto).`,
    "Limites: não reescreva o histórico, não use --force, não troque de branch, não descarte alterações, não abra pull request e não rode builds ou testes demorados. Se o push for recusado, não insista: diga o motivo em uma frase.",
    "Seja rápido: há poucos minutos, e ninguém está disponível para aprovar pedidos.",
  ].join("\n");
}

// A remote URL may carry credentials: never let one reach a log or the screen.
export function gitErrorText(text: string) {
  return (
    text
      .replace(/:\/\/[^@\/\s]+@/g, "://***@")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(" ")
      .slice(0, 400) || "erro do git sem mensagem"
  );
}

function git(
  cwd: string,
  args: string[],
  opts: { timeoutMs?: number; env?: Record<string, string> } = {},
) {
  return new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: opts.timeoutMs ?? 30_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          // Never wait for a password nobody will type.
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
          ...opts.env,
        },
      },
      (error, stdout, stderr) =>
        done({
          code: error ? (typeof (error as any).code === "number" ? (error as any).code : 1) : 0,
          out: String(stdout).trim(),
          err: String(stderr).trim() || (error ? error.message : ""),
        }),
    );
  });
}

// What a folder has that is not on a remote yet; undefined when it is not a
// Git work tree.
export async function repoWork(path: string): Promise<RepoWork | undefined> {
  const inside = await git(path, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.code !== 0 || inside.out !== "true") return undefined;
  const head = (await git(path, ["rev-parse", "-q", "--verify", "HEAD"])).out;
  const branch = (await git(path, ["symbolic-ref", "-q", "--short", "HEAD"])).out;
  const remotes = (await git(path, ["remote"])).out.split(/\r?\n/).filter(Boolean);
  const status = await git(path, ["status", "--porcelain"], { timeoutMs: 120_000 });
  const unpushed = head
    ? Number(
        (await git(path, ["rev-list", "--count", "HEAD", "--not", "--remotes"])).out,
      ) || 0
    : 0;
  return {
    path,
    branch,
    head,
    remote: remotes.includes("origin") ? "origin" : (remotes[0] ?? ""),
    dirty: status.code === 0 ? status.out.split(/\r?\n/).filter(Boolean).length : 0,
    unpushed,
  };
}

// Saves everything the repository has (committed or not, ignored files aside)
// as one commit on the remote branch codebit-autosave/<branch>. Each save has
// the previous one as a parent, so earlier saves stay reachable and the push
// never needs force.
export async function autosave(
  work: RepoWork,
  opts: { pushTimeoutMs?: number } = {},
): Promise<AutosaveResult> {
  const { path, remote } = work;
  if (!remote) throw new Error("O repositório não tem remoto configurado.");
  const pushTimeoutMs = opts.pushTimeoutMs ?? 120_000;
  const name = (work.branch || "sem-branch").replace(/[^\w./-]+/g, "-");
  const branch = `codebit-autosave/${name}`;
  const ref = `refs/heads/${branch}`;
  const previousRef = "refs/codebit/autosave-anterior";
  const gitDir = (await git(path, ["rev-parse", "--absolute-git-dir"])).out;
  if (!gitDir) throw new Error("Pasta .git não encontrada.");
  const index = join(gitDir, "codebit-autosave.index");
  const env = { GIT_INDEX_FILE: index };
  try {
    // The tree as it is on disk, built in an index of its own.
    await rm(index, { force: true });
    if (work.head) {
      const read = await git(path, ["read-tree", "HEAD"], { env });
      if (read.code !== 0) throw new Error(gitErrorText(read.err));
    }
    const add = await git(path, ["add", "-A"], { env, timeoutMs: 300_000 });
    if (add.code !== 0) throw new Error(gitErrorText(add.err));
    const tree = (await git(path, ["write-tree"], { env })).out;
    if (!tree) throw new Error("Não foi possível montar a árvore do salvamento.");

    await git(path, ["update-ref", "-d", previousRef]);
    const fetched = await git(
      path,
      ["fetch", "--quiet", "--no-tags", remote, `+${ref}:${previousRef}`],
      { timeoutMs: pushTimeoutMs },
    );
    const previous =
      fetched.code === 0
        ? (await git(path, ["rev-parse", "-q", "--verify", previousRef])).out
        : "";
    const treeOf = async (commit: string) =>
      (await git(path, ["rev-parse", "-q", "--verify", `${commit}^{tree}`])).out;
    if (
      previous &&
      (await treeOf(previous)) === tree &&
      (!work.head ||
        (await git(path, ["merge-base", "--is-ancestor", work.head, previous])).code === 0)
    )
      return { branch, commit: previous, unchanged: true };

    let commit = work.head;
    if (!work.head || previous || (await treeOf(work.head)) !== tree) {
      const identity: Record<string, string> = (
        await git(path, ["config", "user.email"])
      ).out
        ? {}
        : {
            GIT_AUTHOR_NAME: "Codebit",
            GIT_AUTHOR_EMAIL: "codebit@users.noreply.github.com",
            GIT_COMMITTER_NAME: "Codebit",
            GIT_COMMITTER_EMAIL: "codebit@users.noreply.github.com",
          };
      const made = await git(
        path,
        [
          "commit-tree",
          tree,
          ...(work.head ? ["-p", work.head] : []),
          ...(previous ? ["-p", previous] : []),
          "-m",
          [
            "codebit: salvamento automático antes do desligamento da VM",
            "",
            `Branch de origem: ${work.branch || "(HEAD destacado)"}`,
            `Arquivos com alterações não commitadas: ${work.dirty}`,
            `Commits sem push: ${work.unpushed}`,
          ].join("\n"),
        ],
        { env: identity },
      );
      if (made.code !== 0 || !made.out) throw new Error(gitErrorText(made.err));
      commit = made.out;
    }
    const pushed = await git(path, ["push", "--quiet", remote, `${commit}:${ref}`], {
      timeoutMs: pushTimeoutMs,
    });
    if (pushed.code === 0) return { branch, commit, unchanged: false };
    // The branch exists on the remote but could not be read to continue from
    // it: a branch with a name of its own still saves the work, without force.
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    const unique = `${branch}-${stamp}`;
    const again = await git(
      path,
      ["push", "--quiet", remote, `${commit}:refs/heads/${unique}`],
      { timeoutMs: pushTimeoutMs },
    );
    if (again.code !== 0) throw new Error(gitErrorText(pushed.err));
    return { branch: unique, commit, unchanged: false };
  } finally {
    await rm(index, { force: true }).catch(() => {});
    await git(path, ["update-ref", "-d", previousRef]);
  }
}
