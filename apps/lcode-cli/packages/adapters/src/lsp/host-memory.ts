import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { freemem, totalmem } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SAMPLE_TTL_MS = 5_000;

export function parseLinuxMemAvailableBytes(meminfo: string): number | undefined {
  const match = /^MemAvailable:\s*(\d+)\s*kB$/mu.exec(meminfo);
  return match ? Number(match[1]) * 1024 : undefined;
}

export function parseDarwinVmStatAvailableBytes(output: string): number | undefined {
  const pageSizeMatch = /page size of (\d+) bytes/iu.exec(output);
  if (!pageSizeMatch) return undefined;
  const pageSize = Number(pageSizeMatch[1]);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) return undefined;
  let pages = 0;
  let matched = 0;
  for (const label of ["Pages free", "Pages inactive", "Pages speculative", "Pages purgeable"]) {
    const m = new RegExp(`^${label}:\\s*(\\d+)\\.?$`, "mu").exec(output);
    if (m) {
      pages += Number(m[1]);
      matched++;
    }
  }
  return matched > 0 ? pages * pageSize : undefined;
}

let cachedAvailableBytes: number | undefined;
let lastSampleAt = 0;
let inflight: Promise<void> | undefined;

function refreshPosixAvailableMemory(): void {
  if (inflight) return;
  const now = Date.now();
  if (now - lastSampleAt < SAMPLE_TTL_MS) return;
  lastSampleAt = now;
  inflight = (async () => {
    try {
      if (process.platform === "linux") {
        const text = await readFile("/proc/meminfo", "utf8");
        cachedAvailableBytes = parseLinuxMemAvailableBytes(text);
      } else if (process.platform === "darwin") {
        const { stdout } = await execFileAsync("/usr/bin/vm_stat", [], { timeout: 1000 });
        cachedAvailableBytes = parseDarwinVmStatAvailableBytes(stdout);
      }
    } catch (sampleErr) {
      // 无法采样宿主可用内存时退回无缓存状态，不误报内存压力。
      void sampleErr;
    } finally {
      inflight = undefined;
    }
  })();
}

/**
 * 根因：Node.js `os.freemem()` 在 Linux 仅返回 `MemFree`、在 macOS 仅返回 `free_count`，排除了可回收页缓存，
 * 导致健康 Linux/macOS 主机频繁被误判为低内存并驱逐复用中的语言服务器。
 * 修复依据：Windows 保持 `freemem()`；Linux/macOS 异步节流读取 `MemAvailable` / `vm_stat` 可回收页之和再比较阈值。
 */
export function isHostMemoryLow(): boolean {
  const threshold = Math.min(512 * 1024 * 1024, totalmem() / 10);
  if (process.platform === "win32") return freemem() < threshold;
  refreshPosixAvailableMemory();
  return cachedAvailableBytes !== undefined ? cachedAvailableBytes < threshold : false;
}
