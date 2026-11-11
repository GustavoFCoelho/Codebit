import { randomUUID } from "node:crypto";
import type { Store } from "./store";
import type { DiscordConnection } from "../shared/types";
import { appVersion } from "../shared/types";
import {
  discordApiPath,
  discordBotPermissions,
  discordChannelTypes,
  discordPermissions,
} from "./discord-tools";
// Application flags that tell which privileged intents the bot has.
const membersIntent = (1 << 14) | (1 << 15);
const contentIntent = (1 << 18) | (1 << 19);
// Common audit log actions, by Discord's number.
const auditActions: Record<number, string> = {
  1: "GUILD_UPDATE",
  10: "CHANNEL_CREATE",
  11: "CHANNEL_UPDATE",
  12: "CHANNEL_DELETE",
  13: "CHANNEL_OVERWRITE_CREATE",
  14: "CHANNEL_OVERWRITE_UPDATE",
  15: "CHANNEL_OVERWRITE_DELETE",
  20: "MEMBER_KICK",
  21: "MEMBER_PRUNE",
  22: "MEMBER_BAN_ADD",
  23: "MEMBER_BAN_REMOVE",
  24: "MEMBER_UPDATE",
  25: "MEMBER_ROLE_UPDATE",
  26: "MEMBER_MOVE",
  27: "MEMBER_DISCONNECT",
  28: "BOT_ADD",
  30: "ROLE_CREATE",
  31: "ROLE_UPDATE",
  32: "ROLE_DELETE",
  40: "INVITE_CREATE",
  41: "INVITE_UPDATE",
  42: "INVITE_DELETE",
  50: "WEBHOOK_CREATE",
  51: "WEBHOOK_UPDATE",
  52: "WEBHOOK_DELETE",
  72: "MESSAGE_DELETE",
  73: "MESSAGE_BULK_DELETE",
  74: "MESSAGE_PIN",
  75: "MESSAGE_UNPIN",
  140: "AUTO_MODERATION_RULE_CREATE",
  141: "AUTO_MODERATION_RULE_UPDATE",
  142: "AUTO_MODERATION_RULE_DELETE",
  143: "AUTO_MODERATION_BLOCK_MESSAGE",
};
// The answer an agent gets stays within what its context can take.
const maxReply = 60000;
export function permissionBits(names: unknown = []) {
  if (!Array.isArray(names)) throw new Error("Permissões devem ser uma lista.");
  const unknown = names.filter((n) => !(String(n) in discordPermissions));
  if (unknown.length)
    throw new Error(`Permissões desconhecidas: ${unknown.join(", ")}.`);
  return names
    .reduce((bits, n) => bits | (1n << BigInt(discordPermissions[n])), 0n)
    .toString();
}
export function permissionNames(bits?: string | number) {
  let value: bigint;
  try {
    value = BigInt(bits ?? 0);
  } catch {
    return [];
  }
  if (value & 8n) return ["ADMINISTRATOR"];
  const names = Object.entries(discordPermissions)
    .filter(([, bit]) => value & (1n << BigInt(bit)))
    .map(([name]) => name);
  for (let bit = 0n; bit < 64n; bit++)
    if (
      value & (1n << bit) &&
      !Object.values(discordPermissions).includes(Number(bit))
    )
      names.push(`BIT_${bit}`);
  return names;
}
// The link that adds the bot to a server with what server management needs.
export const discordInviteUrl = (applicationId: string) =>
  `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot&permissions=${permissionBits(discordBotPermissions)}`;
