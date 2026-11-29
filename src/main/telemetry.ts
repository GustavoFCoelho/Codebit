import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readdir, stat, statfs } from "node:fs/promises";
import { cpus, freemem, homedir, hostname, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import type {
  MachineGpuTelemetry,
  MachineTelemetry,
  VmProtection,
} from "../shared/types";

export interface TelemetryCommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type TelemetryRunner = (
  cmd: string,
  args: string[],
  timeoutMs: number,
) => Promise<TelemetryCommandResult>;

const defaultRunner: TelemetryRunner = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as NodeJS.ErrnoException).code === "number"
            ? Number((err as NodeJS.ErrnoException).code)
            : err
              ? 1
              : 0;
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code,
        });
      },
    );
  });

export function parseNvidiaSmiCsv(raw: string): MachineGpuTelemetry | undefined {
  const line = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return undefined;
  const parts = line.split(",").map((p) => p.trim());
  if (parts.length < 4) return undefined;
  const num = (v?: string) => {
    if (!v || v === "[N/A]" || v === "N/A") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const utilPct = num(parts[1]);
  const memUsedMiB = num(parts[2]);
  const memTotalMiB = num(parts[3]);
  if (
    utilPct === undefined ||
    memUsedMiB === undefined ||
    memTotalMiB === undefined ||
    memTotalMiB <= 0
  ) {
    return undefined;
  }
  return {
    name: parts[0],
    utilPct: Math.max(0, Math.min(100, Math.round(utilPct))),
    memUsedMiB: Math.max(0, Math.round(memUsedMiB)),
    memTotalMiB: Math.max(1, Math.round(memTotalMiB)),
    tempC: num(parts[4]) !== undefined ? Math.round(num(parts[4])!) : undefined,
    powerW: num(parts[5]) !== undefined ? Math.round(num(parts[5])!) : undefined,
    powerLimitW:
      num(parts[6]) !== undefined ? Math.round(num(parts[6])!) : undefined,
  };
}

export function parseLinuxMeminfo(
  raw: string,
): { totalBytes: number; availableBytes: number } | undefined {
  const totalMatch = /^MemTotal:\s+(\d+)\s+kB/m.exec(raw);
  const availMatch = /^MemAvailable:\s+(\d+)\s+kB/m.exec(raw);
  if (!totalMatch) return undefined;
  const totalBytes = Number(totalMatch[1]) * 1024;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return undefined;
  if (availMatch) {
    const availableBytes = Number(availMatch[1]) * 1024;
    if (Number.isFinite(availableBytes) && availableBytes >= 0) {
      return { totalBytes, availableBytes: Math.min(totalBytes, availableBytes) };
    }
  }
  const freeMatch = /^MemFree:\s+(\d+)\s+kB/m.exec(raw);
  const availableBytes = freeMatch ? Number(freeMatch[1]) * 1024 : 0;
  return { totalBytes, availableBytes: Math.min(totalBytes, availableBytes) };
}

async function readMemoryStats(
  platform: string,
  meminfoContent?: string,
): Promise<{ total: number; used: number; free: number }> {
  if (platform === "linux") {
    try {
      const raw = meminfoContent ?? readFileSync("/proc/meminfo", "utf8");
      const parsed = parseLinuxMeminfo(raw);
      if (parsed) {
        return {
          total: parsed.totalBytes,
          free: parsed.availableBytes,
          used: Math.max(0, parsed.totalBytes - parsed.availableBytes),
        };
      }
    } catch {
      /* Fallback to Node os memory APIs. */
    }
  }
  const total = totalmem();
  const free = freemem();
  return { total, free, used: Math.max(0, total - free) };
}

async function dirSizeShallow(dir: string, maxEntries = 2000): Promise<number> {
  let bytes = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < maxEntries) {
    const current = stack.pop()!;
    const entries = await readdir(current, { withFileTypes: true }).catch(
      () => [],
    );
    for (const e of entries) {
      if (++seen > maxEntries) break;
      const full = join(current, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile()) {
        const s = await stat(full).catch(() => null);
        if (s) bytes += s.size;
      }
    }
  }
  return bytes;
}

async function countFilesShallow(dir: string, maxEntries = 500): Promise<number> {
  let count = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length && seen < maxEntries) {
    const current = stack.pop()!;
    const entries = await readdir(current, { withFileTypes: true }).catch(
      () => [],
    );
    for (const e of entries) {
      if (++seen > maxEntries) break;
      const full = join(current, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) count++;
    }
  }
  return count;
}

function readToolchainStatus(): {
  status: "ready" | "running" | "unknown";
  detail?: string;
} {
  if (process.platform !== "linux") return { status: "unknown" };
  try {
    if (existsSync("/tmp/codebit-toolchain.done")) {
      return { status: "ready", detail: "Toolchain completa (all) pronta." };
    }
    if (existsSync("/tmp/codebit-toolchain.pid")) {
      const pid = Number(readFileSync("/tmp/codebit-toolchain.pid", "utf8").trim());
      let alive = false;
      if (Number.isFinite(pid) && pid > 1) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {
          alive = false;
        }
      }
      let detail = "";
      if (existsSync("/tmp/codebit-toolchain.log")) {
        const log = readFileSync("/tmp/codebit-toolchain.log", "utf8");
        const lines = log
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        detail = lines.at(-1)?.slice(0, 140) || "";
      }
      if (alive) {
        return {
          status: "running",
          detail: detail || "Restaurando ferramentas em segundo plano…",
        };
      }
      if (detail) return { status: "unknown", detail };
    }
  } catch {
    /* Ignore transient read failures. */
  }
  return { status: "unknown" };
}

