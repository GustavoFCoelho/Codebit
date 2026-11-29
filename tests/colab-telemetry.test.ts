import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Store } from "../src/main/store";
import { createFileCrypto } from "../src/main/platform";
import {
  collectMachineTelemetry,
  parseLinuxMeminfo,
  parseNvidiaSmiCsv,
} from "../src/main/telemetry";
import {
  ColabService,
  ELDEN_RING_ESSENTIAL_FILTERS,
  QUADRO_REUSABLE_FILTERS,
  buildColabBootstrapPython,
  extractRcloneAuthorizeToken,
  formatRcloneDriveHint,
  normalizeRcloneConf,
  parseColabSessions,
  parseColabUsage,
  rcloneConfHasRefreshToken,
  type ColabRunner,
} from "../src/main/colab";
import { ephemeralVmNotes } from "../src/main/extensions";
import { MobileBridge } from "../src/main/mobile-bridge";

const temps: string[] = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "codebit-colab-test-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 80,
    });
  }
});

describe("Machine Telemetry", () => {
  it("parses nvidia-smi CSV metrics accurately", () => {
    const gpu = parseNvidiaSmiCsv(
      "NVIDIA RTX PRO 6000 Blackwell Server Edition, 42, 18432, 97887, 54, 148.6, 600.0\n",
    );
    expect(gpu).toEqual({
      name: "NVIDIA RTX PRO 6000 Blackwell Server Edition",
      utilPct: 42,
      memUsedMiB: 18432,
      memTotalMiB: 97887,
      tempC: 54,
      powerW: 149,
      powerLimitW: 600,
    });
    expect(parseNvidiaSmiCsv("")).toBeUndefined();
  });

  it("parses Linux /proc/meminfo using MemAvailable", () => {
    const mem = parseLinuxMeminfo(
      [
        "MemTotal:       16384000 kB",
        "MemFree:         1000000 kB",
        "MemAvailable:   12288000 kB",
      ].join("\n"),
    );
    expect(mem).toEqual({
      totalBytes: 16384000 * 1024,
      availableBytes: 12288000 * 1024,
    });
  });

  it("collects machine telemetry with mocked GPU runner", async () => {
    const dir = tempDir();
    const scratch = join(dir, "scratch");
    const deliv = join(dir, "deliverables");
    mkdirSync(scratch, { recursive: true });
    mkdirSync(deliv, { recursive: true });
    writeFileSync(join(scratch, "tmp.bin"), Buffer.alloc(4096));
    writeFileSync(join(deliv, "video.mp4"), Buffer.alloc(1024));

    const t = await collectMachineTelemetry({
      startedAt: Date.now() - 125_000,
      activeTasks: 2,
      workspaceDir: dir,
      scratchDir: scratch,
      deliverablesDir: deliv,
      platform: "linux",
      meminfoContent: "MemTotal: 10000000 kB\nMemAvailable: 6000000 kB\n",
      runner: async () => ({
        code: 0,
        stdout: "NVIDIA L4, 75, 12000, 23034, 62, 55.2, 72.0\n",
        stderr: "",
      }),
    });

    expect(t.gpu?.name).toBe("NVIDIA L4");
    expect(t.gpu?.utilPct).toBe(75);
    expect(t.memTotalBytes).toBe(10000000 * 1024);
    expect(t.memFreeBytes).toBe(6000000 * 1024);
    expect(t.memUsedBytes).toBe(4000000 * 1024);
    expect(t.scratchBytes).toBe(4096);
    expect(t.deliverablesCount).toBe(1);
    expect(t.activeTasks).toBe(2);
    expect(t.uptimeSec).toBeGreaterThanOrEqual(120);
  });
});

