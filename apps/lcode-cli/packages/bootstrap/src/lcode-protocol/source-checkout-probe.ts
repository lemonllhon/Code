import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 3_000;
const PROBE_BUDGET_MS = 5_000;
const RETRY_DELAYS_MS = [100, 250];
const GIT_MARKER = ".git";
const gitArgs = {
  worktree: ["rev-parse", "--is-inside-work-tree"],
  branch: ["symbolic-ref", "--quiet", "HEAD"],
  detached: ["rev-parse", "--verify", "HEAD"],
};
type Stage = keyof typeof gitArgs;
type GitError = { code?: string | number; stderr?: string; killed?: boolean };
type Failure = "missing" | "timeout" | "invalid_output" | "command_failed";

export const checkoutSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), value: z.string().regex(/^refs\/heads\/[^\s]+$/u) }),
  z.object({
    kind: z.literal("detached"),
    value: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u),
  }),
]);
export type SourceCheckout = z.infer<typeof checkoutSchema>;
export type ProbeReporter = (failure: {
  attempt: number;
  stage: Stage;
  reason: Failure;
  exitCode?: number;
  systemCode?: string;
  durationMs: number;
  stageDurationMs: number;
  retry: boolean;
}) => void;

// 启动 git 的 ENOENT 也可能来自失效的 cwd。沿真实路径检查上级目录，
// 避免把仓库子目录或用 .git 文件指向元数据的工作树当成普通项目。
async function isPlainDirectory(cwd: string, signal: AbortSignal): Promise<boolean> {
  let directory = await fs.realpath(cwd);
  while (true) {
    signal.throwIfAborted();
    try {
      await fs.lstat(join(directory, GIT_MARKER));
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  signal.throwIfAborted();
  return (await fs.stat(cwd)).isDirectory();
}

async function probeWithoutGit(
  cwd: string,
  signal: AbortSignal,
  started: number,
): Promise<Failure> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return "command_failed";
  const remaining = PROBE_BUDGET_MS - Math.ceil(performance.now() - started);
  if (remaining <= 0) return "timeout";
  // 映射盘离线时元数据读取可能挂起。与原探测共用预算，停止等待后禁止迟到结果继续向上查找。
  const stop = new AbortController();
  const active = AbortSignal.any([signal, stop.signal]);
  try {
    const plain = await Promise.race([
      isPlainDirectory(cwd, active),
      delay(remaining, "timeout" as const, { signal: active }),
    ]);
    if (plain === "timeout" || performance.now() - started >= PROBE_BUDGET_MS) return "timeout";
    return plain ? "missing" : "command_failed";
  } catch {
    signal.throwIfAborted();
    return "command_failed";
  } finally {
    stop.abort();
  }
}

export async function readSourceCheckout(
  cwd: string,
  signal: AbortSignal,
  options: {
    required: boolean;
    report?: ProbeReporter;
    run?: (stage: Stage, timeout: number) => Promise<string>;
  },
): Promise<SourceCheckout | null> {
  const started = performance.now();
  const run =
    options.run ??
    (async (stage: Stage, timeout: number) => {
      const { stdout } = await execFileAsync("git", gitArgs[stage], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C" },
        signal,
        timeout,
        windowsHide: true,
      });
      return stdout.trim();
    });
  let stage: Stage = "worktree";
  let stageStarted = started;
  const read = async (next: Stage) => {
    signal.throwIfAborted();
    stage = next;
    stageStarted = performance.now();
    const remaining = PROBE_BUDGET_MS - Math.ceil(stageStarted - started);
    if (remaining <= 0) throw new DOMException("Git probe timed out", "TimeoutError");
    const output = await run(stage, Math.min(remaining, COMMAND_TIMEOUT_MS));
    signal.throwIfAborted();
    return output;
  };

  for (let attempt = 1; ; attempt++) {
    let reason: Failure = "invalid_output";
    let code: GitError["code"] = 0;
    try {
      const inside = await read("worktree");
      if (inside === "false") reason = "missing";
      if (inside === "true") {
        let checkout: SourceCheckout;
        try {
          checkout = { kind: "branch", value: await read("branch") };
        } catch (error) {
          if ((error as GitError).code !== 1) throw error;
          checkout = { kind: "detached", value: await read("detached") };
        }
        const parsed = checkoutSchema.safeParse(checkout);
        if (parsed.success) return parsed.data;
      }
    } catch (error) {
      signal.throwIfAborted();
      const gitError = error as GitError;
      code = gitError.code;
      if (
        stage === "worktree" &&
        code === 128 &&
        /^fatal: not a git repository\b/u.test(gitError.stderr ?? "")
      ) {
        reason = "missing";
      } else if (
        gitError.killed ||
        code === "ETIMEDOUT" ||
        (error instanceof DOMException && error.name === "TimeoutError")
      ) {
        reason = "timeout";
      } else if (!options.required && attempt === 1 && stage === "worktree" && code === "ENOENT") {
        // 未绑定的普通项目不依赖 Git。已探测到工作树或已有检出基准时仍须核实真实引用。
        reason = await probeWithoutGit(cwd, signal, started);
        signal.throwIfAborted();
      } else {
        reason = "command_failed";
      }
    }
    if (reason === "missing" && !options.required) return null;
    const now = performance.now();
    const wait = RETRY_DELAYS_MS[attempt - 1];
    const retry = wait !== undefined && now - started + wait < PROBE_BUDGET_MS;
    options.report?.({
      attempt,
      stage,
      reason,
      retry,
      durationMs: Math.round(now - started),
      stageDurationMs: Math.round(now - stageStarted),
      ...(typeof code === "string" ? { systemCode: code } : { exitCode: code }),
    });
    if (!retry) {
      const missing = reason === "missing";
      throw Object.assign(
        new Error(missing ? "Git worktree not found." : "Unable to verify the Git checkout."),
        {
          code: missing ? "SOURCE_CHECKOUT_MISSING" : "SOURCE_CHECKOUT_UNAVAILABLE",
        },
      );
    }
    await delay(wait, undefined, { signal });
  }
}
