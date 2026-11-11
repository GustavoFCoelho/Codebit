// The codebit_discord tools: what the MCP helper lists and what Codebit
// runs. Plain data, shared by the helper process and the app.
// Permission bits by name, as in Discord's documentation.
export const discordPermissions: Record<string, number> = {
  CREATE_INSTANT_INVITE: 0,
  KICK_MEMBERS: 1,
  BAN_MEMBERS: 2,
  ADMINISTRATOR: 3,
  MANAGE_CHANNELS: 4,
  MANAGE_GUILD: 5,
  ADD_REACTIONS: 6,
  VIEW_AUDIT_LOG: 7,
  PRIORITY_SPEAKER: 8,
  STREAM: 9,
  VIEW_CHANNEL: 10,
  SEND_MESSAGES: 11,
  SEND_TTS_MESSAGES: 12,
  MANAGE_MESSAGES: 13,
  EMBED_LINKS: 14,
  ATTACH_FILES: 15,
  READ_MESSAGE_HISTORY: 16,
  MENTION_EVERYONE: 17,
  USE_EXTERNAL_EMOJIS: 18,
  VIEW_GUILD_INSIGHTS: 19,
  CONNECT: 20,
  SPEAK: 21,
  MUTE_MEMBERS: 22,
  DEAFEN_MEMBERS: 23,
  MOVE_MEMBERS: 24,
  USE_VAD: 25,
  CHANGE_NICKNAME: 26,
  MANAGE_NICKNAMES: 27,
  MANAGE_ROLES: 28,
  MANAGE_WEBHOOKS: 29,
  MANAGE_GUILD_EXPRESSIONS: 30,
  USE_APPLICATION_COMMANDS: 31,
  REQUEST_TO_SPEAK: 32,
  MANAGE_EVENTS: 33,
  MANAGE_THREADS: 34,
  CREATE_PUBLIC_THREADS: 35,
  CREATE_PRIVATE_THREADS: 36,
  USE_EXTERNAL_STICKERS: 37,
  SEND_MESSAGES_IN_THREADS: 38,
  USE_EMBEDDED_ACTIVITIES: 39,
  MODERATE_MEMBERS: 40,
  VIEW_CREATOR_MONETIZATION_ANALYTICS: 41,
  USE_SOUNDBOARD: 42,
  CREATE_GUILD_EXPRESSIONS: 43,
  CREATE_EVENTS: 44,
  USE_EXTERNAL_SOUNDS: 45,
  SEND_VOICE_MESSAGES: 46,
  SET_VOICE_CHANNEL_STATUS: 48,
  SEND_POLLS: 49,
  USE_EXTERNAL_APPS: 50,
  PIN_MESSAGES: 51,
  BYPASS_SLOWMODE: 52,
};
export const discordChannelTypes: Record<string, number> = {
  text: 0,
  voice: 2,
  category: 4,
  announcement: 5,
  stage: 13,
  forum: 15,
  media: 16,
};
// What a server manager needs, without Administrator: the link that adds
// the bot to a server asks for these.
export const discordBotPermissions = [
  "VIEW_CHANNEL",
  "SEND_MESSAGES",
  "SEND_MESSAGES_IN_THREADS",
  "EMBED_LINKS",
  "ATTACH_FILES",
  "READ_MESSAGE_HISTORY",
  "ADD_REACTIONS",
  "MANAGE_CHANNELS",
  "MANAGE_ROLES",
  "MANAGE_GUILD",
  "MANAGE_MESSAGES",
  "MANAGE_THREADS",
  "PIN_MESSAGES",
  "MANAGE_NICKNAMES",
  "MANAGE_WEBHOOKS",
  "MANAGE_EVENTS",
  "MANAGE_GUILD_EXPRESSIONS",
  "VIEW_AUDIT_LOG",
  "KICK_MEMBERS",
  "BAN_MEMBERS",
  "MODERATE_MEMBERS",
  "MOVE_MEMBERS",
  "MUTE_MEMBERS",
  "DEAFEN_MEMBERS",
  "CREATE_INSTANT_INVITE",
];
// read: never asks. change: blocked in Plan; in Execute the CLI already asks
// before each MCP call. confirm: Codebit shows what it will do and waits for
// the user, even in Bypass.
export type DiscordRisk = "read" | "change" | "confirm";
const id = { type: "string", pattern: "^[0-9]{5,25}$" };
const ids = (description: string, max = 100) => ({
  type: "array",
  items: id,
  minItems: 1,
  maxItems: max,
  description,
});
const permissionList = (description: string) => ({
  type: "array",
  items: { type: "string", enum: Object.keys(discordPermissions) },
  maxItems: 60,
  description,
});
const reason = {
  type: "string",
  maxLength: 400,
  description: "Motivo, registrado no log de auditoria do servidor.",
};
const color = {
  type: "string",
  pattern: "^#?[0-9a-fA-F]{6}$",
  description: "Cor em hexadecimal, como #5865F2.",
};
const overwrites = {
  type: "array",
  maxItems: 50,
  description:
    "Permissões do canal por cargo ou membro. target: ID do cargo ou membro, ou @everyone.",
  items: {
    type: "object",
    properties: {
      target: { type: "string", maxLength: 30 },
      type: { type: "string", enum: ["role", "member"] },
      allow: permissionList("Permissões concedidas."),
      deny: permissionList("Permissões negadas."),
    },
    required: ["target"],
    additionalProperties: false,
  },
};
const channelFields = {
  topic: { type: "string", maxLength: 1024 },
  parent_id: { ...id, description: "Categoria do canal." },
  position: { type: "integer", minimum: 0, maximum: 1000 },
  nsfw: { type: "boolean" },
  slowmode_seconds: { type: "integer", minimum: 0, maximum: 21600 },
  user_limit: {
    type: "integer",
    minimum: 0,
    maximum: 99,
    description: "Canais de voz: limite de pessoas (0 = sem limite).",
  },
  bitrate: { type: "integer", minimum: 8000, maximum: 384000 },
};
const object = (properties: Record<string, any>, required: string[] = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
export const discordTools = [
  {
    name: "discord_servers",
    risk: "read",
    description:
      "Lista os servidores do Discord em que o bot deste projeto está, com membros e as permissões do bot em cada um. Comece por aqui.",
    inputSchema: object({}),
  },
  {
    name: "discord_server",
    risk: "read",
    description:
      "Visão geral de um servidor: configurações, cargos (com permissões por nome) e canais organizados por categoria, com as permissões de cada canal. Use antes de alterar a estrutura.",
    inputSchema: object({ guild_id: id }, ["guild_id"]),
  },
  {
    name: "discord_members",
    risk: "read",
    description:
      "Membros de um servidor: um membro por user_id, busca por nome em query ou a lista em ordem de ID (limit e after). Listar e buscar exigem o Server Members Intent do bot.",
    inputSchema: object(
      {
        guild_id: id,
        user_id: id,
        query: { type: "string", maxLength: 100 },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
        after: { ...id, description: "Continua a lista depois deste ID." },
      },
      ["guild_id"],
    ),
  },
  {
    name: "discord_messages",
    risk: "read",
    description:
      "Mensagens de um canal, das mais novas para as mais antigas. O conteúdo só vem com o Message Content Intent do bot.",
    inputSchema: object(
      {
        channel_id: id,
        limit: { type: "integer", minimum: 1, maximum: 100 },
        before: id,
        after: id,
        around: id,
      },
      ["channel_id"],
    ),
  },
  {
    name: "discord_audit_log",
    risk: "read",
    description:
      "Log de auditoria do servidor: quem fez o quê, com filtros por usuário e tipo de ação (número do Discord, como 22 para ban).",
    inputSchema: object(
      {
        guild_id: id,
        user_id: id,
        action_type: { type: "integer", minimum: 1, maximum: 300 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        before: id,
      },
      ["guild_id"],
    ),
  },
  {
    name: "discord_bans",
    risk: "read",
    description: "Lista os banimentos do servidor, com os motivos.",
    inputSchema: object(
      {
        guild_id: id,
        limit: { type: "integer", minimum: 1, maximum: 1000 },
        after: id,
      },
      ["guild_id"],
    ),
  },
  {
    name: "discord_create_channel",
    risk: "change",
    description:
      "Cria um canal ou categoria. Para um canal privado, negue VIEW_CHANNEL a @everyone e conceda aos cargos que devem ver.",
    inputSchema: object(
      {
        guild_id: id,
        name: { type: "string", minLength: 1, maxLength: 100 },
        type: { type: "string", enum: Object.keys(discordChannelTypes) },
        ...channelFields,
        permissions: overwrites,
        reason,
      },
      ["guild_id", "name"],
    ),
  },
  {
    name: "discord_edit_channel",
    risk: "change",
    description:
      "Altera nome, tópico, categoria, posição, slowmode, NSFW ou limites de um canal. Para tirar da categoria, use parent_id vazio.",
    inputSchema: object(
      {
        channel_id: id,
        name: { type: "string", minLength: 1, maxLength: 100 },
        ...channelFields,
        parent_id: {
          type: "string",
          pattern: "^([0-9]{5,25})?$",
          description: "Nova categoria; vazio tira o canal da categoria.",
        },
        reason,
      },
      ["channel_id"],
    ),
  },
  {
    name: "discord_set_permissions",
    risk: "change",
    description:
      "Define as permissões de um cargo ou membro num canal ou categoria (substitui as que ele tinha ali), ou as remove com remove: true.",
    inputSchema: object(
      {
        channel_id: id,
        target: {
          type: "string",
          maxLength: 30,
          description: "ID do cargo ou membro, ou @everyone.",
        },
        type: { type: "string", enum: ["role", "member"] },
        allow: permissionList("Permissões concedidas."),
        deny: permissionList("Permissões negadas."),
        remove: { type: "boolean" },
        reason,
      },
      ["channel_id", "target"],
    ),
  },
  {
    name: "discord_create_role",
    risk: "change",
    description:
      "Cria um cargo. Conceder ADMINISTRATOR sempre pede a aprovação do usuário.",
    inputSchema: object(
      {
        guild_id: id,
        name: { type: "string", minLength: 1, maxLength: 100 },
        permissions: permissionList("Permissões do cargo; sem ela, nenhuma."),
        color,
        hoist: {
          type: "boolean",
          description: "Mostra os membros separados na lista.",
        },
        mentionable: { type: "boolean" },
        reason,
      },
      ["guild_id", "name"],
    ),
  },
  {
    name: "discord_edit_role",
    risk: "change",
    description:
      "Altera um cargo: nome, permissões (a lista substitui as atuais), cor, destaque, menção ou posição na hierarquia.",
    inputSchema: object(
      {
        guild_id: id,
        role_id: id,
        name: { type: "string", minLength: 1, maxLength: 100 },
        permissions: permissionList("Lista completa de permissões do cargo."),
        color,
        hoist: { type: "boolean" },
        mentionable: { type: "boolean" },
        position: { type: "integer", minimum: 1, maximum: 250 },
        reason,
      },
      ["guild_id", "role_id"],
    ),
  },
  {
    name: "discord_member_roles",
    risk: "change",
    description: "Dá e tira cargos de um membro.",
    inputSchema: object(
      {
        guild_id: id,
        user_id: id,
        add: ids("Cargos a dar.", 25),
        remove: ids("Cargos a tirar.", 25),
        reason,
      },
      ["guild_id", "user_id"],
    ),
  },
  {
    name: "discord_edit_member",
    risk: "change",
    description:
      "Altera o apelido de um membro, silencia ou ensurdece na voz, ou o move para outro canal de voz (voice_channel_id vazio desconecta).",
    inputSchema: object(
      {
        guild_id: id,
        user_id: id,
        nick: {
          type: "string",
          maxLength: 32,
          description: "Novo apelido; vazio volta ao nome do usuário.",
        },
        mute: { type: "boolean" },
        deaf: { type: "boolean" },
        voice_channel_id: { type: "string", pattern: "^([0-9]{5,25})?$" },
        reason,
      },
      ["guild_id", "user_id"],
    ),
  },
  {
    name: "discord_moderate",
    risk: "confirm",
    description:
      "Modera um membro: kick, ban, unban, timeout (duration_minutes, até 28 dias) ou remove_timeout. Expulsar, banir e silenciar pedem a aprovação do usuário, mesmo em Bypass.",
    inputSchema: object(
      {
        guild_id: id,
        user_id: id,
        action: {
          type: "string",
          enum: ["kick", "ban", "unban", "timeout", "remove_timeout"],
        },
        duration_minutes: { type: "integer", minimum: 1, maximum: 40320 },
        delete_message_days: {
          type: "integer",
          minimum: 0,
          maximum: 7,
          description: "No ban: apaga as mensagens dos últimos dias.",
        },
        reason,
      },
      ["guild_id", "user_id", "action"],
    ),
  },
  {
    name: "discord_send_message",
    risk: "change",
    description:
      "Envia uma mensagem num canal, com embeds opcionais. Sem pings por padrão; pings: all permite @everyone, @here e cargos e pede a aprovação do usuário.",
    inputSchema: object(
      {
        channel_id: id,
        content: { type: "string", maxLength: 2000 },
        embeds: {
          type: "array",
          maxItems: 10,
          items: object({
            title: { type: "string", maxLength: 256 },
            description: { type: "string", maxLength: 4096 },
            url: { type: "string", maxLength: 2000 },
            color,
            fields: {
              type: "array",
              maxItems: 25,
              items: object(
                {
                  name: { type: "string", maxLength: 256 },
                  value: { type: "string", maxLength: 1024 },
                  inline: { type: "boolean" },
                },
                ["name", "value"],
              ),
            },
            footer: { type: "string", maxLength: 2048 },
            image_url: { type: "string", maxLength: 2000 },
          }),
        },
        reply_to: { ...id, description: "Responde a esta mensagem." },
        pings: { type: "string", enum: ["none", "users", "all"] },
      },
      ["channel_id"],
    ),
  },
  {
    name: "discord_delete_messages",
    risk: "confirm",
    description:
      "Apaga mensagens de um canal (até 100; em lote, só as de menos de 14 dias). Pede a aprovação do usuário, mesmo em Bypass.",
    inputSchema: object(
      { channel_id: id, message_ids: ids("Mensagens a apagar."), reason },
      ["channel_id", "message_ids"],
    ),
  },
  {
    name: "discord_delete_channel",
    risk: "confirm",
    description:
      "Apaga um canal ou categoria, com todas as mensagens. Não tem volta; pede a aprovação do usuário, mesmo em Bypass.",
    inputSchema: object({ channel_id: id, reason }, ["channel_id"]),
  },
  {
    name: "discord_delete_role",
    risk: "confirm",
    description:
      "Apaga um cargo de um servidor. Pede a aprovação do usuário, mesmo em Bypass.",
    inputSchema: object({ guild_id: id, role_id: id, reason }, [
      "guild_id",
      "role_id",
    ]),
  },
  {
    name: "discord_edit_server",
    risk: "change",
    description:
      "Altera configurações do servidor: nome, descrição, nível de verificação (0–4), filtro de conteúdo explícito (0–2), notificações padrão (0 todas, 1 só menções) e canais de sistema, regras e AFK.",
    inputSchema: object(
      {
        guild_id: id,
        name: { type: "string", minLength: 2, maxLength: 100 },
        description: { type: "string", maxLength: 300 },
        verification_level: { type: "integer", minimum: 0, maximum: 4 },
        explicit_content_filter: { type: "integer", minimum: 0, maximum: 2 },
        default_message_notifications: {
          type: "integer",
          minimum: 0,
          maximum: 1,
        },
        system_channel_id: id,
        rules_channel_id: id,
        afk_channel_id: id,
        afk_timeout: {
          type: "integer",
          enum: [60, 300, 900, 1800, 3600],
        },
        reason,
      },
      ["guild_id"],
    ),
  },
  {
    name: "discord_create_invite",
    risk: "change",
    description:
      "Cria um convite para um canal. max_age_seconds 0 = não expira; max_uses 0 = ilimitado.",
    inputSchema: object(
      {
        channel_id: id,
        max_age_seconds: { type: "integer", minimum: 0, maximum: 604800 },
        max_uses: { type: "integer", minimum: 0, maximum: 100 },
        temporary: { type: "boolean" },
        unique: { type: "boolean" },
        reason,
      },
      ["channel_id"],
    ),
  },
  {
    name: "discord_api",
    risk: "change",
    description:
      "Chamada direta à API REST v10 do Discord, para o que as outras ferramentas não cobrem (threads, webhooks, eventos, emojis, AutoMod, onboarding...). Rotas em /guilds, /channels, /invites, /webhooks, /stage-instances e /users/@me/guilds. GET só lê; DELETE e banimentos pedem a aprovação do usuário. Permissões são bitfields em texto.",
    inputSchema: object(
      {
        method: {
          type: "string",
          enum: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        },
        path: {
          type: "string",
          maxLength: 300,
          description: "Rota a partir de /api/v10, como /guilds/123/emojis.",
        },
        query: {
          type: "object",
          additionalProperties: { type: "string" },
        },
        // Typed apart: some clients read a schema without type as a string.
        body: {
          type: "object",
          additionalProperties: true,
          description: "Corpo JSON da requisição.",
        },
        body_list: {
          type: "array",
          maxItems: 250,
          items: { type: "object", additionalProperties: true },
          description:
            "Para rotas cujo corpo é uma lista, como as posições de canais e cargos; no lugar de body.",
        },
        reason,
      },
      ["method", "path"],
    ),
  },
] as const satisfies readonly {
  name: string;
  risk: DiscordRisk;
  description: string;
  inputSchema: any;
}[];
export const discordToolNames: string[] = discordTools.map((t) => t.name);
export const discordApiPath =
  /^\/(guilds|channels|invites|webhooks|stage-instances|users\/@me\/guilds)(\/|\?|$)/;
// What a call can reach, from its arguments: moderation that hurts someone,
// deleting, granting Administrator and pinging everyone always ask.
export function discordRisk(tool: string, args: any = {}): DiscordRisk {
  const def = discordTools.find((t) => t.name === tool);
  if (!def) throw new Error("Ferramenta do Discord desconhecida.");
  const grants = (list: unknown) =>
    Array.isArray(list) && list.includes("ADMINISTRATOR");
  switch (tool) {
    case "discord_moderate":
      return ["unban", "remove_timeout"].includes(args.action)
        ? "change"
        : "confirm";
    case "discord_create_role":
    case "discord_edit_role":
      return grants(args.permissions) ? "confirm" : "change";
    case "discord_create_channel":
      return Array.isArray(args.permissions) &&
        args.permissions.some((o: any) => grants(o?.allow))
        ? "confirm"
        : "change";
    case "discord_set_permissions":
      return grants(args.allow) ? "confirm" : "change";
    case "discord_send_message":
      return args.pings === "all" ? "confirm" : "change";
    case "discord_api": {
      const method = String(args.method).toUpperCase();
      if (method === "GET") return "read";
      const bodies = Array.isArray(args.body_list)
        ? args.body_list
        : [args.body ?? {}];
      // Raw bitfields: Administrator is bit 3.
      const admin = (value: unknown) => {
        try {
          return (BigInt(String(value ?? 0)) & 8n) !== 0n;
        } catch {
          return false;
        }
      };
      return method === "DELETE" ||
        /\/(bans|bulk-ban|prune)(\/|\?|$)/.test(String(args.path)) ||
        bodies.some(
          (b: any) =>
            b?.communication_disabled_until ||
            admin(b?.permissions) ||
            admin(b?.allow) ||
            b?.permission_overwrites?.some?.((o: any) => admin(o?.allow)),
        )
        ? "confirm"
        : "change";
    }
  }
  return def.risk;
}
