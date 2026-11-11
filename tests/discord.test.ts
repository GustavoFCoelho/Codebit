import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { ImageBridge } from "../src/main/bridge";
import {
  DiscordApi,
  DiscordService,
  discordInviteUrl,
  permissionBits,
  permissionNames,
} from "../src/main/discord";
import { discordRisk, discordTools } from "../src/main/discord-tools";
import { codebitInstructions, mcpFor } from "../src/main/extensions";
import type { Entry, Project } from "../src/shared/types";
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const guild = "100000000000000001";
const general = "200000000000000001";
const category = "200000000000000002";
const mods = "300000000000000001";
const member = "400000000000000001";
// A small Discord: checks the bot token and remembers every change, with
// the audit log reason it came with.
async function fakeDiscord() {
  const state = {
    token: "bot-token",
    bot: true,
    calls: [] as {
      method: string;
      path: string;
      body?: any;
      reason?: string;
    }[],
    limited: 0,
  };
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    let text = "";
    for await (const part of req) text += part;
    const body = text ? JSON.parse(text) : undefined;
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bot ${state.token}`)
      return json({ message: "401: Unauthorized", code: 0 }, 401);
    const path = url.pathname.replace(/^\/api\/v10/, "");
    const reason = req.headers["x-audit-log-reason"];
    if (req.method !== "GET")
      state.calls.push({
        method: req.method!,
        path,
        body,
        reason: reason ? decodeURIComponent(String(reason)) : undefined,
      });
    const route = `${req.method} ${path}`;
    if (route === "GET /users/@me")
      return json({ id: "900", username: "forja-bot", bot: state.bot });
    if (route === "GET /applications/@me")
      return json({ id: "901", name: "Forja", flags: 1 << 15 });
    if (route === "GET /users/@me/guilds")
      return json([
        {
          id: guild,
          name: "Forja",
          approximate_member_count: 42,
          permissions: String((1 << 4) | (1 << 28)),
        },
      ]);
    if (route === `GET /guilds/${guild}`)
      return json({
        id: guild,
        name: "Forja",
        owner_id: "1",
        approximate_member_count: 42,
        verification_level: 1,
        roles: [
          { id: guild, name: "@everyone", position: 0, permissions: "1024" },
          {
            id: mods,
            name: "Moderação",
            position: 2,
            color: 0x5865f2,
            permissions: String((1 << 1) | (1 << 2)),
          },
        ],
      });
    if (route === `GET /guilds/${guild}/roles`)
      return json([
        { id: guild, name: "@everyone", position: 0, permissions: "1024" },
        { id: mods, name: "Moderação", position: 2, permissions: "6" },
      ]);
    if (route === `GET /guilds/${guild}/channels`)
      return json([
        {
          id: general,
          guild_id: guild,
          name: "geral",
          type: 0,
          position: 0,
          parent_id: category,
          permission_overwrites: [
            { id: guild, type: 0, allow: "0", deny: "1024" },
          ],
        },
        {
          id: category,
          guild_id: guild,
          name: "Comunidade",
          type: 4,
          position: 0,
        },
      ]);
    if (route === `GET /channels/${general}`)
      return json({ id: general, guild_id: guild, name: "geral", type: 0 });
    if (route === `GET /users/${member}`)
      return json({ id: member, username: "spammer" });
    if (route === `POST /guilds/${guild}/channels`) {
      // The first creation meets a rate limit, as Discord does.
      if (state.limited++ === 0)
        return json({ message: "rate limited", retry_after: 0.01 }, 429);
      return json({ id: "200000000000000009", guild_id: guild, ...body });
    }
    if (route === `PUT /guilds/${guild}/bans/${member}`) {
      res.writeHead(204).end();
      return;
    }
    if (route === `POST /guilds/${guild}/roles`)
      return json({ id: "300000000000000009", position: 1, ...body });
    if (route === `DELETE /channels/${general}`)
      return json({ id: general, name: "geral" });
    json({ message: "Missing Permissions", code: 50013 }, 403);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/v10`;
  return { state, base };
}
async function setup() {
  const root = await mkdtemp(join(resolve(tmpdir()), "codebit-discord-"));
  cleanups.push(() =>
    rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  );
  const store = new Store(join(root, "data"));
  cleanups.push(() => store.close());
  const fake = await fakeDiscord();
  const discord = new DiscordService({
    store,
    encrypt: (v) => "cifrado:" + v,
    decrypt: (v) => v.replace(/^cifrado:/, ""),
    client: (token) => new DiscordApi(token, fake.base, async () => {}),
    now: () => Date.parse("2026-11-06T12:00:00Z"),
  });
  store.put<Project>("project", {
    id: "project-1",
    name: "Forja",
    path: root,
    git: false,
    trusted: true,
  });
  const rt = new Runtime(
    store,
    () => {},
    () => undefined,
  );
  cleanups.push(() => rt.close());
  rt.discord = discord;
  return { root, store, discord, fake, rt };
}
async function eventually(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Condição não atendida");
    await new Promise((r) => setTimeout(r, 20));
  }
}
const text = (result: any) => JSON.parse(result.content[0].text);
describe("Discord", () => {
  it("conecta só com token de bot e guarda o token cifrado", async () => {
    const s = await setup();
    s.fake.state.bot = false;
    await expect(s.discord.connect("project-1", "bot-token")).rejects.toThrow(
      "não é de um bot",
    );
    s.fake.state.bot = true;
    await expect(s.discord.connect("project-1", "errado")).rejects.toThrow(
      "recusou o token",
    );
    const bot = await s.discord.connect("project-1", " Bot bot-token ");
    expect(bot).toMatchObject({
      botName: "forja-bot",
      applicationId: "901",
      membersIntent: true,
      contentIntent: false,
    });
    expect(s.store.secret(`discord:${bot.id}`)).toBe("cifrado:bot-token");
    expect(discordInviteUrl("901")).toContain("client_id=901&scope=bot");
    s.discord.remove(bot.id);
    expect(s.discord.connections()).toEqual([]);
    expect(s.store.secret(`discord:${bot.id}`)).toBeUndefined();
  });
  it("lê a estrutura do servidor com permissões por nome", async () => {
    const s = await setup();
    await s.discord.connect("project-1", "bot-token");
    const task = await s.rt.createTask({
      title: "Servidor",
      agent: "codex",
      projectId: "project-1",
    });
    const servers = text(
      await s.rt.discordTool(task.id, { tool: "discord_servers", args: {} }),
    );
    expect(servers).toEqual([
      expect.objectContaining({
        name: "Forja",
        members: 42,
        bot_permissions: ["MANAGE_CHANNELS", "MANAGE_ROLES"],
      }),
    ]);
    const overview = text(
      await s.rt.discordTool(task.id, {
        tool: "discord_server",
        args: { guild_id: guild },
      }),
    );
    expect(overview.roles[0]).toMatchObject({
      name: "Moderação",
      color: "#5865f2",
      permissions: ["KICK_MEMBERS", "BAN_MEMBERS"],
    });
    expect(overview.channels).toEqual([
      expect.objectContaining({
        name: "Comunidade",
        type: "category",
        channels: [
          expect.objectContaining({
            name: "geral",
            type: "text",
            permissions: [
              expect.objectContaining({
                target: "@everyone",
                deny: ["VIEW_CHANNEL"],
              }),
            ],
          }),
        ],
      }),
    ]);
    // Reading changes nothing.
    expect(s.fake.state.calls).toEqual([]);
  });
  it("altera sem perguntar em Bypass e bloqueia alterações no modo Planejar", async () => {
    const s = await setup();
    await s.discord.connect("project-1", "bot-token");
    const task = await s.rt.createTask({
      title: "Canais",
      agent: "codex",
      projectId: "project-1",
    });
    const created = text(
      await s.rt.discordTool(task.id, {
        tool: "discord_create_channel",
        args: {
          guild_id: guild,
          name: "staff",
          parent_id: category,
          permissions: [
            { target: "@everyone", deny: ["VIEW_CHANNEL"] },
            { target: mods, allow: ["VIEW_CHANNEL", "SEND_MESSAGES"] },
          ],
          reason: "Canal da equipe",
        },
      }),
    );
    expect(created.created).toMatchObject({ name: "staff", type: "text" });
    // The rate limit was waited out and the call sent once more.
    const posts = s.fake.state.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1].reason).toBe("Canal da equipe (via Codebit)");
    expect(posts[1].body.permission_overwrites).toEqual([
      { id: guild, type: 0, allow: "0", deny: "1024" },
      { id: mods, type: 0, allow: "3072", deny: "0" },
    ]);
    expect(s.store.entries(task.id).some((e) => e.kind === "request")).toBe(
      false,
    );
    s.rt.updateTask(task.id, { mode: "plan" });
    await expect(
      s.rt.discordTool(task.id, {
        tool: "discord_create_role",
        args: { guild_id: guild, name: "VIP" },
      }),
    ).rejects.toThrow("modo Planejar");
    // Reading still works while planning.
    expect(
      text(
        await s.rt.discordTool(task.id, { tool: "discord_servers", args: {} }),
      ),
    ).toHaveLength(1);
  });
  it("banir espera a aprovação, mesmo em Bypass, com os nomes na prévia", async () => {
    const s = await setup();
    await s.discord.connect("project-1", "bot-token");
    const task = await s.rt.createTask({
      title: "Moderação",
      agent: "codex",
      projectId: "project-1",
    });
    const call = s.rt.discordTool(task.id, {
      tool: "discord_moderate",
      args: {
        guild_id: guild,
        user_id: member,
        action: "ban",
        delete_message_days: 1,
        reason: "spam",
      },
    });
    await eventually(() =>
      s.store.entries(task.id).some((e) => e.kind === "request"),
    );
    expect(s.fake.state.calls).toEqual([]);
    expect(s.rt.task(task.id).status).toBe("waiting");
    const request = s.store
      .entries(task.id)
      .find((e) => e.kind === "request") as Entry;
    expect(request.request).toMatchObject({
      title: "Discord · Banir membro",
      discord: true,
    });
    expect(request.request?.detail).toContain("Servidor: Forja");
    expect(request.request?.detail).toContain("spammer");
    expect(request.request?.detail).toContain("dos últimos 1 dia(s)");
    s.rt.respond(task.id, request.id, { decision: "accept" });
    expect(text(await call)).toEqual({ banned: member });
    expect(s.fake.state.calls).toEqual([
      {
        method: "PUT",
        path: `/guilds/${guild}/bans/${member}`,
        body: { delete_message_seconds: 86400 },
        reason: "spam (via Codebit)",
      },
    ]);
    // Declined, nothing is deleted.
    const again = s.rt.discordTool(task.id, {
      tool: "discord_delete_channel",
      args: { channel_id: general },
    });
    await eventually(
      () =>
        s.store
          .entries(task.id)
          .filter((e) => e.kind === "request" && !e.resolved).length === 1,
    );
    const second = s.store
      .entries(task.id)
      .find((e) => e.kind === "request" && !e.resolved)!;
    expect(second.request?.detail).toContain("#geral");
    s.rt.respond(task.id, second.id, { decision: "decline" });
    expect((await again).content[0].text).toContain("recusou");
    expect(s.fake.state.calls).toHaveLength(1);
  });
  it("classifica o risco de cada chamada", () => {
    expect(discordRisk("discord_server", { guild_id: guild })).toBe("read");
    expect(discordRisk("discord_create_role", { permissions: [] })).toBe(
      "change",
    );
    expect(
      discordRisk("discord_create_role", { permissions: ["ADMINISTRATOR"] }),
    ).toBe("confirm");
    expect(discordRisk("discord_moderate", { action: "unban" })).toBe("change");
    expect(discordRisk("discord_moderate", { action: "timeout" })).toBe(
      "confirm",
    );
    expect(discordRisk("discord_send_message", { pings: "all" })).toBe(
      "confirm",
    );
    expect(
      discordRisk("discord_api", { method: "GET", path: "/guilds/1" }),
    ).toBe("read");
    expect(
      discordRisk("discord_api", { method: "POST", path: "/guilds/1/prune" }),
    ).toBe("confirm");
    expect(
      discordRisk("discord_api", {
        method: "PATCH",
        path: "/guilds/1/members/2",
        body: { communication_disabled_until: "2026-11-07T00:00:00Z" },
      }),
    ).toBe("confirm");
    expect(
      discordRisk("discord_api", {
        method: "PATCH",
        path: "/guilds/1/roles/3",
        body: { permissions: "8" },
      }),
    ).toBe("confirm");
    expect(
      discordRisk("discord_api", {
        method: "PUT",
        path: "/guilds/1/members/2",
        body_list: [{ communication_disabled_until: "2026-11-07T00:00:00Z" }],
      }),
    ).toBe("confirm");
    expect(
      discordRisk("discord_api", {
        method: "PATCH",
        path: "/guilds/1/roles",
        body_list: [{ id: "3", position: 2 }],
      }),
    ).toBe("change");
    expect(
      discordRisk("discord_api", {
        method: "PATCH",
        path: "/channels/1",
        body: { name: "novo" },
      }),
    ).toBe("change");
    expect(() => discordRisk("discord_apagar_tudo")).toThrow();
    expect(permissionBits(["VIEW_CHANNEL", "SEND_MESSAGES"])).toBe("3072");
    expect(() => permissionBits(["VOAR"])).toThrow("desconhecidas: VOAR");
    expect(permissionNames("8")).toEqual(["ADMINISTRATOR"]);
    expect(permissionNames(String(1n << 60n))).toEqual(["BIT_60"]);
    // The helper lists the tools without Codebit's own classification.
    for (const tool of discordTools)
      expect(tool.inputSchema.type).toBe("object");
  });
  it("a chamada direta à API fica nas rotas de servidor", async () => {
    const s = await setup();
    const bot = await s.discord.connect("project-1", "bot-token");
    for (const path of [
      "/applications/901/commands",
      "/guilds/../users/@me",
      "/users/@me",
    ])
      await expect(
        s.discord.run(bot, "discord_api", { method: "GET", path }),
      ).rejects.toThrow("Rota não permitida");
    await expect(
      s.discord.run(bot, "discord_api", {
        method: "GET",
        path: `/guilds/${guild}/emojis`,
      }),
    ).rejects.toThrow("50013");
  });
  it("o agente só recebe codebit_discord em projetos com bot, e a ponte filtra as ferramentas", async () => {
    const s = await setup();
    const mcp = (internal: Record<string, any>) =>
      mcpFor("claude", [], internal);
    expect(codebitInstructions(mcp({}))).not.toContain("codebit_discord");
    expect(
      codebitInstructions(mcp({ codebit_discord: { command: "x" } })),
    ).toContain("codebit_discord");
    expect(() =>
      mcpFor(
        "claude",
        [
          {
            id: "1",
            name: "discord",
            agent: "both",
            transport: "stdio",
            command: "x",
            enabled: true,
          } as any,
        ],
        {},
      ),
    ).toThrow("reservados");
    const calls: any[] = [];
    const runtime = {
      discordTool: async (id: string, args: unknown) => {
        calls.push({ id, args });
        return { content: [{ type: "text", text: "ok" }] };
      },
    } as unknown as Runtime;
    const bridge = new ImageBridge(runtime, process.execPath, "image-mcp.cjs");
    await bridge.start();
    try {
      const { env } = bridge.config("task-a", "discord");
      expect(env.CODEBIT_TOOLS).toBe("discord");
      const send = (body: unknown) =>
        fetch(env.CODEBIT_TOOL_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.CODEBIT_TOOL_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }).then((r) => r.status);
      expect(await send({ tool: "apagar_tudo", args: {} })).toBe(400);
      expect(await send({ tool: "discord_servers", args: [] })).toBe(400);
      expect(await send({ tool: "discord_servers", args: {} })).toBe(200);
      expect(calls).toEqual([
        { id: "task-a", args: { tool: "discord_servers", args: {} } },
      ]);
    } finally {
      bridge.close();
    }
    // Without a bot, the tools say how to connect one.
    const task = await s.rt.createTask({
      title: "Sem bot",
      agent: "codex",
      projectId: "project-1",
    });
    await expect(
      s.rt.discordTool(task.id, { tool: "discord_servers", args: {} }),
    ).rejects.toThrow("Configurações → Redes sociais");
  });
});
