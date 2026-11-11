import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  Artifact,
  Entry,
  Project,
  SavedPrompt,
  Settings,
  Task,
  UserSecret,
} from "../shared/types";
import { defaultGuidelines } from "../shared/types";
import type { ReviewRun } from "../shared/reviewer";
export class Store {
  db: DatabaseSync;
  constructor(public root: string) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(join(root, "codebit.sqlite"));
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL, PRIMARY KEY(kind,id)); PRAGMA user_version=1;" +
        // Chat reads run on every streamed update; look entries up by task.
        "CREATE INDEX IF NOT EXISTS records_task ON records(kind, json_extract(data, '$.taskId'));",
    );
    for (const t of this.all<Task>("task"))
      // Background work ended with the app, like any running turn.
      if (["running", "waiting", "queued"].includes(t.status) || t.background) {
        t.status = "interrupted";
        delete t.background;
        this.put("task", t);
      }
    this.retireDelegation();
    for (const review of this.all<ReviewRun>("review")) {
      if (review.status !== "running") continue;
      review.status = "interrupted";
      review.endedAt = new Date().toISOString();
      this.put("review", review);
      const task = this.all<Task>("task").find(t => t.id === review.taskId);
      if (task?.review?.id === review.id) this.put("task", { ...task, review, status: "interrupted" });
    }
    this.dropTeams();
  }
  // Retire configuration without destroying conversations or prior reports.
  private retireDelegation() {
    for (const task of this.all<any>("task")) {
      if (!task.subagents && !task.coordination && !task.coordinationRun) continue;
      this.put("retired-agent-config", { id: task.id, subagents: task.subagents, coordination: task.coordination });
      if (task.coordinationRun) {
        const run = task.coordinationRun;
        if (["planning", "working", "reviewing", "integrating"].includes(run.status)) {
          run.status = "interrupted";
          run.endedAt = new Date().toISOString();
        }
        this.put("coordination", run);
      }
      delete task.subagents;
      delete task.coordination;
      delete task.coordinationRun;
      this.put("task", task);
    }
    const settings = this.all<any>("settings").find(s => s.id === "main");
    if (settings && (settings.defaultSubagents || settings.syncSubagents !== undefined || settings.professions)) {
      this.put("retired-agent-config", { id: "settings", defaultSubagents: settings.defaultSubagents, syncSubagents: settings.syncSubagents, professions: settings.professions });
      delete settings.defaultSubagents;
      delete settings.syncSubagents;
      delete settings.professions;
      this.put("settings", settings);
    }
  }
  // Team conversations and specialists were removed on 2026-11-05. A team
  // conversation goes on as a conversation of one agent: its coordinator,
  // or its first member, with the session it had; one without a session
  // gets the conversation's history with its next message. Their turn
  // records and proposals go away; the messages stay, with their authors.
  private dropTeams() {
    for (const t of this.all<any>("task")) {
      if (!t.team && !t.experts && !t.pendingTeam) continue;
      const members: any[] = t.team?.members ?? [];
      const kept = members.find((m) => m.lead) ?? members[0];
      if (kept)
        Object.assign(t, {
          agent: kept.agent,
          model: kept.model ?? "",
          effort: kept.effort ?? "",
          nativeId: kept.nativeId,
          ...(kept.nativeId ? {} : { contextPending: true }),
        });
      delete t.team;
      delete t.experts;
      delete t.pendingTeam;
      this.put("task", t);
    }
    this.db.exec(
      "DELETE FROM records WHERE kind='turn'; DELETE FROM records WHERE kind='entry' AND json_extract(data, '$.kind')='handoff';",
    );
    const settings = this.all<any>("settings").find((x) => x.id === "main");
    if (settings && (settings.teamTemplates || settings.teamModel)) {
      delete settings.teamTemplates;
      delete settings.teamModel;
      this.put("settings", settings);
    }
  }
  all<T>(kind: string): T[] {
    return (
      this.db
        .prepare("SELECT data FROM records WHERE kind=? ORDER BY rowid")
        .all(kind) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  get<T>(kind: string, id: string): T {
    const row = this.db
      .prepare("SELECT data FROM records WHERE kind=? AND id=?")
      .get(kind, id) as { data: string } | undefined;
    if (!row) throw new Error("Registro não encontrado.");
    return JSON.parse(row.data);
  }
  put<T extends { id: string }>(kind: string, value: T): T {
    this.db
      .prepare(
        "INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data",
      )
      .run(kind, value.id, JSON.stringify(value));
    return value;
  }
  delete(kind: string, id: string) {
    this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, id);
  }
  private byTask<T>(kind: string, taskId: string): T[] {
    return (
      this.db
        .prepare(
          "SELECT data FROM records WHERE kind=? AND json_extract(data, '$.taskId')=? ORDER BY rowid",
        )
        .all(kind, taskId) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  entries(taskId: string): Entry[] {
    return this.byTask("entry", taskId);
  }
  artifacts(taskId: string): Artifact[] {
    return this.byTask("artifact", taskId);
  }
  settings(): Settings {
    const defaults: Settings = {
      cliPaths: {},
      comfyUrl: "http://127.0.0.1:8188",
      defaultModels: {
        codex: "",
        claude: "",
        devin: "",
        antigravity: "",
        deepseek: "deepseek-flash",
        venice: "",
      },
      mcp: [],
      workflows: [],
      guidelines: defaultGuidelines,
    };
    try {
      const saved = this.get<Settings>("settings", "main");
      return {
        ...saved,
        defaultModels: { ...defaults.defaultModels, ...saved.defaultModels },
        // Settings saved before guidelines existed get the default ones.
        guidelines: saved.guidelines ?? defaults.guidelines,
      };
    } catch {
      return defaults;
    }
  }
  saveSettings(value: Settings) {
    const { hasOpenAIKey, ...safe } = value;
    this.put("settings", { ...safe, id: "main" });
  }
  secret(name: string): string | undefined {
    try {
      return this.get<{ data: string }>("secret", name).data;
    } catch {
      return undefined;
    }
  }
  setSecret(name: string, data: string) {
    this.put("secret", { id: name, data });
  }
  snapshot() {
    return {
      projects: this.all<Project>("project"),
      tasks: this.all<Task>("task").sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ),
      prompts: this.all<SavedPrompt>("prompt").sort((a, b) =>
        a.name.localeCompare(b.name, "pt-BR"),
      ),
      secrets: this.all<UserSecret>("user-secret").sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    };
  }
  close() {
    this.db.close();
  }
}
