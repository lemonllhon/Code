import { spawn, type ChildProcess } from "node:child_process";

export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 5_000;
export const DEFAULT_GIT_MAX_STDOUT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_GIT_MAX_STDERR_BYTES = 16 * 1024;
const WINDOWS_TASKKILL_TIMEOUT_MS = 3_000;
const POST_KILL_CLOSE_GRACE_MS = 1_500;

export interface RunGitShadowCommandOptions {
  abortOnTruncate?: boolean;
  cwd: string;
  env?: Readonly<Record<string, string>>;
  gitArgsPrefix?: readonly string[];
  gitExecutable?: string;
  maxStderrBytes?: number;
  maxStdoutBytes?: number;
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
  stdin?: Buffer | string;
  timeoutMs?: number;
}

export interface GitShadowExecResult {
  aborted: boolean;
  exitCode: number | null;
  spawnError?: Error;
  stderr: string;
  stdout: string;
  timedOut: boolean;
  truncated: boolean;
}

function tryKillProcess(target: ChildProcess, signal: NodeJS.Signals): void {
  try {
    target.kill(signal);
  } catch (killIgnored) {
    // 子进程已先行退出时忽略重复信号异常，保持终止流程幂等。
    void killIgnored;
  }
}

function tryKillPosixGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (groupKillIgnored) {
    // 进程组已销毁或未独立成组时回退直接杀死子进程句柄。
    void groupKillIgnored;
    return false;
  }
}

/**
 * 原因：Git for Windows 的 cmd\git.exe / bin\git.exe 是轻量启动器父进程，会再拉起 mingw64\bin\git.exe 工作子进程；
 * 若只调用 child.kill("SIGKILL")，仅外层启动器退出，内层 git.exe 会沦为无父孤儿进程继续后台扫盘并锁死临时目录句柄。
 * 修复依据：Windows 使用 taskkill /PID <pid> /T /F 整树终止并等待 taskkill 结束；POSIX 使用独立进程组 -pid 整组强杀。
 */
export function terminateGitShadowProcessTree(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const pid = child.pid;
  if (typeof pid !== "number" || pid <= 0) {
    tryKillProcess(child, "SIGKILL");
    return Promise.resolve();
  }

  if (platform === "win32") {
    return new Promise<void>((resolvePromise) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(guardTimer);
        resolvePromise();
      };

      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });

      const guardTimer = setTimeout(() => {
        tryKillProcess(killer, "SIGKILL");
        tryKillProcess(child, "SIGKILL");
        finish();
      }, WINDOWS_TASKKILL_TIMEOUT_MS);
      guardTimer.unref?.();

      killer.once("error", () => {
        tryKillProcess(child, "SIGKILL");
        finish();
      });
      killer.once("close", () => {
        if (child.exitCode === null && child.signalCode === null) {
          tryKillProcess(child, "SIGKILL");
        }
        finish();
      });
    });
  }

  if (!tryKillPosixGroup(pid, "SIGKILL")) {
    tryKillProcess(child, "SIGKILL");
  }
  return Promise.resolve();
}

export async function runGitShadowCommand(
  args: readonly string[],
  options: RunGitShadowCommandOptions,
): Promise<GitShadowExecResult> {
  if (options.signal?.aborted) {
    return {
      aborted: true,
      exitCode: null,
      stderr: "",
      stdout: "",
      timedOut: false,
      truncated: false,
    };
  }

  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_GIT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_GIT_MAX_STDERR_BYTES;
  const abortOnTruncate = options.abortOnTruncate ?? true;

  return await new Promise<GitShadowExecResult>((resolvePromise) => {
    const spawnArgs = options.gitArgsPrefix
      ? [...options.gitArgsPrefix, ...args]
      : [...args];
    const child = spawn(options.gitExecutable ?? "git", spawnArgs, {
      cwd: options.cwd,
      detached: platform !== "win32",
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        ...options.env,
      },
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let aborted = false;
    let timedOut = false;
    let truncated = false;
    let settled = false;
    let killPromise: Promise<void> | null = null;
    let postKillTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTimersAndSignals = () => {
      clearTimeout(timeoutTimer);
      if (postKillTimer) {
        clearTimeout(postKillTimer);
        postKillTimer = null;
      }
      options.signal?.removeEventListener("abort", onExternalAbort);
    };

    const finalize = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      cleanupTimersAndSignals();
      const deliver = () => {
        resolvePromise({
          aborted,
          exitCode,
          ...(spawnError ? { spawnError } : {}),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          timedOut,
          truncated,
        });
      };
      if (killPromise) {
        // 确保整棵进程树终止动作彻底完成后再返回，防止孙进程残留打开句柄导致 Windows rm EBUSY。
        void killPromise.finally(deliver);
      } else {
        deliver();
      }
    };

    const triggerTreeKill = () => {
      if (killPromise || settled) return;
      killPromise = terminateGitShadowProcessTree(child, platform).finally(() => {
        if (settled) return;
        postKillTimer = setTimeout(() => {
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          finalize(child.exitCode);
        }, POST_KILL_CLOSE_GRACE_MS);
        postKillTimer.unref?.();
      });
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      triggerTreeKill();
    }, timeoutMs);
    timeoutTimer.unref?.();

    const onExternalAbort = () => {
      aborted = true;
      triggerTreeKill();
    };
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", (stdinErr) => {
        // 子进程提前退出关闭管道时忽略 EPIPE，交由 close/exitCode 统一判定。
        void stdinErr;
      });
      child.stdin.end(options.stdin);
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxStdoutBytes) {
        const remaining = maxStdoutBytes - stdoutBytes;
        if (chunk.length <= remaining) {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.length;
          return;
        }
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes = maxStdoutBytes;
      }
      truncated = true;
      if (abortOnTruncate) {
        // 输出已超过预算时继续扫盘只会浪费磁盘 IO，立即整树中止。
        triggerTreeKill();
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < maxStderrBytes) {
        const remaining = maxStderrBytes - stderrBytes;
        stderrChunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
        stderrBytes += Math.min(chunk.length, remaining);
      }
    });

    child.once("error", (error) => {
      finalize(null, error instanceof Error ? error : new Error(String(error)));
    });
    child.once("close", (exitCode) => {
      finalize(exitCode);
    });
  });
}
