import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRuntimeReadOnlyBashCommand } from "../../tool/handlers/bash-semantics.js";
import type { ToolCall } from "../deps.js";
import type { RuntimeTurnFileChangeMap } from "../types.js";

const GIT_COMMAND_TIMEOUT_MS = 5_000;
const GIT_MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const GIT_MAX_STDERR_BYTES = 16 * 1024;
const GIT_MAX_TURN_DIFF_FILES = 200;

export interface GitTurnDiffEntry {
  additions: number;
  binary: boolean;
  deletions: number;
  oldRelativePath?: string;
  path: string;
  relativePath: string;
}

interface LocatedGitWorkspace {
  env: Readonly<Record<string, string>>;
  excludes: readonly string[];
  gitDir: string;
  root: string;
  scratch: string;
}

interface GitExecResult {
  exitCode: number | null;
  stderr: string;
  stdout: string;
  truncated: boolean;
}

export interface GitTurnShadowSession {
  cleanup(): Promise<void>;
  collectDiffAfterBash(beforeTree: string | null, signal?: AbortSignal): Promise<GitTurnDiffEntry[]>;
  getScratchDirectoryForTesting(): string | null;
  snapshotBeforeBash(signal?: AbortSignal): Promise<string | null>;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function runGitCommand(
  args: readonly string[],
  options: {
    cwd: string;
    env?: Readonly<Record<string, string>>;
    signal?: AbortSignal;
  },
): Promise<GitExecResult> {
  const timeoutSignal = AbortSignal.timeout(GIT_COMMAND_TIMEOUT_MS);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  combinedSignal.throwIfAborted();

  return await new Promise<GitExecResult>((resolvePromise, rejectPromise) => {
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      combinedSignal.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch (killError) {
        void killError; // 子进程可能已先行退出
      }
      finish(() =>
        rejectPromise(
          new Error(
            timeoutSignal.aborted
              ? `git ${args[0] ?? ""} timed out after ${GIT_COMMAND_TIMEOUT_MS}ms`
              : `git ${args[0] ?? ""} aborted`,
          ),
        ),
      );
    };
    combinedSignal.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < GIT_MAX_STDOUT_BYTES) {
        const remaining = GIT_MAX_STDOUT_BYTES - stdoutBytes;
        if (chunk.length <= remaining) {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.length;
        } else {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutBytes = GIT_MAX_STDOUT_BYTES;
          truncated = true;
        }
      } else {
        truncated = true;
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < GIT_MAX_STDERR_BYTES) {
        const remaining = GIT_MAX_STDERR_BYTES - stderrBytes;
        stderrChunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
        stderrBytes += Math.min(chunk.length, remaining);
      }
    });

    child.on("error", (error) => finish(() => rejectPromise(error)));
    child.on("close", (exitCode) =>
      finish(() =>
        resolvePromise({
          exitCode,
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          truncated,
        }),
      ),
    );
  });
}

export function parseGitDiffTreeNumstatZ(
  output: string,
  repoRoot: string,
): GitTurnDiffEntry[] {
  if (!output) return [];
  const queue = output.split("\0");
  if (queue.at(-1) !== "") {
    throw new Error("git diff-tree numstat output is not NUL-terminated");
  }
  queue.pop();
  const entries: GitTurnDiffEntry[] = [];
  while (queue.length > 0 && entries.length < GIT_MAX_TURN_DIFF_FILES) {
    const record = queue.shift()!;
    const firstTab = record.indexOf("\t");
    const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
    if (secondTab < 0) {
      throw new Error(`Malformed git numstat record: ${record}`);
    }
    const addedRaw = record.slice(0, firstTab);
    const deletedRaw = record.slice(firstTab + 1, secondTab);
    const rawPath = record.slice(secondTab + 1);
    let relativePath = rawPath;
    let oldRelativePath: string | undefined;
    if (relativePath === "") {
      oldRelativePath = queue.shift();
      const renamed = queue.shift();
      if (oldRelativePath === undefined || renamed === undefined) {
        throw new Error("Malformed git numstat rename record");
      }
      relativePath = renamed;
    }
    const binary = addedRaw === "-";
    entries.push({
      additions: binary ? 0 : Math.max(0, Number.parseInt(addedRaw, 10) || 0),
      binary,
      deletions: binary ? 0 : Math.max(0, Number.parseInt(deletedRaw, 10) || 0),
      ...(oldRelativePath ? { oldRelativePath } : {}),
      path: resolve(repoRoot, relativePath),
      relativePath,
    });
  }
  return entries;
}

