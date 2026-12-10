import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

const WINDOWS_100NS_PER_MS = 10_000;
const WINDOWS_PROBE_SENTINEL = "__LCODE_PS_TABLE_EOF__";
const WINDOWS_PROBE_IDLE_TTL_MS = 6_000;
const WINDOWS_PROBE_COMMAND = `Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3} {4}' -f $_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize, ($_.KernelModeTime + $_.UserModeTime), $_.Name }; Write-Output '${WINDOWS_PROBE_SENTINEL}'\r\n`;

export interface WindowsProcessResourceRow {
  pid: number;
  ppid: number;
  rssKb: number;
  cpuTimeMs: number;
  command: string;
}

function parseNonNegativeInt(text: string | undefined): number | undefined {
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** PowerShell 输出：`pid ppid workingSetBytes cpu100ns name...` */
export function parseWindowsProcessTable(stdout: string): WindowsProcessResourceRow[] {
  const rows: WindowsProcessResourceRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/.exec(line);
    if (!match) continue;
    const pid = parseNonNegativeInt(match[1]);
    const ppid = parseNonNegativeInt(match[2]);
    const workingSetBytes = parseNonNegativeInt(match[3]);
    const cpu100ns = parseNonNegativeInt(match[4]);
    if (pid === undefined || pid <= 0 || ppid === undefined || workingSetBytes === undefined) {
      continue;
    }
    if (cpu100ns === undefined) continue;
    rows.push({
      pid,
      ppid,
      rssKb: Math.round(workingSetBytes / 1024),
      cpuTimeMs: cpu100ns / WINDOWS_100NS_PER_MS,
      command: (match[5] ?? "").trim(),
    });
  }
  return rows;
}

type ProbeChild = ChildProcessByStdio<Writable, Readable, null>;

export interface WindowsProcessTableProbe {
  readStdout(options: {
    timeoutMs: number;
    maxBufferBytes: number;
    signal?: AbortSignal;
  }): Promise<string | undefined>;
  getExcludedRootPids(): ReadonlySet<number>;
  dispose(): void;
}

/**
 * Windows 进程表持久采样探针：
 * 原因：过去每次轮询都冷启动一次 powershell.exe，既持续拉高 .NET 启动 CPU，又使探针自身 powershell + conhost 作为 hostPid 子进程出现在资源监控“基础服务”中。
 * 修复依据：资源管理器打开期间复用单个隐藏 PowerShell 会话，关窗闲置 6 秒自动退出，并向归属树导出探针根 PID 集以彻底排除探针及 conhost 子树。
 */
export function createWindowsProcessTableProbe(): WindowsProcessTableProbe {
  let child: ProbeChild | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let activeRead = false;
  let lastSampledPid: number | null = null;
  let exitHookRegistered = false;

  function clearIdleTimer(): void {
    if (!idleTimer) return;
    clearTimeout(idleTimer);
    idleTimer = null;
  }

  function killCurrentChild(): void {
    clearIdleTimer();
    const current = child;
    child = null;
    if (!current) return;
    try {
      current.stdin.end();
    } catch {
      // ignore
    }
    try {
      current.kill();
    } catch {
      // ignore
    }
  }

  function armIdleTimer(): void {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!activeRead) {
        killCurrentChild();
      }
    }, WINDOWS_PROBE_IDLE_TTL_MS);
    idleTimer.unref?.();
  }

  function ensureChild(): ProbeChild | null {
    if (child && child.exitCode === null && !child.killed) {
      return child;
    }
    killCurrentChild();
    try {
      const spawned = spawn(
        "powershell.exe",
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
        {
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        },
      );
      child = spawned;
      if (typeof spawned.pid === "number" && spawned.pid > 0) {
        lastSampledPid = spawned.pid;
      }
      spawned.once("exit", () => {
        if (child === spawned) {
          child = null;
          clearIdleTimer();
        }
      });
      spawned.once("error", () => {
        if (child === spawned) {
          killCurrentChild();
        }
      });
      if (!exitHookRegistered) {
        exitHookRegistered = true;
        process.once("exit", killCurrentChild);
      }
      return spawned;
    } catch {
      return null;
    }
  }

  return {
    getExcludedRootPids(): ReadonlySet<number> {
      const pids = new Set<number>();
      if (typeof child?.pid === "number" && child.pid > 0) {
        pids.add(child.pid);
      }
      if (typeof lastSampledPid === "number" && lastSampledPid > 0) {
        pids.add(lastSampledPid);
      }
      return pids;
    },
    dispose(): void {
      lastSampledPid = null;
      killCurrentChild();
    },
    readStdout({ timeoutMs, maxBufferBytes, signal }): Promise<string | undefined> {
      signal?.throwIfAborted();
      if (activeRead) {
        return Promise.resolve(undefined);
      }
      const activeChild = ensureChild();
      if (!activeChild || typeof activeChild.pid !== "number") {
        return Promise.resolve(undefined);
      }
      lastSampledPid = activeChild.pid;
      clearIdleTimer();
      activeRead = true;

      return new Promise<string | undefined>((resolve) => {
        let settled = false;
        let buffer = "";
        const finish = (output: string | undefined, destroyChild: boolean): void => {
          if (settled) return;
          settled = true;
          activeRead = false;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          activeChild.stdout.off("data", onData);
          activeChild.off("exit", onExit);
          activeChild.off("error", onExit);
          if (destroyChild) {
            killCurrentChild();
          } else {
            armIdleTimer();
          }
          resolve(output);
        };
        const onData = (chunk: Buffer | string): void => {
          buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
          if (buffer.length > maxBufferBytes) {
            finish(undefined, true);
            return;
          }
          const markerIndex = buffer.indexOf(WINDOWS_PROBE_SENTINEL);
          if (markerIndex >= 0) {
            finish(buffer.slice(0, markerIndex), false);
          }
        };
        const onExit = (): void => finish(undefined, true);
        const onAbort = (): void => finish(undefined, true);
        const timer = setTimeout(() => finish(undefined, true), timeoutMs);
        timer.unref?.();

        activeChild.stdout.on("data", onData);
        activeChild.once("exit", onExit);
        activeChild.once("error", onExit);
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
          activeChild.stdin.write(WINDOWS_PROBE_COMMAND);
        } catch {
          finish(undefined, true);
        }
      });
    },
  };
}
