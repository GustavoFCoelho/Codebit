import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "../src/main/store";
import { Runtime } from "../src/main/runtime";
import { StudioService } from "../src/main/studio";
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
});