export function createGitTurnShadowSession(options: {
  workingDirectory: string;
}): GitTurnShadowSession {
  let locatedPromise: Promise<LocatedGitWorkspace | null> | null = null;
  let scratchDir: string | null = null;

  const ensureWorkspace = async (signal?: AbortSignal): Promise<LocatedGitWorkspace | null> => {
    if (!locatedPromise) {
      locatedPromise = (async () => {
        try {
          const probe = await runGitCommand(
            ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-path", "objects"],
            { cwd: options.workingDirectory, signal },
          );
          if (probe.exitCode !== 0 || probe.truncated) return null;
          const lines = probe.stdout
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          if (lines.length < 3) return null;
          const root = await realpath(resolve(options.workingDirectory, lines[0]!)).catch(() =>
            resolve(options.workingDirectory, lines[0]!),
          );
          const gitDir = resolve(options.workingDirectory, lines[1]!);
          const repoObjects = resolve(options.workingDirectory, lines[2]!);
          const rawScratch = await mkdtemp(join(tmpdir(), "lcode-git-turn-"));
          const canonicalScratch = await realpath(rawScratch).catch(() => rawScratch);
          scratchDir = canonicalScratch;
          const privateObjects = join(canonicalScratch, "objects");
          await mkdir(privateObjects, { recursive: true });
          const excludes = isInsideRoot(root, canonicalScratch)
            ? [relative(root, canonicalScratch).replace(/\\/gu, "/")]
            : [];
          return {
            env: {
              GIT_ALTERNATE_OBJECT_DIRECTORIES: repoObjects,
              GIT_OBJECT_DIRECTORY: privateObjects,
            },
            excludes,
            gitDir,
            root,
            scratch: canonicalScratch,
          };
        } catch {
          return null;
        }
      })();
    }
    return await locatedPromise;
  };

  const snapshotTree = async (
    workspace: LocatedGitWorkspace,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    const indexDir = await mkdtemp(join(workspace.scratch, "index-"));
    try {
      const shadowIndex = join(indexDir, "index");
      await copyFile(join(workspace.gitDir, "index"), shadowIndex).catch((error: unknown) => {
        if (!isEnoent(error)) throw error;
      });
      const env = { ...workspace.env, GIT_INDEX_FILE: shadowIndex };
      const pathspec =
        workspace.excludes.length === 0
          ? []
          : ["--", ".", ...workspace.excludes.map((item) => `:(exclude)${item}`)];
      const added = await runGitCommand(["add", "--all", "--ignore-errors", ...pathspec], {
        cwd: workspace.root,
        env,
        signal,
      });
      if (added.exitCode !== 0 && added.exitCode !== 1) return null;
      const tree = await runGitCommand(["write-tree"], {
        cwd: workspace.root,
        env,
        signal,
      });
      if (tree.exitCode !== 0 || tree.truncated) return null;
      const oid = tree.stdout.trim();
      return /^[0-9a-f]{40,64}$/iu.test(oid) ? oid : null;
    } catch {
      return null;
    } finally {
      await rm(indexDir, { force: true, recursive: true }).catch((rmError) => {
        void rmError; // 临时影子索引目录清理异常不阻断主轮
      });
    }
  };

  return {
    getScratchDirectoryForTesting: () => scratchDir,
    async snapshotBeforeBash(signal?: AbortSignal): Promise<string | null> {
      const workspace = await ensureWorkspace(signal);
      if (!workspace) return null;
      return await snapshotTree(workspace, signal);
    },
    async collectDiffAfterBash(
      beforeTree: string | null,
      signal?: AbortSignal,
    ): Promise<GitTurnDiffEntry[]> {
      if (!beforeTree) return [];
      const workspace = await ensureWorkspace(signal);
      if (!workspace) return [];
      const afterTree = await snapshotTree(workspace, signal);
      if (!afterTree || afterTree === beforeTree) return [];
      try {
        const diff = await runGitCommand(
          ["diff-tree", "-r", "-M", "-z", "--numstat", beforeTree, afterTree],
          { cwd: workspace.root, env: workspace.env, signal },
        );
        if (diff.exitCode !== 0 || diff.truncated) return [];
        return parseGitDiffTreeNumstatZ(diff.stdout, workspace.root);
      } catch {
        return [];
      }
    },
    async cleanup(): Promise<void> {
      const dir = scratchDir;
      scratchDir = null;
      locatedPromise = null;
      if (!dir) return;
      await rm(dir, { force: true, recursive: true }).catch((rmError) => {
        void rmError; // 轮末清理失败不掩盖主轮结果
      });
    },
  };
}

export function shouldCaptureGitTurnShadowForCalls(
  toolCalls: readonly ToolCall[],
  runtimeContext: { workingDirectory: string; workspaceRoot: string },
): boolean {
  for (const call of toolCalls) {
    const input =
      typeof call.input === "object" && call.input !== null
        ? (call.input as Record<string, unknown>)
        : undefined;
    if (typeof input?.projectMemberId === "string" && input.projectMemberId.trim().length > 0) {
      continue;
    }
    if (call.name === "Bash") {
      const command = typeof input?.command === "string" ? input.command : "";
      if (!command || !isRuntimeReadOnlyBashCommand(command, runtimeContext)) {
        return true;
      }
    } else if (call.name === "BashBatch") {
      const commands = Array.isArray(input?.commands) ? input.commands : [];
      if (
        commands.length === 0 ||
        commands.some((step) => {
          const cmd =
            typeof step === "object" && step !== null && "command" in step
              ? (step as { command?: unknown }).command
              : undefined;
          return typeof cmd !== "string" || !isRuntimeReadOnlyBashCommand(cmd, runtimeContext);
        })
      ) {
        return true;
      }
    }
  }
  return false;
}

export function recordGitTurnDiffChanges(
  changes: RuntimeTurnFileChangeMap,
  diffs: readonly GitTurnDiffEntry[],
  toolName = "Bash",
): void {
  for (const diff of diffs) {
    const existing = changes.get(diff.path);
    if (!existing) {
      changes.set(diff.path, {
        afterContent: undefined,
        beforeContent: null,
        fallbackAdditions: diff.additions,
        fallbackDeletions: diff.deletions,
        path: diff.path,
        provenance: "git_turn_diff",
        toolNames: new Set([toolName]),
        writeCount: 1,
      });
      continue;
    }
    if (existing.provenance === "git_turn_diff") {
      existing.fallbackAdditions += diff.additions;
      existing.fallbackDeletions += diff.deletions;
      existing.toolNames.add(toolName);
      existing.writeCount += 1;
    } else {
      // 内置文件写工具已持有精确 beforeContent 快照；仅补充 Bash 工具来源，不覆盖回退权威。
      existing.toolNames.add(toolName);
    }
  }
}
