import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { StudioService } from "../src/main/studio";
import { createFileCrypto } from "../src/main/platform";
import type { QuadroConfigBundle } from "../src/main/studio-publish";
import { startCodebitServer } from "../src/server/index";
import type { AgentId, AppEvent, Installation } from "../src/shared/types";

const fixture = resolve("tests/fixtures/agent.mjs");
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempDir(prefix = "codebit-studio-") {
  const dir = await mkdtemp(join(resolve(tmpdir()), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function fakeInstallation(agent: AgentId): Installation {
  return {
    agent,
    path: fixture,
    command: process.execPath,
    args: [fixture, agent],
    version: "1.0.0",
  };
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("Estúdio de Vídeo (Quadro) nativo no Codebit", () => {
  it("gerencia canais, séries, Bíblia, Elenco, episódios, Radar e importação de workspace", async () => {
    const dataDir = await tempDir("codebit-studio-data-");
    const wsDir = await tempDir("codebit-studio-ws-");
    const events: AppEvent[] = [];
    const store = new Store(dataDir);
    cleanups.push(() => store.close());

    const runtime = new Runtime(store, (e) => events.push(e), () => undefined);
    cleanups.push(() => runtime.close());
    runtime.agents = (["claude", "codex"] as AgentId[]).map((id) => ({
      id,
      name: id,
      auth: "ready",
      models: [],
      installations: [fakeInstallation(id)],
      selected: fakeInstallation(id),
    }));

    const studio = new StudioService(store, runtime, (e) => events.push(e), {
      workspaceRoot: wsDir,
      radarSearch: async (query) => [
        {
          title: `Live épica sobre ${query}`,
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          channelName: "GameplayRJ",
          durationSec: 3600,
          views: 150000,
          source: "youtube",
        },
      ],
    });

    // 1. Channel + Series + initial BIBLIA.md
    const channel = studio.saveChannel({
      name: "MangaToPixel",
      handle: "@mangatopixel",
      language: "en",
      color: "#64ce8e",
      rules: "Zero tela preta na abertura.",
    });
    const series = await studio.saveSeries({
      channelId: channel.id,
      name: "TBATE Pixel",
      format: "pixel",
      continuity: "avulso",
    });
    expect(existsSync(join(series.folder, "BIBLIA.md"))).toBe(true);

    // 2. Save custom Bible
    await studio.saveBible(series.id, "# TBATE Pixel\nPaleta vibrante 16-bit.");
    expect(await readFile(join(series.folder, "BIBLIA.md"), "utf8")).toContain(
      "Paleta vibrante 16-bit.",
    );

    // 3. Create Episode, populate files, approve image to Cast, save publish package
    const ep = await studio.createEpisode({
      seriesId: series.id,
      title: "Arthur vs Alea",
    });
    expect(ep.number).toBe(1);
    expect(existsSync(ep.folder)).toBe(true);

    await writeFile(join(ep.folder, "keyframe_arthur.png"), PNG_1X1);
    await writeFile(join(ep.folder, "render_final.mp4"), Buffer.from("0123456789abcdef"));

    const files = await studio.episodeFiles(ep.id);
    expect(files.some((f) => f.relPath === "render_final.mp4")).toBe(true);
    expect(files.some((f) => f.relPath === "keyframe_arthur.png")).toBe(true);

    const afterCast = await studio.approveCast({
      seriesId: series.id,
      episodeId: ep.id,
      name: "Arthur Leywin",
      kind: "character",
      sourcePath: "keyframe_arthur.png",
    });
    expect(afterCast.cast).toHaveLength(1);
    expect(existsSync(join(series.folder, afterCast.cast[0].file))).toBe(true);

    await studio.updateEpisode(ep.id, {
      status: "agendado",
      publish: {
        title: "Arthur vs Alea in 16-bit Pixel Art!",
        description: "Short adaptation.",
        tags: ["pixelart", "shorts"],
        platforms: ["youtube", "tiktok"],
        scheduledAt: "2026-12-01T18:00",
        status: "agendado",
      },
    });
    const pubJson = JSON.parse(
      await readFile(join(ep.folder, "publicacao.json"), "utf8"),
    );
    expect(pubJson.title).toBe("Arthur vs Alea in 16-bit Pixel Art!");
    expect(pubJson.platforms).toEqual(["youtube", "tiktok"]);

    // 4. Dual-role chat (Edição + Assets) + Autopilot with local fixture CLI
    const assetsChat = await studio.openEpisodeChat(ep.id, "assets");
    expect(assetsChat.task.studio?.role).toBe("assets");
    expect(assetsChat.task.cwd).toBe(ep.folder);

    const pilot = await studio.startPilot(ep.id, {
      orientation: "Focar no clímax da luta em 50s.",
    });
    expect(pilot.episode.pilot?.active).toBe(true);
    expect(pilot.task.orchestrator).toBe(true);

    // Wait for fixture turn completion
    for (let i = 0; i < 40; i++) {
      const t = runtime.task(pilot.task.id);
      if (t.status === "idle") break;
      await new Promise((r) => setTimeout(r, 80));
    }
    const entries = store.entries(pilot.task.id);
    expect(entries.some((e) => e.kind === "user" && e.text.includes("<contexto-da-serie>"))).toBe(true);
    expect(entries.some((e) => e.kind === "assistant")).toBe(true);

    // 5. Radar search + convert to episode
    const found = await studio.searchAndSaveRadar({
      query: "elden ring boss",
      channelId: channel.id,
      seriesId: series.id,
    });
    expect(found).toHaveLength(1);
    const converted = await studio.convertRadarToEpisode(found[0].id, series.id);
    expect(converted.episode.number).toBe(2);
    expect(converted.episode.liveUrl).toBe(found[0].url);
    expect(converted.radar.status).toBe("adaptado");

    // 6. Import existing legacy Quadro workspace folder
    const legacyRoot = await tempDir("codebit-quadro-legacy-");
    const legacySeries = join(legacyRoot, "world-in-graphs");
    await mkdir(join(legacySeries, ".quadro"), { recursive: true });
    await writeFile(
      join(legacySeries, "BIBLIA.md"),
      "# World In Graphs\nBar chart races.",
    );
    await writeFile(
      join(legacySeries, ".quadro", "serie.json"),
      JSON.stringify({
        nome: "World In Graphs",
        canalNome: "World In Graphs",
        formato: "dados",
        idioma: "en",
        episodios: [{ numero: 1, titulo: "Top 10 Economies" }],
      }),
    );
    const imported = await studio.importWorkspace(legacyRoot);
    expect(imported.seriesImported).toBe(1);
    expect(imported.episodesImported).toBe(1);
  });

  it("serve mídia de episódio com HTTP Range (206) e bloqueia path traversal no codebit-server", async () => {
    const dataDir = await tempDir("codebit-studio-srv-");
    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());

    const ch = srv.studio.saveChannel({ name: "Canal Teste" });
    const sr = await srv.studio.saveSeries({
      channelId: ch.id,
      name: "Série Teste",
      format: "pixel",
    });
    const ep = await srv.studio.createEpisode({
      seriesId: sr.id,
      title: "Ep Streaming",
    });
    const fakeVideo = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    await writeFile(join(ep.folder, "final.mp4"), fakeVideo);
    await writeFile(join(sr.folder, "fora.txt"), "nao-acessar");

    // Unauthenticated request returns 401
    const unauth = await fetch(
      `${srv.url}/media/studio/${encodeURIComponent(ep.id)}?file=final.mp4`,
    );
    expect(unauth.status).toBe(401);

    // Authenticated Range request returns 206 Partial Content with exact byte slice
    const ranged = await fetch(
      `${srv.url}/media/studio/${encodeURIComponent(ep.id)}?file=final.mp4&token=${encodeURIComponent(srv.token)}`,
      { headers: { Range: "bytes=4-13" } },
    );
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-type")).toBe("video/mp4");
    expect(ranged.headers.get("content-range")).toBe(
      `bytes 4-13/${fakeVideo.length}`,
    );
    expect(await ranged.text()).toBe("456789ABCD");

    // Path traversal outside episode folder is rejected with 404
    const traversal = await fetch(
      `${srv.url}/media/studio/${encodeURIComponent(ep.id)}?file=../../fora.txt&token=${encodeURIComponent(srv.token)}`,
    );
    expect(traversal.status).toBe(404);
  });

  it("importa somente configurações (canais + contas cifradas) e publica/agenda no YouTube via API mockada", async () => {
    const dataDir = await tempDir("codebit-studio-cfg-");
    const wsDir = await tempDir("codebit-studio-cfg-ws-");
    const crypto = createFileCrypto(join(dataDir, "master.key"));
    const store = new Store(dataDir);
    cleanups.push(() => store.close());
    const runtime = new Runtime(store, () => {}, () => undefined);
    cleanups.push(() => runtime.close());

    const calls: { url: string; method: string; body?: string }[] = [];
    const mockFetch: typeof fetch = (async (input: any, init?: any) => {
      const url = String(input);
      const method = init?.method || "GET";
      const bodyStr =
        typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url, method, body: bodyStr });

      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(
          JSON.stringify({ access_token: "ya29.fake-access", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos")) {
        return new Response("", {
          status: 200,
          headers: { Location: "https://upload.example/resumable-session-1" },
        });
      }
      if (url === "https://upload.example/resumable-session-1") {
        return new Response(JSON.stringify({ id: "ytVideo999" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.startsWith("https://www.googleapis.com/upload/youtube/v3/thumbnails/set")) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const studio = new StudioService(store, runtime, () => {}, {
      workspaceRoot: wsDir,
      crypto,
      fetchFn: mockFetch,
    });

    const bundle: QuadroConfigBundle = {
      version: 1,
      exportedAt: "2026-11-28T15:00:00.000Z",
      channels: [
        {
          id: "ch-manga",
          name: "MangaToPixel",
          language: "en",
          color: "#64ce8e",
          scheduleHint: "18:30",
          accounts: { youtube: "yt-manga" },
        },
        {
          id: "ch-missao",
          name: "Missão Falhada",
          language: "pt-BR",
          color: "#e6b455",
          scheduleHint: "10:00",
        },
      ],
      accounts: [
        {
          id: "yt-manga",
          platform: "youtube",
          name: "MangaToPixel",
          originName: "Origem padrao",
          secret: {
            platform: "youtube",
            clientId: "cid-123",
            clientSecret: "csecret-never-leak",
            refreshToken: "rtoken-never-leak",
          },
        },
        {
          id: "yt-missao",
          platform: "youtube",
          name: "Missão Falhada",
          originName: "Origem padrao",
          secret: {
            platform: "youtube",
            clientId: "cid-456",
            clientSecret: "csecret-missao",
            refreshToken: "rtoken-missao",
          },
        },
      ],
    };

    const imported = studio.importQuadroConfig(bundle);
    expect(imported).toEqual({
      channelsImported: 2,
      accountsImported: 2,
      linkedChannels: 2,
    });

    // Re-importing is idempotent and does not touch catalog (series/episodes remain empty)
    const reimported = studio.importQuadroConfig(bundle);
    expect(reimported.channelsImported).toBe(2);

    const st = studio.state();
    expect(st.channels).toHaveLength(2);
    expect(st.accounts).toHaveLength(2);
    expect(st.series).toHaveLength(0);
    expect(st.episodes).toHaveLength(0);

    // Exact-name fallback linked Missão Falhada to yt-missao
    const missao = st.channels.find((c) => c.id === "ch-missao");
    expect(missao?.accounts?.youtube).toBe("yt-missao");

    // Secrets NEVER appear in public StudioState or plaintext in SQLite
    const publicJson = JSON.stringify(st);
    expect(publicJson).not.toContain("rtoken-never-leak");
    expect(publicJson).not.toContain("csecret-never-leak");
    const rawSecret = store.get<{ id: string; data: string }>(
      "studio-account-secret",
      "yt-manga",
    );
    expect(rawSecret.data).not.toContain("rtoken-never-leak");

    // Test OAuth account refresh
    const checked = await studio.testAccount("yt-manga");
    expect(checked.ok).toBe(true);
    expect(checked.account.tokenExpired).toBe(false);
    expect(checked.account.lastCheckedAt).toBeTruthy();

    // Publish + schedule episode to YouTube with thumbnail
    const series = await studio.saveSeries({
      channelId: "ch-manga",
      name: "TBATE",
      format: "pixel",
    });
    const ep = await studio.createEpisode({
      seriesId: series.id,
      title: "Clímax em Pixel",
    });
    await writeFile(join(ep.folder, "final.mp4"), Buffer.from("fake-mp4-bytes"));
    await writeFile(join(ep.folder, "capa.png"), PNG_1X1);
    await studio.updateEpisode(ep.id, {
      videoFile: "final.mp4",
      coverFile: "capa.png",
      publish: {
        title: "Arthur vs Alea — Pixel Art Short",
        description: "Epic fight in 16-bit.",
        tags: ["pixelart", "shorts"],
        platforms: ["youtube"],
        visibility: "public",
        status: "pronto",
      },
    });

    const futureIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const published = await studio.publishEpisode(ep.id, {
      scheduledAt: futureIso,
      visibility: "public",
    });
    expect(published.result.videoId).toBe("ytVideo999");
    expect(published.result.url).toBe("https://youtu.be/ytVideo999");
    expect(published.result.thumbnailUploaded).toBe(true);
    expect(published.episode.status).toBe("agendado");
    expect(published.episode.publish?.publishedUrl).toBe(
      "https://youtu.be/ytVideo999",
    );

    // Resumable upload init must set privacyStatus="private" when publishAt is set
    const initCall = calls.find((c) =>
      c.url.startsWith("https://www.googleapis.com/upload/youtube/v3/videos"),
    );
    expect(initCall?.body).toBeTruthy();
    const initPayload = JSON.parse(initCall!.body!);
    expect(initPayload.status.privacyStatus).toBe("private");
    expect(initPayload.status.publishAt).toBeTruthy();

    // Removing account unlinks channel and deletes encrypted secret
    studio.removeAccount("yt-manga");
    const afterRemove = studio.state();
    expect(afterRemove.accounts).toHaveLength(1);
    expect(
      afterRemove.channels.find((c) => c.id === "ch-manga")?.accounts?.youtube,
    ).toBeUndefined();
    expect(() =>
      store.get("studio-account-secret", "yt-manga"),
    ).toThrow();
  });

  it("aceita studio.config.import com campos nulos (PowerShell ConvertTo-Json) via RPC HTTP do codebit-server", async () => {
    const dataDir = await tempDir("codebit-studio-rpc-cfg-");
    const srv = await startCodebitServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      autoDetect: false,
      imageMcpPath: "noop",
    });
    cleanups.push(() => srv.close());

    const psJson = JSON.stringify({
      version: 1,
      exportedAt: "2026-11-28T15:00:00Z",
      channels: [
        {
          id: "c1",
          name: "Zap dos Heróis",
          handle: null,
          language: "pt-BR",
          color: "#64ce8e",
          rules: null,
          scheduleHint: "12:00",
          accounts: { youtube: "yt-zap" },
        },
      ],
      accounts: [
        {
          id: "yt-zap",
          platform: "youtube",
          name: "Zap dos Heróis",
          channelExternalId: null,
          originName: "Origem padrao",
          secret: {
            platform: "youtube",
            clientId: "cid-zap",
            clientSecret: "csec-zap",
            refreshToken: "rtok-zap",
            tokenUri: "https://oauth2.googleapis.com/token",
            channelId: null,
          },
        },
      ],
    });

    const res = await fetch(`${srv.url}/api/call`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${srv.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        method: "studio.config.import",
        args: { json: psJson },
      }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.result).toEqual({
      channelsImported: 1,
      accountsImported: 1,
      linkedChannels: 1,
    });
    expect(srv.studio.state().accounts[0].name).toBe("Zap dos Heróis");
  });
});