// What the VM's keeper last reported about its long-running cells. A report
// that stopped arriving is as bad as none: nothing is guarding the VM.
export function readVmProtection(path?: string): VmProtection | undefined {
  const file =
    path || process.env.CODEBIT_KEEPER_STATUS || "/tmp/codebit-keeper.status";
  const ephemeral =
    !!path || process.env.CODEBIT_EPHEMERAL_VM === "1" || existsSync("/content");
  if (!ephemeral) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const fresh = Date.now() / 1000 - Number(raw.updatedAt || 0) < 180;
    const state =
      fresh && (raw.state === "protegida" || raw.state === "desprotegida")
        ? raw.state
        : "ausente";
    return {
      state,
      cells: state === "ausente" ? 0 : Number(raw.cells || 0),
      cellsWanted: Number(raw.cellsWanted || 0),
      canRearm: state !== "ausente" && raw.canRearm === true,
    };
  } catch {
    return { state: "ausente", cells: 0, cellsWanted: 0, canRearm: false };
  }
}

// Written by the VM watchdog and stop.sh; it is what explains, after the
// fact, a VM that went away with nobody asking.
function readVmJournal(path?: string, max = 40): string[] | undefined {
  try {
    const lines = readFileSync(
      path || process.env.CODEBIT_VM_JOURNAL || "/tmp/codebit-vm-journal.log",
      "utf8",
    )
      .split(/\r?\n/)
      .filter((l) => l.trim());
    return lines.length ? lines.slice(-max) : undefined;
  } catch {
    return undefined;
  }
}

export async function collectMachineTelemetry(opts: {
  startedAt: number;
  activeTasks: number;
  vmJournalPath?: string;
  keeperStatusPath?: string;
  workspaceDir?: string;
  scratchDir?: string;
  deliverablesDir?: string;
  runner?: TelemetryRunner;
  platform?: string;
  meminfoContent?: string;
}): Promise<MachineTelemetry> {
  const runner = opts.runner ?? defaultRunner;
  const platform = opts.platform ?? process.platform;
  const diskTarget =
    opts.workspaceDir ||
    process.env.CODEBIT_WORKSPACE_DIR ||
    (existsSync("/content/workspace") ? "/content/workspace" : homedir());

  const [gpuRes, mem, disk] = await Promise.all([
    runner(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit",
        "--format=csv,noheader,nounits",
      ],
      2500,
    ).catch(() => ({ stdout: "", stderr: "", code: 1 })),
    readMemoryStats(platform, opts.meminfoContent),
    statfs(diskTarget).catch(() => null),
  ]);

  const gpu = gpuRes.code === 0 ? parseNvidiaSmiCsv(gpuRes.stdout) : undefined;
  const diskTotalBytes = disk ? Number(disk.blocks) * Number(disk.bsize) : 0;
  const diskFreeBytes = disk ? Number(disk.bavail) * Number(disk.bsize) : 0;
  const diskUsedBytes = Math.max(0, diskTotalBytes - diskFreeBytes);

  const scratchDir =
    opts.scratchDir ??
    process.env.CODEBIT_SCRATCH_ROOT ??
    (existsSync("/tmp/codebit-scratch") ? "/tmp/codebit-scratch" : undefined);
  const deliverablesDir =
    opts.deliverablesDir ??
    process.env.CODEBIT_DELIVERABLES_DIR ??
    (existsSync("/tmp/codebit-deliverables")
      ? "/tmp/codebit-deliverables"
      : undefined);

  const [scratchBytes, deliverablesCount] = await Promise.all([
    scratchDir && existsSync(scratchDir)
      ? dirSizeShallow(scratchDir).catch(() => undefined)
      : Promise.resolve(undefined),
    deliverablesDir && existsSync(deliverablesDir)
      ? countFilesShallow(deliverablesDir).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  const cpuList = cpus();
  const toolchain = readToolchainStatus();
  const ephemeralVm =
    process.env.CODEBIT_EPHEMERAL_VM === "1" || existsSync("/content");

  return {
    host: hostname(),
    platform,
    arch: process.arch,
    ephemeralVm,
    uptimeSec: Math.max(0, Math.floor((Date.now() - opts.startedAt) / 1000)),
    cpuCores: cpuList.length,
    cpuModel: cpuList[0]?.model?.trim(),
    loadAvg1m: Number((loadavg()[0] ?? 0).toFixed(2)),
    memTotalBytes: mem.total,
    memUsedBytes: mem.used,
    memFreeBytes: mem.free,
    diskPath: diskTarget,
    diskTotalBytes,
    diskUsedBytes,
    diskFreeBytes,
    scratchBytes,
    deliverablesCount,
    activeTasks: opts.activeTasks,
    toolchainStatus: toolchain.status,
    toolchainDetail: toolchain.detail,
    vmJournal:
      ephemeralVm || opts.vmJournalPath
        ? readVmJournal(opts.vmJournalPath)
        : undefined,
    vmProtection:
      ephemeralVm || opts.keeperStatusPath
        ? readVmProtection(opts.keeperStatusPath)
        : undefined,
    gpu,
    collectedAt: new Date().toISOString(),
  };
}
