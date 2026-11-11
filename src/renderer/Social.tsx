import { useEffect, useState } from "react";
import {
  Camera,
  ExternalLink,
  HeartHandshake,
  MessagesSquare,
  RefreshCw,
  Share2,
  Trash2,
} from "lucide-react";
import type {
  DiscordConnection,
  SocialAccount,
  SocialPost,
  Snapshot,
  Task,
} from "../shared/types";
import { socialNetworkNames } from "../shared/types";
import { api } from "./api";
// Social accounts of each project, used by the agents through codebit_social.
const accountTypes: Record<string, string> = {
  business: "Empresa",
  media_creator: "Criador de conteúdo",
};
const date = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "—";
export function SocialSettings({
  snapshot,
  task,
  run,
}: {
  snapshot: Snapshot;
  task?: Task;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
}) {
  const projects = snapshot.projects;
  const [projectId, setProjectId] = useState(
    task?.projectId || projects[0]?.id || "",
  );
  const [state, setState] = useState<{
    accounts: SocialAccount[];
    posts: SocialPost[];
    cloudflared?: { path: string; version: string };
  }>();
  // The project's Discord bot and the servers it is in.
  const [discord, setDiscord] = useState<{
    bot?: DiscordConnection;
    invite?: string;
    servers?: {
      id: string;
      name: string;
      members?: number;
      bot_permissions: string[];
    }[];
    error?: string;
  }>();
  const [token, setToken] = useState("");
  const [discordToken, setDiscordToken] = useState("");
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState("");
  const [tested, setTested] = useState(false);
  const load = async () => {
    if (!projectId) return;
    const [social, bot] = await Promise.all([
      api("social.state", { projectId }),
      api("discord.state", { projectId }),
    ]);
    setState(social);
    setDiscord(bot);
  };
  useEffect(() => {
    setState(undefined);
    setDiscord(undefined);
    setConfirm("");
    void run(load);
  }, [projectId]);
  const act = (name: string, work: () => Promise<unknown>) =>
    run(async () => {
      setBusy(name);
      try {
        await work();
        await load();
      } finally {
        setBusy("");
        setConfirm("");
      }
    });
  if (!projects.length)
    return (
      <div className="empty-card">
        Adicione um projeto para conectar redes sociais a ele. Cada projeto tem
        as próprias contas.
      </div>
    );
  const instagram = state?.accounts.find((a) => a.network === "instagram");
  const patreon = state?.accounts.find((a) => a.network === "patreon");
  const linkedin = state?.accounts.find((a) => a.network === "linkedin");
  const bot = discord?.bot;
  const open = (url: string) => void run(() => api("external.open", { url }));
  const soon =
    instagram?.expiresAt &&
    Date.parse(instagram.expiresAt) - Date.now() < 7 * 24 * 3600 * 1000;
  return (
    <section className="settings-stack social-settings">
      <div className="settings-card">
        <div className="setting-row">
          <div className="setting-text">
            <strong>Projeto</strong>
            <small>
              Os agentes só publicam nas contas do projeto da tarefa, e cada
              publicação espera a sua aprovação, com a prévia exata, mesmo em
              Bypass. O bot do Discord também é deste projeto.
            </small>
          </div>
          <div className="setting-control">
            <select
              aria-label="Projeto das redes sociais"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="settings-card">
        <div className="card-title">
          <div className="provider-monogram linkedin"><Share2 size={23} /></div>
          <div><h3>LinkedIn</h3><p>Publicações públicas no seu perfil pessoal, com texto e uma imagem opcional.</p></div>
          <span className={`badge ${linkedin ? "success" : ""}`}>{linkedin ? "Conectado" : "Não conectado"}</span>
        </div>
        {linkedin ? <>
          <div className="property"><span>Perfil pessoal</span><strong>{linkedin.name}</strong></div>
          <p className="help">O token fica cifrado neste computador e vinculado a este projeto. Tokens do LinkedIn expiram; se a publicação parar de funcionar, gere outro token e conecte de novo.</p>
          <div className="row-actions">
            <button className={`quiet ${confirm === linkedin.id ? "danger" : ""}`} disabled={!!busy} onClick={() => confirm === linkedin.id ? void act("remove", () => api("social.remove", { id: linkedin.id })) : setConfirm(linkedin.id)}>{confirm === linkedin.id ? "Confirmar: desconectar" : "Desconectar"}</button>
          </div>
        </> : <>
          <ol className="steps">
            <li>No <a href="https://www.linkedin.com/developers/apps" target="_blank" rel="noreferrer">LinkedIn Developer Portal</a>, crie ou selecione um aplicativo.</li>
            <li>Ative os produtos “Sign In with LinkedIn using OpenID Connect” e “Share on LinkedIn”.</li>
            <li>Gere um token de usuário com os escopos <code>openid</code>, <code>profile</code> e <code>w_member_social</code>.</li>
            <li>Cole o token abaixo. O Codebit valida o perfil e guarda o token cifrado neste computador.</li>
          </ol>
          <label>Token de acesso<input type="password" autoComplete="off" aria-label="Token do LinkedIn" placeholder="Token gerado no Developer Portal" value={token} onChange={(e) => setToken(e.target.value)} /></label>
          <p className="help">Esta integração publica apenas no perfil pessoal. Não publica em páginas empresariais. As publicações são públicas e sempre aguardam sua aprovação no Codebit.</p>
          <div className="row-actions">
            <button className="primary" disabled={!token.trim() || !!busy} onClick={() => void act("linkedin", async () => { await api("social.linkedin", { projectId, token }); setToken(""); })}>
              {busy === "linkedin" && <RefreshCw size={14} className="spin" />}Conectar LinkedIn
            </button>
          </div>
        </>}
      </div>
      <div className="settings-card">
        <div className="card-title">
          <div className="provider-monogram instagram">
            <Camera size={24} />
          </div>
          <div>
            <h3>Instagram</h3>
            <p>
              Posts, carrosséis e stories pela API oficial, em conta
              profissional.
            </p>
          </div>
          <span className={`badge ${instagram ? "success" : ""}`}>
            {instagram ? "Conectado" : "Não conectado"}
          </span>
        </div>
        {instagram ? (
          <>
            <div className="property">
              <span>Conta</span>
              <strong>{instagram.name}</strong>
            </div>
            <div className="property">
              <span>Tipo</span>
              <strong>
                {accountTypes[instagram.accountType?.toLowerCase() ?? ""] ??
                  instagram.accountType}
              </strong>
            </div>
            <div className="property">
              <span>Acesso válido até</span>
              <strong className={soon ? "amber-text" : ""}>
                {date(instagram.expiresAt)}
              </strong>
            </div>
            <p className="help">
              O Codebit renova o acesso uma vez por semana, enquanto estiver
              aberto.
            </p>
            {instagram.error && (
              <p className="help amber-text">{instagram.error}</p>
            )}
            <div className="row-actions">
              <button
                className="quiet"
                disabled={!!busy}
                onClick={() =>
                  void act("renew", () =>
                    api("social.renew", { id: instagram.id }),
                  )
                }
              >
                <RefreshCw
                  size={14}
                  className={busy === "renew" ? "spin" : ""}
                />
                Renovar agora
              </button>
              <button
                className={`quiet ${confirm === instagram.id ? "danger" : ""}`}
                disabled={!!busy}
                onClick={() =>
                  confirm === instagram.id
                    ? void act("remove", () =>
                        api("social.remove", { id: instagram.id }),
                      )
                    : setConfirm(instagram.id)
                }
              >
                {confirm === instagram.id
                  ? "Confirmar: desconectar"
                  : "Desconectar"}
              </button>
            </div>
          </>
        ) : (
          <>
            <ol className="steps">
              <li>
                Em developers.facebook.com, crie um app e adicione o produto
                Instagram.
              </li>
              <li>
                Em “API com login do Instagram”, adicione sua conta profissional
                e use “Gerar token”.
              </li>
              <li>
                Cole o token aqui. Ele fica cifrado neste computador e é
                renovado antes dos 60 dias.
              </li>
            </ol>
            <label>
              Token de acesso
              <input
                type="password"
                autoComplete="off"
                aria-label="Token do Instagram"
                placeholder="Token gerado no painel da Meta"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <div className="row-actions">
              <button
                className="primary"
                disabled={!token.trim() || !!busy}
                onClick={() =>
                  void act("instagram", async () => {
                    await api("social.instagram", { projectId, token });
                    setToken("");
                  })
                }
              >
                {busy === "instagram" && (
                  <RefreshCw size={14} className="spin" />
                )}
                Conectar Instagram
              </button>
            </div>
          </>
        )}
      </div>
      <div className="settings-card">
        <div className="card-title">
          <div className="provider-monogram patreon">
            <HeartHandshake size={24} />
          </div>
          <div>
            <h3>Patreon</h3>
            <p>Posts escritos no editor do site, numa janela do Codebit.</p>
          </div>
          <span className={`badge ${patreon ? "success" : ""}`}>
            {patreon ? "Conectado" : "Não conectado"}
          </span>
        </div>
        {patreon && (
          <div className="property">
            <span>Conta</span>
            <strong>{patreon.name}</strong>
          </div>
        )}
        <p className="help">
          A API do Patreon não cria posts, então o Codebit preenche o editor do
          site numa janela logada nesta conta, com cliques e digitação reais. O
          login é feito na própria página do Patreon; o Codebit guarda só a
          sessão, separada por projeto.
        </p>
        {tested && (
          <p className="notice" role="status">
            Teste concluído: título, texto, imagem e público preenchidos, e nada
            foi publicado. Confira a janela do Patreon e descarte o rascunho.
          </p>
        )}
        <p className="help amber-text">
          O Patreon pode bloquear automação, e os termos dele proíbem abusos
          técnicos: publique com moderação. Se um passo falhar, o rascunho fica
          aberto na janela para você conferir e publicar.
        </p>
        <div className="row-actions">
          <button
            className={patreon ? "quiet" : "primary"}
            disabled={!!busy}
            onClick={() =>
              void act("patreon", () => api("social.patreon", { projectId }))
            }
          >
            {busy === "patreon" && <RefreshCw size={14} className="spin" />}
            {busy === "patreon"
              ? "Esperando o login na janela…"
              : patreon
                ? "Entrar de novo"
                : "Entrar no Patreon"}
          </button>
          {patreon && (
            <button
              className="quiet"
              disabled={!!busy}
              title="Preenche um post de teste no editor e para antes de publicar, com a janela aberta para você conferir."
              onClick={() =>
                void act("test", async () => {
                  await api("social.patreonTest", { projectId });
                  setTested(true);
                })
              }
            >
              {busy === "test" && <RefreshCw size={14} className="spin" />}
              Testar sem publicar
            </button>
          )}
          {patreon && (
            <button
              className={`quiet ${confirm === patreon.id ? "danger" : ""}`}
              disabled={!!busy}
              onClick={() =>
                confirm === patreon.id
                  ? void act("remove", () =>
                      api("social.remove", { id: patreon.id }),
                    )
                  : setConfirm(patreon.id)
              }
            >
              {confirm === patreon.id ? "Confirmar: sair" : "Sair"}
            </button>
          )}
        </div>
      </div>
      <div className="settings-card">
        <div className="card-title">
          <div className="provider-monogram discord">
            <MessagesSquare size={23} />
          </div>
          <div>
            <h3>Discord</h3>
            <p>
              Gerenciamento de servidores por um bot: canais, cargos,
              permissões, membros, mensagens e moderação.
            </p>
          </div>
          <span className={`badge ${bot ? "success" : ""}`}>
            {bot ? "Conectado" : "Não conectado"}
          </span>
        </div>
        {bot ? (
          <>
            <div className="property">
              <span>Bot</span>
              <strong>{bot.botName}</strong>
            </div>
            <div className="property">
              <span>Listar membros (Server Members Intent)</span>
              <strong className={bot.membersIntent ? "" : "amber-text"}>
                {bot.membersIntent ? "Ativo" : "Desligado"}
              </strong>
            </div>
            <div className="property">
              <span>Ler mensagens (Message Content Intent)</span>
              <strong className={bot.contentIntent ? "" : "amber-text"}>
                {bot.contentIntent ? "Ativo" : "Desligado"}
              </strong>
            </div>
            {discord?.servers?.map((s) => (
              <div className="property" key={s.id}>
                <span>{s.name}</span>
                <strong>
                  {s.members !== undefined ? `${s.members} membros · ` : ""}
                  {s.bot_permissions.includes("ADMINISTRATOR")
                    ? "Administrador"
                    : `${s.bot_permissions.length} permissões`}
                </strong>
              </div>
            ))}
            {discord?.servers && !discord.servers.length && (
              <p className="help amber-text">
                O bot ainda não está em nenhum servidor. Use “Adicionar a um
                servidor”.
              </p>
            )}
            {(discord?.error || bot.error) && (
              <p className="help amber-text">{discord?.error || bot.error}</p>
            )}
            <p className="help">
              O token fica cifrado neste computador e os agentes nunca o veem.
              Leituras são livres; alterações seguem o modo da tarefa; apagar,
              banir, expulsar, silenciar, conceder Administrador e pingar
              @everyone sempre esperam a sua aprovação, mesmo em Bypass. No
              servidor, deixe o cargo do bot acima dos cargos que ele vai
              gerenciar.
            </p>
            <div className="row-actions">
              {discord?.invite && (
                <button
                  className="quiet"
                  onClick={() => open(discord.invite!)}
                >
                  <ExternalLink size={14} />
                  Adicionar a um servidor
                </button>
              )}
              <button
                className="quiet"
                disabled={!!busy}
                onClick={() =>
                  void act("discord-check", () =>
                    api("discord.check", { id: bot.id }),
                  )
                }
              >
                <RefreshCw
                  size={14}
                  className={busy === "discord-check" ? "spin" : ""}
                />
                Verificar de novo
              </button>
              <button
                className={`quiet ${confirm === bot.id ? "danger" : ""}`}
                disabled={!!busy}
                onClick={() =>
                  confirm === bot.id
                    ? void act("remove", () =>
                        api("discord.remove", { id: bot.id }),
                      )
                    : setConfirm(bot.id)
                }
              >
                {confirm === bot.id ? "Confirmar: desconectar" : "Desconectar"}
              </button>
            </div>
          </>
        ) : (
          <>
            <ol className="steps">
              <li>
                No{" "}
                <button
                  className="text-button"
                  onClick={() =>
                    open("https://discord.com/developers/applications")
                  }
                >
                  Discord Developer Portal
                </button>
                , crie um aplicativo (New Application).
              </li>
              <li>
                Na aba Bot, use Reset Token e copie o token. Para listar membros
                e ler mensagens, ative ali Server Members Intent e Message
                Content Intent.
              </li>
              <li>
                Cole o token abaixo. Depois, use “Adicionar a um servidor” para
                convidar o bot com as permissões de gerenciamento.
              </li>
            </ol>
            <label>
              Token do bot
              <input
                type="password"
                autoComplete="off"
                aria-label="Token do bot do Discord"
                placeholder="Token da aba Bot do Developer Portal"
                value={discordToken}
                onChange={(e) => setDiscordToken(e.target.value)}
              />
            </label>
            <div className="row-actions">
              <button
                className="primary"
                disabled={!discordToken.trim() || !!busy}
                onClick={() =>
                  void act("discord", async () => {
                    await api("discord.connect", {
                      projectId,
                      token: discordToken,
                    });
                    setDiscordToken("");
                  })
                }
              >
                {busy === "discord" && <RefreshCw size={14} className="spin" />}
                Conectar Discord
              </button>
            </div>
          </>
        )}
      </div>
      <div className="settings-card">
        <div className="setting-row">
          <div className="setting-text">
            <strong>Túnel das imagens (cloudflared)</strong>
            <small>
              O Instagram só busca imagens por um endereço público. Em cada
              publicação, o Codebit abre um túnel temporário do Cloudflare só
              para os arquivos daquele post e o fecha em seguida. Não precisa de
              conta.
            </small>
          </div>
          <div className="setting-control">
            {!state ? (
              <span className="muted">Verificando…</span>
            ) : state.cloudflared ? (
              <span className="badge success" title={state.cloudflared.path}>
                Instalado · {state.cloudflared.version}
              </span>
            ) : (
              <button
                className="quiet"
                disabled={!!busy}
                onClick={() =>
                  void act("tunnel", () => api("social.installTunnel"))
                }
              >
                {busy === "tunnel" && <RefreshCw size={14} className="spin" />}
                Instalar pelo winget
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="settings-card">
        <div className="card-head">
          <h3>Publicações</h3>
          <p className="help">
            O que os agentes publicaram por este projeto. Posts do Instagram
            podem ser apagados daqui; LinkedIn e Patreon pelo próprio site.
          </p>
        </div>
        {!state?.posts.length ? (
          <p className="help">
            Nenhuma publicação ainda. Peça ao agente, por exemplo: “Publique
            esta atualização no meu LinkedIn” ou “Publique no Instagram a imagem
            que você gerou, com uma legenda curta”.
          </p>
        ) : (
          <div className="social-posts" role="list" aria-label="Publicações">
            {state.posts.map((p) => (
              <div
                className={`social-post ${p.deletedAt ? "deleted" : ""}`}
                role="listitem"
                key={p.id}
              >
                <span className="badge">{socialNetworkNames[p.network]}</span>
                <div>
                  <strong className="truncate">
                    {p.title || p.text.split("\n")[0] || "Sem legenda"}
                  </strong>
                  <small>
                    {date(p.createdAt)}
                    {p.images.length ? ` · ${p.images.length} imagem(ns)` : ""}
                    {p.deletedAt ? ` · apagado em ${date(p.deletedAt)}` : ""}
                  </small>
                </div>
                {p.url && !p.deletedAt && (
                  <button
                    className="icon"
                    title="Abrir o post"
                    aria-label="Abrir o post"
                    onClick={() =>
                      void run(() => api("social.openPost", { id: p.id }))
                    }
                  >
                    <ExternalLink size={15} />
                  </button>
                )}
                {p.network === "instagram" && p.mediaId && !p.deletedAt && (
                  <button
                    className={`quiet compact ${confirm === p.id ? "danger" : ""}`}
                    disabled={!!busy}
                    onClick={() =>
                      confirm === p.id
                        ? void act("delete", () =>
                            api("social.deletePost", { id: p.id }),
                          )
                        : setConfirm(p.id)
                    }
                  >
                    <Trash2 size={13} />
                    {confirm === p.id ? "Confirmar" : "Apagar do Instagram"}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