const parseColor = (value?: string) =>
  value === undefined ? undefined : parseInt(value.replace(/^#/, ""), 16);
const hex = (n?: number) =>
  n ? "#" + n.toString(16).padStart(6, "0") : undefined;
const typeName = (n: number) =>
  Object.entries(discordChannelTypes).find(([, v]) => v === n)?.[0] ??
  { 10: "announcement_thread", 11: "thread", 12: "private_thread" }[n] ??
  `type_${n}`;
// When a snowflake was created.
const snowflakeTime = (id: string) =>
  new Date(Number((BigInt(id) >> 22n) + 1420070400000n)).toISOString();
const userLabel = (u: any) =>
  u ? `${u.global_name || u.username} (@${u.username}, ${u.id})` : undefined;
// Codebit's actions are marked as such in the server's audit log.
const auditReason = (reason?: string) =>
  (reason?.trim() ? `${reason.trim()} (via Codebit)` : "Via Codebit").slice(
    0,
    512,
  );
function discordError(status: number, data: any) {
  const code = data?.code;
  const fields: string[] = [];
  const walk = (node: any, path: string) => {
    if (!node || typeof node !== "object" || fields.length > 5) return;
    if (Array.isArray(node._errors))
      for (const e of node._errors) fields.push(`${path}: ${e.message}`);
    for (const [key, value] of Object.entries(node))
      if (key !== "_errors") walk(value, path ? `${path}.${key}` : key);
  };
  walk(data?.errors, "");
  const detail = [data?.message || `HTTP ${status}`, ...fields].join("; ");
  if (status === 401)
    return "O Discord recusou o token do bot (401). Gere outro em Discord Developer Portal → Bot → Reset Token e conecte de novo em Configurações → Redes sociais.";
  if (code === 50013)
    return `O bot não tem permissão para isso (50013: ${detail}). Dê ao cargo do bot a permissão necessária e coloque-o acima dos cargos e membros que ele vai gerenciar.`;
  if (code === 50001)
    return `O bot não tem acesso a esse servidor, canal ou lista (50001: ${detail}). Confira se ele está no servidor e vê o canal; listar membros exige o Server Members Intent.`;
  return `Discord: ${detail}${code ? ` (código ${code})` : ` (HTTP ${status})`}`;
}
export class DiscordApi {
  constructor(
    private token: string,
    private base = process.env.CODEBIT_DISCORD_API ||
      "https://discord.com/api/v10",
    private wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {}
  async request(
    method: string,
    path: string,
    options: {
      query?: Record<string, unknown>;
      body?: unknown;
      reason?: string;
    } = {},
  ): Promise<any> {
    const url = new URL(this.base + path);
    for (const [key, value] of Object.entries(options.query ?? {}))
      if (value !== undefined && value !== null && value !== "")
        url.searchParams.set(key, String(value));
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bot ${this.token}`,
          "User-Agent": `DiscordBot (Codebit, ${appVersion})`,
          ...(options.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
          ...(method !== "GET"
            ? {
                "X-Audit-Log-Reason": encodeURIComponent(
                  auditReason(options.reason),
                ),
              }
            : {}),
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(30_000),
      });
      const data: any =
        response.status === 204
          ? undefined
          : await response.json().catch(() => undefined);
      // Rate limits: wait what Discord asks, a few times.
      if (response.status === 429 && attempt < 3) {
        const seconds = Number(
          data?.retry_after ?? response.headers.get("retry-after") ?? 1,
        );
        if (seconds <= 30) {
          await this.wait(seconds * 1000 + 50);
          continue;
        }
      }
      if (!response.ok) throw new Error(discordError(response.status, data));
      return data;
    }
  }
}
export interface DiscordDeps {
  store: Store;
  // Windows safe storage in the app; plain text in tests.
  encrypt(value: string): string;
  decrypt(value: string): string;
  // The REST client for a token; tests point it to a fake Discord.
  client?: (token: string) => DiscordApi;
  now?: () => number;
}
// One Discord bot per project, used by the agents through codebit_discord.
// The token stays in Codebit: the agents never see it.
export class DiscordService {
  constructor(private deps: DiscordDeps) {}
  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private client(token: string) {
    return this.deps.client?.(token) ?? new DiscordApi(token);
  }
  connections(projectId?: string) {
    return this.deps.store
      .all<DiscordConnection>("discord")
      .filter((c) => !projectId || c.projectId === projectId);
  }
  connection(projectId: string) {
    return this.connections(projectId)[0];
  }
  private api(c: DiscordConnection) {
    const saved = this.deps.store.secret(`discord:${c.id}`);
    if (!saved)
      throw new Error(
        "O token do bot do Discord não está salvo. Conecte o bot de novo em Configurações → Redes sociais.",
      );
    return this.client(this.deps.decrypt(saved));
  }
  // Checks the token and reads the bot and its application.
  private async identify(api: DiscordApi) {
    const [user, app] = await Promise.all([
      api.request("GET", "/users/@me"),
      api.request("GET", "/applications/@me"),
    ]);
    if (!user?.bot)
      throw new Error(
        "Esse token não é de um bot. Copie o token da aba Bot do aplicativo no Discord Developer Portal.",
      );
    const flags = Number(app?.flags ?? 0);
    return {
      botId: String(user.id),
      botName: user.global_name || user.username,
      applicationId: String(app?.id ?? user.id),
      membersIntent: !!(flags & membersIntent),
      contentIntent: !!(flags & contentIntent),
    };
  }
  // One bot per project; connecting again replaces it.
  async connect(projectId: string, token: string) {
    token = token.trim().replace(/^Bot\s+/i, "");
    if (!token) throw new Error("Cole o token do bot do Discord.");
    const info = await this.identify(this.client(token));
    const old = this.connection(projectId);
    const connection: DiscordConnection = {
      id: old?.id ?? randomUUID(),
      projectId,
      ...info,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.deps.store.put("discord", connection);
    this.deps.store.setSecret(
      `discord:${connection.id}`,
      this.deps.encrypt(token),
    );
    return connection;
  }
  // Reads the bot again: name and intents change in the Developer Portal.
  async check(id: string) {
    const c = this.deps.store.get<DiscordConnection>("discord", id);
    try {
      const info = await this.identify(this.api(c));
      return this.deps.store.put("discord", {
        ...c,
        ...info,
        error: undefined,
      });
    } catch (e) {
      this.deps.store.put("discord", { ...c, error: (e as Error).message });
      throw e;
    }
  }
  remove(id: string) {
    this.deps.store.delete("discord", id);
    this.deps.store.delete("secret", `discord:${id}`);
  }
  servers(c: DiscordConnection) {
    return this.run(c, "discord_servers", {}) as Promise<any[]>;
  }
  // Runs a codebit_discord tool. The caller decides first whether it may.
  async run(c: DiscordConnection, tool: string, a: any = {}): Promise<any> {
    const api = this.api(c);
    const reason = a.reason;
    const roleNames = async (guild: string) =>
      new Map<string, string>(
        ((await api.request("GET", `/guilds/${guild}/roles`)) ?? []).map(
          (r: any) => [r.id, r.id === guild ? "@everyone" : r.name],
        ),
      );
    const member = (m: any, roles?: Map<string, string>) => ({
      id: m.user?.id,
      user: m.user?.username,
      name: m.user?.global_name || undefined,
      nick: m.nick || undefined,
      bot: m.user?.bot || undefined,
      roles: (m.roles ?? []).map((r: string) =>
        roles?.get(r) ? `${roles.get(r)} (${r})` : r,
      ),
      joined_at: m.joined_at,
      timeout_until:
        m.communication_disabled_until &&
        Date.parse(m.communication_disabled_until) > this.now()
          ? m.communication_disabled_until
          : undefined,
    });
    const role = (r: any) => ({
      id: r.id,
      name: r.name,
      position: r.position,
      color: hex(r.color),
      hoist: r.hoist || undefined,
      mentionable: r.mentionable || undefined,
      managed: r.managed || undefined,
      permissions: permissionNames(r.permissions),
    });
    const overwrite = (guild: string, o: any) => ({
      id: o.id,
      type: o.type === 1 ? "member" : "role",
      allow: permissionNames(o.allow),
      deny: permissionNames(o.deny),
      ...(o.id === guild ? { target: "@everyone" } : {}),
    });
    const channel = (ch: any, roles?: Map<string, string>) => ({
      id: ch.id,
      name: ch.name,
      type: typeName(ch.type),
      position: ch.position,
      parent_id: ch.parent_id || undefined,
      topic: ch.topic || undefined,
      nsfw: ch.nsfw || undefined,
      slowmode_seconds: ch.rate_limit_per_user || undefined,
      user_limit: ch.user_limit || undefined,
      permissions: ch.permission_overwrites?.length
        ? ch.permission_overwrites.map((o: any) => ({
            ...overwrite(ch.guild_id, o),
            ...(roles?.get(o.id) ? { target: roles.get(o.id) } : {}),
          }))
        : undefined,
    });
    // "@everyone" is the server's own id.
    const target = (guild: string, value: string) =>
      /^@?everyone$/i.test(value.trim()) ? guild : value.trim();
    const overwrites = (guild: string, list: any[] = []) =>
      list.map((o) => {
        const id = target(guild, String(o.target ?? ""));
        if (!/^[0-9]{5,25}$/.test(id))
          throw new Error(`Alvo de permissão inválido: ${o.target}`);
        return {
          id,
          type: o.type === "member" ? 1 : 0,
          allow: permissionBits(o.allow ?? []),
          deny: permissionBits(o.deny ?? []),
        };
      });
    const pick = (fields: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined),
      );
    switch (tool) {
      case "discord_servers": {
        const guilds = await api.request("GET", "/users/@me/guilds", {
          query: { with_counts: true, limit: 200 },
        });
        return (guilds ?? []).map((g: any) => ({
          id: g.id,
          name: g.name,
          members: g.approximate_member_count,
          online: g.approximate_presence_count,
          bot_permissions: permissionNames(g.permissions),
        }));
      }
      case "discord_server": {
        const g = a.guild_id;
        const [guild, channels] = await Promise.all([
          api.request("GET", `/guilds/${g}`, { query: { with_counts: true } }),
          api.request("GET", `/guilds/${g}/channels`),
        ]);
        const roles = new Map<string, string>(
          (guild.roles ?? []).map((r: any) => [
            r.id,
            r.id === g ? "@everyone" : r.name,
          ]),
        );
        const sorted = [...(channels ?? [])].sort(
          (x: any, y: any) =>
            (x.type === 2 || x.type === 13 ? 1 : 0) -
              (y.type === 2 || y.type === 13 ? 1 : 0) ||
            x.position - y.position,
        );
        const shown = (ch: any) => {
          const { parent_id: _, ...rest } = channel(ch, roles);
          return rest;
        };
        return {
          id: guild.id,
          name: guild.name,
          description: guild.description || undefined,
          owner_id: guild.owner_id,
          members: guild.approximate_member_count,
          verification_level: guild.verification_level,
          explicit_content_filter: guild.explicit_content_filter,
          default_message_notifications: guild.default_message_notifications,
          system_channel_id: guild.system_channel_id || undefined,
          rules_channel_id: guild.rules_channel_id || undefined,
          afk_channel_id: guild.afk_channel_id || undefined,
          afk_timeout: guild.afk_timeout,
          features: guild.features,
          roles: [...(guild.roles ?? [])]
            .sort((x: any, y: any) => y.position - x.position)
            .map(role),
          channels: [
            ...sorted
              .filter((ch: any) => ch.type !== 4 && !ch.parent_id)
              .map(shown),
            ...sorted
              .filter((ch: any) => ch.type === 4)
              .map((cat: any) => ({
                ...shown(cat),
                channels: sorted
                  .filter((ch: any) => ch.parent_id === cat.id)
                  .map(shown),
              })),
          ],
        };
      }
      case "discord_members": {
        const g = a.guild_id;
        const roles = await roleNames(g);
        if (a.user_id)
          return member(
            await api.request("GET", `/guilds/${g}/members/${a.user_id}`),
            roles,
          );
        const list = a.query
          ? await api.request("GET", `/guilds/${g}/members/search`, {
              query: { query: a.query, limit: a.limit ?? 50 },
            })
          : await api.request("GET", `/guilds/${g}/members`, {
              query: { limit: a.limit ?? 100, after: a.after },
            });
        return (list ?? []).map((m: any) => member(m, roles));
      }
      case "discord_messages": {
        const list = await api.request(
          "GET",
          `/channels/${a.channel_id}/messages`,
          {
            query: {
              limit: a.limit ?? 50,
              before: a.before,
              after: a.after,
              around: a.around,
            },
          },
        );
        const messages = (list ?? []).map((m: any) => ({
          id: m.id,
          author: userLabel(m.author),
          content: m.content,
          at: m.timestamp,
          edited_at: m.edited_timestamp || undefined,
          reply_to: m.message_reference?.message_id,
          pinned: m.pinned || undefined,
          attachments: m.attachments?.length
            ? m.attachments.map((x: any) => x.url)
            : undefined,
          embeds: m.embeds?.length || undefined,
        }));
        return !c.contentIntent &&
          messages.length &&
          messages.every((m: any) => !m.content)
          ? {
              messages,
              note: "O conteúdo veio vazio: ative o Message Content Intent do bot no Developer Portal.",
            }
          : messages;
      }
      case "discord_audit_log": {
        const log = await api.request(
          "GET",
          `/guilds/${a.guild_id}/audit-logs`,
          {
            query: {
              user_id: a.user_id,
              action_type: a.action_type,
              limit: a.limit ?? 50,
              before: a.before,
            },
          },
        );
        const users = new Map<string, any>(
          (log?.users ?? []).map((u: any) => [u.id, u]),
        );
        return (log?.audit_log_entries ?? []).map((e: any) => ({
          id: e.id,
          at: snowflakeTime(e.id),
          action: auditActions[e.action_type] ?? e.action_type,
          by: userLabel(users.get(e.user_id)) ?? e.user_id,
          target_id: e.target_id || undefined,
          reason: e.reason || undefined,
          changes: e.changes?.map((ch: any) => ({
            key: ch.key,
            old: ch.old_value,
            new: ch.new_value,
          })),
        }));
      }
      case "discord_bans": {
        const list = await api.request("GET", `/guilds/${a.guild_id}/bans`, {
          query: { limit: a.limit ?? 100, after: a.after },
        });
        return (list ?? []).map((b: any) => ({
          user: userLabel(b.user),
          reason: b.reason || undefined,
        }));
      }
      case "discord_create_channel": {
        const type = discordChannelTypes[a.type ?? "text"];
        if (type === undefined)
          throw new Error(`Tipo de canal inválido: ${a.type}`);
        const created = await api.request(
          "POST",
          `/guilds/${a.guild_id}/channels`,
          {
            reason,
            body: pick({
              name: a.name,
              type,
              topic: a.topic,
              parent_id: a.parent_id,
              position: a.position,
              nsfw: a.nsfw,
              rate_limit_per_user: a.slowmode_seconds,
              user_limit: a.user_limit,
              bitrate: a.bitrate,
              permission_overwrites: a.permissions
                ? overwrites(a.guild_id, a.permissions)
                : undefined,
            }),
          },
        );
        return { created: channel(created) };
      }
      case "discord_edit_channel": {
        const updated = await api.request(
          "PATCH",
          `/channels/${a.channel_id}`,
          {
            reason,
            body: pick({
              name: a.name,
              topic: a.topic,
              parent_id: a.parent_id === "" ? null : a.parent_id,
              position: a.position,
              nsfw: a.nsfw,
              rate_limit_per_user: a.slowmode_seconds,
              user_limit: a.user_limit,
              bitrate: a.bitrate,
            }),
          },
        );
        return { updated: channel(updated) };
      }
      case "discord_set_permissions": {
        const ch = await api.request("GET", `/channels/${a.channel_id}`);
        const id = target(ch.guild_id, String(a.target ?? ""));
        if (!/^[0-9]{5,25}$/.test(id))
          throw new Error(`Alvo de permissão inválido: ${a.target}`);
        const path = `/channels/${a.channel_id}/permissions/${id}`;
        if (a.remove) {
          await api.request("DELETE", path, { reason });
          return { removed: true, channel: ch.name, target: id };
        }
        await api.request("PUT", path, {
          reason,
          body: {
            type: a.type === "member" ? 1 : 0,
            allow: permissionBits(a.allow ?? []),
            deny: permissionBits(a.deny ?? []),
          },
        });
        return { set: true, channel: ch.name, target: id };
      }
      case "discord_create_role": {
        const created = await api.request(
          "POST",
          `/guilds/${a.guild_id}/roles`,
          {
            reason,
            body: pick({
              name: a.name,
              permissions: permissionBits(a.permissions ?? []),
              color: parseColor(a.color),
              hoist: a.hoist,
              mentionable: a.mentionable,
            }),
          },
        );
        return { created: role(created) };
      }
      case "discord_edit_role": {
        const g = a.guild_id;
        if (a.position !== undefined)
          await api.request("PATCH", `/guilds/${g}/roles`, {
            reason,
            body: [{ id: a.role_id, position: a.position }],
          });
        const fields = pick({
          name: a.name,
          permissions: a.permissions
            ? permissionBits(a.permissions)
            : undefined,
          color: parseColor(a.color),
          hoist: a.hoist,
          mentionable: a.mentionable,
        });
        const updated = Object.keys(fields).length
          ? await api.request("PATCH", `/guilds/${g}/roles/${a.role_id}`, {
              reason,
              body: fields,
            })
          : (await api.request("GET", `/guilds/${g}/roles`)).find(
              (r: any) => r.id === a.role_id,
            );
        return { updated: role(updated) };
      }
      case "discord_member_roles": {
        const base = `/guilds/${a.guild_id}/members/${a.user_id}/roles`;
        for (const r of a.add ?? [])
          await api.request("PUT", `${base}/${r}`, { reason });
        for (const r of a.remove ?? [])
          await api.request("DELETE", `${base}/${r}`, { reason });
        return { added: a.add ?? [], removed: a.remove ?? [] };
      }
      case "discord_edit_member": {
        const updated = await api.request(
          "PATCH",
          `/guilds/${a.guild_id}/members/${a.user_id}`,
          {
            reason,
            body: pick({
              nick: a.nick === "" ? null : a.nick,
              mute: a.mute,
              deaf: a.deaf,
              channel_id: a.voice_channel_id === "" ? null : a.voice_channel_id,
            }),
          },
        );
        return { updated: member(updated, await roleNames(a.guild_id)) };
      }
      case "discord_moderate": {
        const g = a.guild_id,
          u = a.user_id;
        switch (a.action) {
          case "kick":
            await api.request("DELETE", `/guilds/${g}/members/${u}`, {
              reason,
            });
            return { kicked: u };
          case "ban":
            await api.request("PUT", `/guilds/${g}/bans/${u}`, {
              reason,
              body: {
                delete_message_seconds: (a.delete_message_days ?? 0) * 86400,
              },
            });
            return { banned: u };
          case "unban":
            await api.request("DELETE", `/guilds/${g}/bans/${u}`, { reason });
            return { unbanned: u };
          case "timeout": {
            if (!a.duration_minutes)
              throw new Error("Informe duration_minutes para o timeout.");
            const until = new Date(
              this.now() + a.duration_minutes * 60000,
            ).toISOString();
            await api.request("PATCH", `/guilds/${g}/members/${u}`, {
              reason,
              body: { communication_disabled_until: until },
            });
            return { timeout_until: until };
          }
          case "remove_timeout":
            await api.request("PATCH", `/guilds/${g}/members/${u}`, {
              reason,
              body: { communication_disabled_until: null },
            });
            return { timeout_removed: u };
        }
        throw new Error(`Ação de moderação inválida: ${a.action}`);
      }
      case "discord_send_message": {
        if (!a.content?.trim() && !a.embeds?.length)
          throw new Error("Informe content ou embeds.");
        const sent = await api.request(
          "POST",
          `/channels/${a.channel_id}/messages`,
          {
            body: pick({
              content: a.content,
              embeds: a.embeds?.map((e: any) =>
                pick({
                  title: e.title,
                  description: e.description,
                  url: e.url,
                  color: parseColor(e.color),
                  fields: e.fields,
                  footer: e.footer ? { text: e.footer } : undefined,
                  image: e.image_url ? { url: e.image_url } : undefined,
                }),
              ),
              allowed_mentions: {
                parse:
                  a.pings === "all"
                    ? ["users", "roles", "everyone"]
                    : a.pings === "users"
                      ? ["users"]
                      : [],
                replied_user: a.pings === "users" || a.pings === "all",
              },
              message_reference: a.reply_to
                ? { message_id: a.reply_to, fail_if_not_exists: false }
                : undefined,
            }),
          },
        );
        return { sent: true, message_id: sent?.id, channel_id: a.channel_id };
      }
      case "discord_delete_messages": {
        const list = [...new Set<string>(a.message_ids ?? [])];
        if (!list.length) throw new Error("Informe as mensagens a apagar.");
        if (list.length === 1)
          await api.request(
            "DELETE",
            `/channels/${a.channel_id}/messages/${list[0]}`,
            { reason },
          );
        else
          await api.request(
            "POST",
            `/channels/${a.channel_id}/messages/bulk-delete`,
            { reason, body: { messages: list } },
          );
        return { deleted: list.length };
      }
      case "discord_delete_channel": {
        const deleted = await api.request(
          "DELETE",
          `/channels/${a.channel_id}`,
          { reason },
        );
        return { deleted: deleted?.name ?? a.channel_id };
      }
      case "discord_delete_role":
        await api.request(
          "DELETE",
          `/guilds/${a.guild_id}/roles/${a.role_id}`,
          { reason },
        );
        return { deleted: a.role_id };
      case "discord_edit_server": {
        const updated = await api.request("PATCH", `/guilds/${a.guild_id}`, {
          reason,
          body: pick({
            name: a.name,
            description: a.description,
            verification_level: a.verification_level,
            explicit_content_filter: a.explicit_content_filter,
            default_message_notifications: a.default_message_notifications,
            system_channel_id: a.system_channel_id,
            rules_channel_id: a.rules_channel_id,
            afk_channel_id: a.afk_channel_id,
            afk_timeout: a.afk_timeout,
          }),
        });
        return { updated: updated?.name };
      }
      case "discord_create_invite": {
        const invite = await api.request(
          "POST",
          `/channels/${a.channel_id}/invites`,
          {
            reason,
            body: pick({
              max_age: a.max_age_seconds,
              max_uses: a.max_uses,
              temporary: a.temporary,
              unique: a.unique,
            }),
          },
        );
        return {
          url: `https://discord.gg/${invite.code}`,
          expires_at: invite.expires_at ?? undefined,
        };
      }
      case "discord_api": {
        const method = String(a.method ?? "").toUpperCase();
        const path = String(a.path ?? "");
        if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method))
          throw new Error("Método inválido.");
        if (!discordApiPath.test(path) || path.includes(".."))
          throw new Error(
            "Rota não permitida. Use /guilds, /channels, /invites, /webhooks, /stage-instances ou /users/@me/guilds.",
          );
        return (
          (await api.request(method, path, {
            query: a.query,
            body: a.body_list ?? a.body,
            reason,
          })) ?? { ok: true }
        );
      }
    }
    throw new Error("Ferramenta do Discord desconhecida.");
  }
  // What the user sees before an action that asks: the names behind the
  // ids, best effort.
  async describe(c: DiscordConnection, tool: string, a: any = {}) {
    const api = this.api(c);
    const quiet = <T>(work: Promise<T>) => work.catch(() => undefined);
    const ch = a.channel_id
      ? await quiet(api.request("GET", `/channels/${a.channel_id}`))
      : undefined;
    const guildId = a.guild_id ?? ch?.guild_id;
    const [guild, roles, user] = await Promise.all([
      guildId ? quiet(api.request("GET", `/guilds/${guildId}`)) : undefined,
      guildId && (a.role_id || a.permissions || a.allow)
        ? quiet(api.request("GET", `/guilds/${guildId}/roles`))
        : undefined,
      a.user_id ? quiet(api.request("GET", `/users/${a.user_id}`)) : undefined,
    ]);
    const roleName = (id: string) =>
      (roles as any[])?.find((r) => r.id === id)?.name;
    const lines: [string, string | undefined][] = [
      ["Servidor", guild ? `${guild.name} (${guildId})` : guildId],
      [
        ch?.type === 4 ? "Categoria" : "Canal",
        a.channel_id
          ? ch
            ? `#${ch.name} (${a.channel_id})`
            : a.channel_id
          : undefined,
      ],
      ["Membro", a.user_id ? (userLabel(user) ?? a.user_id) : undefined],
      [
        "Cargo",
        a.role_id
          ? roleName(a.role_id)
            ? `${roleName(a.role_id)} (${a.role_id})`
            : a.role_id
          : a.name && tool.includes("role")
            ? a.name
            : undefined,
      ],
    ];
    let title = "Ação no Discord";
    switch (tool) {
      case "discord_moderate":
        title =
          {
            kick: "Expulsar membro",
            ban: "Banir membro",
            timeout: "Silenciar membro (timeout)",
          }[a.action as string] ?? "Moderar membro";
        if (a.action === "ban")
          lines.push([
            "Apagar mensagens",
            a.delete_message_days
              ? `dos últimos ${a.delete_message_days} dia(s)`
              : "nenhuma",
          ]);
        if (a.action === "timeout")
          lines.push(["Duração", `${a.duration_minutes} min`]);
        break;
      case "discord_delete_messages": {
        title = "Apagar mensagens";
        const wanted = new Set<string>(a.message_ids ?? []);
        lines.push(["Mensagens", String(wanted.size)]);
        const recent = await quiet(
          api.request("GET", `/channels/${a.channel_id}/messages`, {
            query: { limit: 100 },
          }),
        );
        for (const m of ((recent as any[]) ?? [])
          .filter((m) => wanted.has(m.id))
          .slice(0, 5))
          lines.push([
            "·",
            `${m.author?.username}: ${(m.content || "(sem texto)").slice(0, 120)}`,
          ]);
        break;
      }
      case "discord_delete_channel":
        title = ch?.type === 4 ? "Apagar categoria" : "Apagar canal";
        break;
      case "discord_delete_role":
        title = "Apagar cargo";
        break;
      case "discord_create_role":
      case "discord_edit_role":
      case "discord_create_channel":
      case "discord_set_permissions":
        title = "Conceder Administrador";
        lines.push(["Permissão", "ADMINISTRATOR: acesso total ao servidor"]);
        if (
          tool === "discord_set_permissions" ||
          tool === "discord_create_channel"
        )
          lines.push([
            "Para",
            tool === "discord_set_permissions"
              ? a.target
              : (a.permissions ?? [])
                  .filter((o: any) => o.allow?.includes("ADMINISTRATOR"))
                  .map((o: any) => roleName(o.target) ?? o.target)
                  .join(", "),
          ]);
        break;
      case "discord_send_message":
        title = "Enviar mensagem com @everyone e cargos";
        lines.push(["Mensagem", a.content?.slice(0, 500)]);
        break;
      case "discord_api":
        title = `${String(a.method).toUpperCase()} ${a.path}`;
        if ((a.body_list ?? a.body) !== undefined)
          lines.push([
            "Corpo",
            JSON.stringify(a.body_list ?? a.body, null, 2).slice(0, 2000),
          ]);
        break;
    }
    lines.push(["Motivo", a.reason]);
    return {
      title: `Discord · ${title}`,
      server: guild?.name as string | undefined,
      detail: lines
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n"),
    };
  }
}
// The answer to the agent, cut to what its context can take.
export function discordReply(value: unknown) {
  const text = JSON.stringify(value ?? { ok: true });
  return {
    content: [
      {
        type: "text",
        text:
          text.length > maxReply
            ? text.slice(0, maxReply) +
              `… [resposta cortada em ${maxReply} caracteres; use limit, after ou before para ver o resto]`
            : text,
      },
    ],
  };
}