describe("ColabService (hermetic)", () => {
  it("normalizes single-line and raw-JSON RCLONE_CONF values into valid INI", () => {
    const singleLine =
      '[gdrive] type = drive scope = drive token = {"access_token":"abc","refresh_token":"xyz"}';
    expect(normalizeRcloneConf(singleLine)).toBe(
      '[gdrive]\ntype = drive\nscope = drive\ntoken = {"access_token":"abc","refresh_token":"xyz"}',
    );
    const rawJson = '{"access_token":"abc","refresh_token":"xyz"}';
    expect(normalizeRcloneConf(rawJson)).toBe(
      '[gdrive]\ntype = drive\nscope = drive\ntoken = {"access_token":"abc","refresh_token":"xyz"}',
    );
  });

  it("parses colab usage and sessions output", () => {
    const usage = parseColabUsage(
      "Current balance: 184.50 compute units\nUsage rate: 10.00/hr\nActive assignments: 1\n",
    );
    expect(usage?.currentBalance).toBe(184.5);
    expect(usage?.consumptionRateHourly).toBe(10);
    expect(usage?.assignmentsCount).toBe(1);
    expect(usage?.estimatedHoursLeft).toBe(18.45);

    const sessions = parseColabSessions(
      "[codebit] m-s-abc123 | Hardware: G4 | Shape: Standard | Variant: GPU\n",
    );
    expect(sessions).toEqual([
      {
        name: "codebit",
        endpoint: "m-s-abc123",
        hardware: "G4",
        shape: "Standard",
        variant: "GPU",
      },
    ]);
  });

  it("encrypts boot secrets without leaking them in state or logs, and boots VM with fallback", async () => {
    const dir = tempDir();
    const store = new Store(dir);
    const crypto = createFileCrypto(join(dir, "master.key"));
    const calls: string[][] = [];

    const runner: ColabRunner = {
      async detect() {
        return {
          spec: { bin: "mock-colab", prefixArgs: [] },
          version: "colab 0.8.0",
        };
      },
      async run(_spec, args, opts) {
        calls.push(args);
        if (args.includes("usage")) {
          return {
            code: 0,
            stdout:
              "Current balance: 190.00 compute units\nUsage rate: 5.00/hr\nActive assignments: 1\n",
            stderr: "",
            needsAuth: false,
          };
        }
        if (args.includes("sessions")) {
          return {
            code: 0,
            stdout:
              "[codebit] m-s-xyz | Hardware: L4 | Shape: Standard | Variant: GPU\n",
            stderr: "",
            needsAuth: false,
          };
        }
        if (args.includes("new")) {
          // Simulate G4 capacity failure followed by A100 (highest VRAM fallback) success.
          if (args.includes("G4")) {
            return {
              code: 1,
              stdout: "",
              stderr: "[colab] Allocation refused: G4 unavailable",
              needsAuth: false,
            };
          }
          opts?.onLine?.("Allocated A100 runtime", "stdout");
          return { code: 0, stdout: "ok", stderr: "", needsAuth: false };
        }
        if (args.includes("exec")) {
          opts?.onLine?.("CODEBIT_READY_GPU=NVIDIA A100-SXM4-80GB", "stdout");
          opts?.onLine?.("CODEBIT_READY_URL=http://100.88.1.2:4789", "stdout");
          opts?.onLine?.("CODEBIT_READY_TOKEN=secret-boot-token-999", "stdout");
          return { code: 0, stdout: "", stderr: "", needsAuth: false };
        }
        if (args.includes("stop")) {
          return { code: 0, stdout: "stopped", stderr: "", needsAuth: false };
        }
        return { code: 0, stdout: "", stderr: "", needsAuth: false };
      },
      spawnInteractive() {
        throw new Error("not used in this test");
      },
    };

    const service = new ColabService({
      store,
      crypto,
      emit: () => {},
      runner,
    });

    service.saveConfig({
      gpu: "G4",
      fallbackGpu: true,
      tsAuthKey: "tskey-auth-super-secret",
      rcloneConf: "[gdrive]\ntype = drive\ntoken = secret",
    });

    const stBefore = service.state();
    expect(stBefore.config.hasTsAuthKey).toBe(true);
    expect(stBefore.config.hasRcloneConf).toBe(true);
    expect(JSON.stringify(stBefore)).not.toContain("tskey-auth-super-secret");
    expect(JSON.stringify(stBefore)).not.toContain("token = secret");

    const boot = await service.startVm({ gpu: "G4", fallbackGpu: true });
    expect(boot.url).toBe("http://100.88.1.2:4789");
    expect(boot.token).toBe("secret-boot-token-999");
    expect(boot.gpu).toBe("NVIDIA A100-SXM4-80GB");
    expect(
      calls.some((a) => a.includes("new") && a.includes("A100") && a.includes("--high-mem")),
    ).toBe(true);

    // Ensure token was never leaked into bootLog.
    const stAfter = service.state();
    expect(stAfter.bootLog.join("\n")).not.toContain("secret-boot-token-999");
    expect(stAfter.usage?.currentBalance).toBe(190);
    expect(stAfter.sessions.length).toBe(1);

    await service.stopVm("codebit");
    expect(calls.some((a) => a.includes("stop"))).toBe(true);

    calls.length = 0;
    const restarted = await service.restartService("codebit");
    expect(restarted.url).toBe("http://100.88.1.2:4789");
    expect(calls.some((a) => a.includes("exec"))).toBe(true);
    expect(calls.some((a) => a.includes("new"))).toBe(false);
    expect(calls.some((a) => a.includes("stop"))).toBe(false);
    store.close();
  });

  it("exports an autonomous mobile QR bundle with normalized rclone config and secrets", () => {
    const dir = tempDir();
    const store = new Store(dir);
    const crypto = createFileCrypto(join(dir, "master.key"));
    const service = new ColabService({
      store,
      crypto,
      emit: () => {},
      secretFallback: (name) =>
        name === "CODEBIT_VAULT_PASSPHRASE" ? "vault-pass-123" : undefined,
    });

    service.saveConfig({
      gpu: "G4",
      fallbackGpu: true,
      tsHostname: "codebit-colab",
      tsAuthKey: "tskey-auth-mobile-bundle",
      rcloneConf:
        '[gdrive] type = drive scope = drive token = {"access_token":"ya29.super-long-ephemeral-token","token_type":"Bearer","refresh_token":"1//0refresh-token-value-12345","expiry":"2026-11-28T20:00:00Z"}',
    });

    const bundle = service.exportMobileBundle();
    expect(bundle.uri.startsWith("codebit-colab://v1/")).toBe(true);
    expect(bundle.hasRclone).toBe(true);
    expect(bundle.hasTailscale).toBe(true);
    expect(bundle.hasVault).toBe(true);

    const encoded = bundle.uri.slice("codebit-colab://v1/".length);
    const decoded = JSON.parse(
      gunzipSync(Buffer.from(encoded, "base64url")).toString("utf8"),
    ) as Record<string, unknown>;
    // Defaults (gpu=G4, fallbackGpu=true) are omitted to keep the QR compact.
    expect(decoded.gpu).toBeUndefined();
    expect(decoded.fallbackGpu).toBeUndefined();
    expect(decoded.tsAuthKey).toBe("tskey-auth-mobile-bundle");
    expect(decoded.vaultPassphrase).toBe("vault-pass-123");
    // Ephemeral access_token is stripped while refresh_token is preserved for rclone auto-refresh.
    expect(String(decoded.rcloneConf)).not.toContain("ya29.super-long-ephemeral-token");
    expect(decoded.rcloneConf).toBe(
      '[gdrive]\ntype = drive\nscope = drive\ntoken = {"access_token":"expired","token_type":"Bearer","refresh_token":"1//0refresh-token-value-12345","expiry":"2000-01-01T00:00:00Z"}',
    );

    // Public state must never expose exported secret values.
    const stJson = JSON.stringify(service.state());
    expect(stJson).not.toContain("tskey-auth-mobile-bundle");
    expect(stJson).not.toContain("vault-pass-123");
    expect(stJson).not.toContain("refresh_token");
    store.close();
  });

  it("authorizes and tests rclone Google Drive hermetically without leaking tokens", async () => {
    const dir = tempDir();
    const store = new Store(dir);
    const crypto = createFileCrypto(join(dir, "master.key"));

    const rawAuthorizeOut = [
      "Paste the following into your remote machine --->",
      '{"access_token":"ya29.fresh","token_type":"Bearer","refresh_token":"1//0fresh-refresh-token","expiry":"2026-11-29T00:00:00Z"}',
      "<---End paste",
    ].join("\n");
    expect(extractRcloneAuthorizeToken(rawAuthorizeOut)).toContain("1//0fresh-refresh-token");
    expect(
      rcloneConfHasRefreshToken(
        '[gdrive]\ntype = drive\ntoken = {"access_token":"ya29.only","expiry":"2026-11-29T00:00:00Z"}',
      ),
    ).toBe(false);
    expect(
      rcloneConfHasRefreshToken(
        '[gdrive]\ntype = drive\ntoken = {"access_token":"ya29.ok","refresh_token":"1//0permanent-refresh-token"}',
      ),
    ).toBe(true);
    expect(formatRcloneDriveHint("token expired and there's no refresh token")).toContain(
      "refresh_token",
    );
    expect(formatRcloneDriveHint("oauth2: invalid_grant Token has been expired or revoked")).toContain(
      "Conectar Google Drive (1 clique)",
    );

    const service = new ColabService({
      store,
      crypto,
      emit: () => {},
      dataDir: dir,
      rcloneExec: async (args) => {
        if (args[0] === "authorize") {
          return { code: 0, stdout: rawAuthorizeOut, stderr: "" };
        }
        if (args[0] === "about") {
          return {
            code: 0,
            stdout: JSON.stringify({
              total: 100_000_000_000,
              used: 20_000_000_000,
              free: 80_000_000_000,
            }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const authRes = await service.authorizeRclone();
    expect(authRes.ok).toBe(true);
    expect(authRes.freeBytes).toBe(80_000_000_000);
    expect(authRes.state.config.hasRcloneConf).toBe(true);
    expect(JSON.stringify(authRes.state)).not.toContain("1//0fresh-refresh-token");

    const testRes = await service.testRclone();
    expect(testRes.ok).toBe(true);
    expect(testRes.remote).toBe("gdrive");
    store.close();
  });

  it("stops and restarts externally started (APK '[?]') Colab VMs directly by endpoint", async () => {
    const dir = tempDir();
    const store = new Store(dir);
    const crypto = createFileCrypto(join(dir, "master.key"));
    const cliCalls: string[][] = [];
    const pyCalls: Array<{ code: string; args: string[] }> = [];
    let activeEndpoint: string | null = "gpu-l4-s-apk-123";

    const runner: ColabRunner = {
      async detect() {
        return {
          spec: { bin: "mock-colab", prefixArgs: [] },
          version: "colab 0.8.0",
        };
      },
      async run(_spec, args, opts) {
        cliCalls.push(args);
        if (args.includes("usage")) {
          return {
            code: 0,
            stdout: `Current balance: 180.00 compute units\nUsage rate: 2.00/hr\nActive assignments: ${activeEndpoint ? 1 : 0}\n`,
            stderr: "",
            needsAuth: false,
          };
        }
        if (args.includes("sessions")) {
          return {
            code: 0,
            stdout: activeEndpoint
              ? `[?] ${activeEndpoint} | Hardware: L4 | Shape: Standard | Variant: GPU\n`
              : "[colab] No active sessions found on server.\n",
            stderr: "",
            needsAuth: false,
          };
        }
        if (args.includes("exec")) {
          opts?.onLine?.("CODEBIT_READY_GPU=NVIDIA L4", "stdout");
          opts?.onLine?.("CODEBIT_READY_URL=http://100.88.1.9:4789", "stdout");
          opts?.onLine?.("CODEBIT_READY_TOKEN=tok-adopted-123", "stdout");
          return { code: 0, stdout: "", stderr: "", needsAuth: false };
        }
        if (args.includes("stop")) {
          return {
            code: 0,
            stdout: "[colab] Session 'codebit' not found.\n",
            stderr: "",
            needsAuth: false,
          };
        }
        return { code: 0, stdout: "", stderr: "", needsAuth: false };
      },
      async runPython(_spec, code, args) {
        pyCalls.push({ code, args });
        if (code.includes("state.client.unassign")) {
          activeEndpoint = null;
        }
        return { code: 0, stdout: "ok", stderr: "", needsAuth: false };
      },
      spawnInteractive() {
        throw new Error("not used");
      },
    };

    const service = new ColabService({ store, crypto, emit: () => {}, runner });
    await service.refresh();
    expect(service.state().sessions[0]?.name).toBe("?");

    // Restarting an APK-started VM should adopt it as "codebit" then run exec -s codebit.
    const restarted = await service.restartService("?", "gpu-l4-s-apk-123");
    expect(restarted.url).toBe("http://100.88.1.9:4789");
    expect(pyCalls.some((c) => c.code.includes("state.store.add") && c.args[0] === "gpu-l4-s-apk-123")).toBe(true);
    expect(cliCalls.some((a) => a.includes("exec") && a.includes("codebit"))).toBe(true);

    // Stopping an APK-started VM should unassign it directly by endpoint even without local sessions.json entry.
    const afterStop = await service.stopVm("?", "gpu-l4-s-apk-123");
    expect(pyCalls.some((c) => c.code.includes("state.client.unassign") && c.args[0] === "gpu-l4-s-apk-123")).toBe(true);
    expect(afterStop.sessions).toHaveLength(0);
    store.close();
  });

  it("pushes selected Elden Ring + Quadro packs with safe additive filters and pulls VM assets back", async () => {
    const dir = tempDir();
    const erDir = join(dir, "ERGame");
    const sbDir = join(dir, "Smithbox");
    const vwDir = join(dir, "VideoWorks");
    const genDir = join(dir, "Generated");
    mkdirSync(erDir, { recursive: true });
    mkdirSync(sbDir, { recursive: true });
    mkdirSync(vwDir, { recursive: true });

    const store = new Store(dir);
    const crypto = createFileCrypto(join(dir, "master.key"));
    const rcloneCalls: string[][] = [];

    const service = new ColabService({
      store,
      crypto,
      emit: () => {},
      dataDir: dir,
      rcloneExec: async (args) => {
        rcloneCalls.push(args);
        return {
          code: 0,
          stdout: "Transferred: 120 MiB / 120 MiB, 100%, 24 MiB/s, ETA 0s\n",
          stderr: "",
        };
      },
    });
    service.saveConfig({
      rcloneConf:
        '[gdrive]\ntype = drive\nscope = drive\ntoken = {"access_token":"x","refresh_token":"1//0refresh-token-valid"}',
    });

    // Verify safety filters exclude sensitive/heavy items and include essential modding folders.
    expect(ELDEN_RING_ESSENTIAL_FILTERS).toContain("+ /parts/**");
    expect(ELDEN_RING_ESSENTIAL_FILTERS).toContain("+ /chr/**");
    expect(ELDEN_RING_ESSENTIAL_FILTERS).toContain("+ /regulation.bin");
    expect(ELDEN_RING_ESSENTIAL_FILTERS).not.toContain("/map/**");
    expect(QUADRO_REUSABLE_FILTERS).toContain("- *chave*");
    expect(QUADRO_REUSABLE_FILTERS).toContain("- /_vendor/**");
    expect(QUADRO_REUSABLE_FILTERS).toContain("- /quadro-config-import.json");
    expect(QUADRO_REUSABLE_FILTERS).toContain("- /*/episodios/**");

    const pushed = await service.pushAssetsToDrive({
      includeSmithbox: true,
      includeQuadro: true,
      includeEldenRing: true,
      erGamePath: erDir,
      smithboxPath: sbDir,
      videoWorksPath: vwDir,
    });
    expect(pushed.assetSync?.running).toBe(false);
    expect(pushed.assetSync?.lastCompletedAt).toBeTruthy();
    // Strictly uses additive `copy` (never destructive `sync`)!
    expect(rcloneCalls.every((a) => a[0] === "copy")).toBe(true);
    expect(rcloneCalls.some((a) => a[2] === "gdrive:CodebitCloud/assets/Smithbox")).toBe(true);
    expect(rcloneCalls.some((a) => a[2] === "gdrive:CodebitCloud/quadro-assets")).toBe(true);
    expect(rcloneCalls.some((a) => a[2] === "gdrive:CodebitCloud/elden-ring/Game")).toBe(true);

    rcloneCalls.length = 0;
    const pulled = await service.pullAssetsFromDrive({
      videoWorksPath: vwDir,
      generatedLocalPath: genDir,
    });
    expect(pulled.assetSync?.running).toBe(false);
    expect(rcloneCalls.some((a) => a[0] === "copy" && a.includes("--update") && a[1] === "gdrive:CodebitCloud/quadro-assets")).toBe(true);
    expect(rcloneCalls.some((a) => a[0] === "copy" && a.includes("--update") && a[1] === "gdrive:CodebitCloud/generated-assets")).toBe(true);

    // Verify VM system notes expose the Drive-backed paths to all agents.
    const prevEnv = {
      CODEBIT_EPHEMERAL_VM: process.env.CODEBIT_EPHEMERAL_VM,
      CODEBIT_ER_GAME_DIR: process.env.CODEBIT_ER_GAME_DIR,
      SMITHBOX_DIR: process.env.SMITHBOX_DIR,
      CODEBIT_VIDEO_WORKS: process.env.CODEBIT_VIDEO_WORKS,
      CODEBIT_GENERATED_ASSETS_DIR: process.env.CODEBIT_GENERATED_ASSETS_DIR,
    };
    try {
      process.env.CODEBIT_EPHEMERAL_VM = "1";
      process.env.CODEBIT_ER_GAME_DIR = "/content/elden-ring";
      process.env.SMITHBOX_DIR = "/content/assets/Smithbox";
      process.env.CODEBIT_VIDEO_WORKS = "/content/video-works";
      process.env.CODEBIT_GENERATED_ASSETS_DIR = "/content/assets/generated";
      const notes = ephemeralVmNotes("/tmp/codebit-scratch/t1", "/tmp/codebit-deliverables");
      expect(notes).toContain("/content/elden-ring");
      expect(notes).toContain("/content/assets/Smithbox");
      expect(notes).toContain("/content/video-works");
      expect(notes).toContain("/content/assets/generated");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    store.close();
  });
});

describe("MobileBridge HTTP server", () => {
  it("enforces Bearer auth on /api/call while serving PWA manifest publicly", async () => {
    const dir = tempDir();
    const rendererDir = join(dir, "renderer");
    mkdirSync(rendererDir, { recursive: true });
    writeFileSync(
      join(rendererDir, "manifest.webmanifest"),
      JSON.stringify({ name: "Codebit" }),
    );
    writeFileSync(join(rendererDir, "index.html"), "<html><body>ok</body></html>");

    const store = new Store(dir);
    const bridge = new MobileBridge({
      dataDir: dir,
      rendererDir,
      store,
      host: "127.0.0.1",
      handleRpc: async (method) => ({ echoed: method }),
      mentionedImage: async () => "",
      mediaAsset: async () => "",
    });

    const info = await bridge.start(0);
    expect(info.running).toBe(true);
    expect(info.token).toBeTruthy();
    const base = `http://127.0.0.1:${info.port}`;

    try {
      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(200);

      const manifest = await fetch(`${base}/manifest.webmanifest`);
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get("content-type")).toContain("manifest+json");

      const unauth = await fetch(`${base}/api/call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: "server.info", args: {} }),
      });
      expect(unauth.status).toBe(401);

      const authed = await fetch(`${base}/api/call`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${info.token}`,
        },
        body: JSON.stringify({ method: "server.info", args: {} }),
      });
      expect(authed.status).toBe(200);
      const body = (await authed.json()) as { ok: boolean; result: { echoed: string } };
      expect(body.ok).toBe(true);
      expect(body.result.echoed).toBe("server.info");
    } finally {
      await bridge.stop();
      store.close();
    }
  });

  it("executes keepalive.py ping (with 401 OAuth refresh & X-Colab-Tunnel header) and clean unassign", async () => {
    const { createServer } = await import("node:http");
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { readFileSync } = await import("node:fs");
    const execFileAsync = promisify(execFile);

    const dir = tempDir();
    const stateFile = join(dir, "keepalive.json");
    writeFileSync(
      stateFile,
      JSON.stringify({
        endpoint: "gpu-g4-s-test-999",
        accessToken: "expired-access-token",
        refreshToken: "valid-refresh-token",
        expiresAtMs: Date.now() + 600_000,
        clientId: "cid-123",
        clientSecret: "csec-456",
      }),
      "utf8",
    );

    const seen: Array<{ method: string; url: string; auth?: string; tunnel?: string; xsrf?: string }> = [];
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const url = req.url || "";
        seen.push({
          method: req.method || "",
          url,
          auth: String(req.headers.authorization || ""),
          tunnel: String(req.headers["x-colab-tunnel"] || ""),
          xsrf: String(req.headers["x-goog-colab-token"] || ""),
        });
        if (url === "/token") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ access_token: "fresh-access-token", expires_in: 3600 }));
          return;
        }
        if (url === "/tun/m/gpu-g4-s-test-999/keep-alive/") {
          if (req.headers.authorization !== "Bearer fresh-access-token") {
            res.writeHead(401).end();
            return;
          }
          res.writeHead(200).end("ok");
          return;
        }
        if (url.startsWith("/tun/m/unassign/gpu-g4-s-test-999")) {
          if (req.method === "GET") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(")]}'\n" + JSON.stringify({ token: "xsrf-abc" }));
            return;
          }
          if (req.method === "POST" && req.headers["x-goog-colab-token"] === "xsrf-abc") {
            res.writeHead(200).end("unassigned");
            return;
          }
        }
        res.writeHead(404).end();
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    const pyBin = process.platform === "win32" ? "python" : "python3";
    const env = {
      ...process.env,
      CODEBIT_COLAB_KEEPALIVE_FILE: stateFile,
      CODEBIT_COLAB_DOMAIN: base,
      CODEBIT_OAUTH_TOKEN_URL: `${base}/token`,
    };

    try {
      await execFileAsync(pyBin, ["cloud/colab/keepalive.py", "ping"], { env });
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
        "GET /tun/m/gpu-g4-s-test-999/keep-alive/",
        "POST /token",
        "GET /tun/m/gpu-g4-s-test-999/keep-alive/",
      ]);
      expect(seen[2].tunnel).toBe("Google");
      expect(seen[2].auth).toBe("Bearer fresh-access-token");

      const updated = JSON.parse(readFileSync(stateFile, "utf8"));
      expect(updated.accessToken).toBe("fresh-access-token");

      await execFileAsync(pyBin, ["cloud/colab/keepalive.py", "unassign"], { env });
      expect(seen.slice(-2).map((s) => `${s.method} ${s.url}`)).toEqual([
        "GET /tun/m/unassign/gpu-g4-s-test-999?authuser=0",
        "POST /tun/m/unassign/gpu-g4-s-test-999?authuser=0",
      ]);
      expect(seen[seen.length - 1].xsrf).toBe("xsrf-abc");

      const bootPy = buildColabBootstrapPython({
        repo: "https://example.com/repo.git",
        branch: "main",
        tsHostname: "codebit-colab",
        idleMinutes: 25,
        colabKeepalive: {
          endpoint: "gpu-g4-s-test-999",
          accessToken: "fresh-access-token",
        },
      });
      expect(bootPy).toContain("/run/codebit-colab-keepalive.json");
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
