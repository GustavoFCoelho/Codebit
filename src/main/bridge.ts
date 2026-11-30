import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import type { Runtime } from "./runtime";
import { discordToolNames } from "./discord-tools";
import { validateOrchestratorCall } from "./orchestrator";
import { validateBrowserCall } from "./browser-tools";
// hook: Antigravity CLI's tool hook, keyed by session instead of task.
export type BridgeKind =
  | "images"
  | "social"
  | "discord"
  | "skills"
  | "orchestrator"
  | "browser"
  | "project"
  | "hook";
const socialTools = ["social_accounts", "instagram_publish", "linkedin_publish", "patreon_publish"];
const skillTools = ["skills_list", "skill_read", "skill_file"];
const projectTools = ["project_deliver", "project_deliveries"];
function validate(kind: BridgeKind, args: any) {
  if (kind === "orchestrator") {
    validateOrchestratorCall(args);
    return;
  }
  if (kind === "browser") {
    validateBrowserCall(args);
    return;
  }
  if (kind === "project") {
    const a = args?.args ?? {};
    const text = (v: unknown, max: number) =>
      v === undefined || (typeof v === "string" && v.length <= max);
    if (
      !projectTools.includes(args?.tool) ||
      typeof a !== "object" ||
      Array.isArray(a) ||
      !text(a.file, 2000) ||
      !text(a.name, 200) ||
      !text(a.note, 2000) ||
      (a.kind !== undefined && !["entrega", "peca", "script"].includes(a.kind))
    )
      throw new Error("Chamada de entrega inválida.");
    return;
  }
  if (kind === "skills") {
    const a = args?.args ?? {};
    if (
      !skillTools.includes(args?.tool) ||
      typeof a !== "object" ||
      Array.isArray(a) ||
      (a.id !== undefined && (typeof a.id !== "string" || a.id.length > 200)) ||
      (a.path !== undefined && (typeof a.path !== "string" || a.path.length > 500))
    )
      throw new Error("Chamada de skill inválida.");
    return;
  }
  if (kind === "hook") {
    if (
      typeof args?.toolCall?.name !== "string" &&
      args?.hookEventName !== "Stop"
    )
      throw new Error("Chamada de ferramenta inválida.");
    return;
  }
  // The arguments themselves are checked by the Discord service.
  if (kind === "discord") {
    if (
      !discordToolNames.includes(args?.tool) ||
      typeof (args.args ?? {}) !== "object" ||
      Array.isArray(args.args)
    )
      throw new Error("Chamada do Discord inválida.");
    return;
  }
  if (kind === "social") {
    const a = args?.args ?? {};
    const text = (v: unknown, max: number) =>
      v === undefined || (typeof v === "string" && v.length <= max);
    if (
      !socialTools.includes(args?.tool) ||
      typeof a !== "object" ||
      (a.images !== undefined &&
        (!Array.isArray(a.images) ||
          a.images.length > 10 ||
          a.images.some(
            (i: unknown) => typeof i !== "string" || i.length > 2000,
          ))) ||
      !text(a.caption, 2200) ||
      !text(a.alt_text, 1000) ||
      !text(a.title, 300) ||
      !text(a.text, 60000) ||
      !text(a.audience, 200) ||
      !text(a.kind, 20) ||
      !text(a.alt_text, 1000) ||
      !text(a.text, 60000) ||
      (args?.tool === "linkedin_publish" &&
        (a.text?.length > 3000 || (a.images?.length ?? 0) > 1))
    )
      throw new Error("Parâmetros de publicação inválidos.");
    return;
  }
  if (kind === "images") {
    const text = (v: unknown, max: number) =>
      v === undefined || (typeof v === "string" && v.length <= max);
    const oneOf = (v: unknown, values: string[]) =>
      v === undefined || values.includes(v as string);
    if (
      typeof args.prompt !== "string" ||
      args.prompt.length > 32000 ||
      !text(args.inputImage, 2000) ||
      (args.images !== undefined &&
        (!Array.isArray(args.images) ||
          args.images.length > 10 ||
          args.images.some((i: unknown) => !text(i, 2000) || !i))) ||
      !oneOf(args.aspect, ["square", "landscape", "portrait"]) ||
      !oneOf(args.background, ["auto", "transparent", "opaque"]) ||
      !oneOf(args.outputFormat, ["png", "gif"]) ||
      (args.frameCount !== undefined && (!Number.isInteger(args.frameCount) || args.frameCount < 2 || args.frameCount > 16)) ||
      (args.frameDurationMs !== undefined && (!Number.isInteger(args.frameDurationMs) || args.frameDurationMs < 20 || args.frameDurationMs > 2000 || args.frameDurationMs % 10 !== 0)) ||
      !text(args.saveAs, 1000)
    )
      throw new Error("Parâmetros de imagem inválidos.");
    return;
  }
}
export class ImageBridge {
  private server: Server;
  private tokens = new Map<string, { taskId: string; kind: BridgeKind }>();
  private port = 0;
  constructor(
    private runtime: Runtime,
    private executable: string,
    private script: string,
  ) {
    this.server = createServer(async (req, res) => {
      const grant = this.tokens.get(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
      );
      if (!grant || req.method !== "POST" || req.url !== "/" + grant.kind) {
        res.writeHead(403).end();
        return;
      }
      try {
        let body = "";
        for await (const part of req) {
          body += part;
          if (body.length > 700000)
            throw new Error("Solicitação muito grande.");
        }
        const args = JSON.parse(body);
        validate(grant.kind, args);
        const result =
          grant.kind === "images"
            ? await runtime.imageTool(grant.taskId, args)
            : grant.kind === "social"
              ? await runtime.socialTool(grant.taskId, args)
              : grant.kind === "discord"
                ? await runtime.discordTool(grant.taskId, args)
                : grant.kind === "skills"
                  ? await runtime.skillsTool(grant.taskId, args)
                  : grant.kind === "orchestrator"
                    ? await runtime.orchestratorTool(grant.taskId, args)
                    : grant.kind === "browser"
                      ? await runtime.browserTool(grant.taskId, args)
                      : grant.kind === "project"
                        ? await runtime.projectTool(grant.taskId, args)
                      : grant.kind === "hook"
                        ? await runtime.hookTool(grant.taskId, args)
                        : (() => { throw new Error("Ferramenta removida."); })();
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: (e as Error).message }));
      }
    });
  }
  async start() {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.port = (this.server.address() as any).port;
        resolve();
      });
    });
  }
  // env: extra variables for the helper, such as the role of a session.
  config(
    taskId: string,
    kind: BridgeKind = "images",
    env: Record<string, string> = {},
  ) {
    if (
      ![
        "images",
        "social",
        "discord",
        "skills",
        "orchestrator",
        "browser",
        "project",
        "hook",
      ].includes(kind)
    )
      throw new Error("Ferramenta removida.");
    for (const [key, grant] of this.tokens)
      if (grant.taskId === taskId && grant.kind === kind)
        this.tokens.delete(key);
    const token = randomBytes(32).toString("hex");
    this.tokens.set(token, { taskId, kind });
    return {
      command: this.executable,
      // Devin CLI starts only one of several servers with identical commands.
      args: [this.script, kind],
      env: <Record<string, string>>{
        ELECTRON_RUN_AS_NODE: "1",
        CODEBIT_TOOLS: kind,
        CODEBIT_TOOL_URL: `http://127.0.0.1:${this.port}/${kind}`,
        CODEBIT_TOOL_TOKEN: token,
        ...env,
      },
    };
  }
  revoke(taskId: string) {
    for (const [key, grant] of this.tokens)
      if (grant.taskId === taskId) this.tokens.delete(key);
  }
  close() {
    this.tokens.clear();
    this.server.closeAllConnections();
    this.server.close();
  }
}
