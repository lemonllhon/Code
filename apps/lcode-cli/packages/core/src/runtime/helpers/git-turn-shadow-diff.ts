import { createHash } from "node:crypto";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRuntimeReadOnlyBashCommand } from "../../tool/handlers/bash-semantics.js";
import type { Logger, ToolCall } from "../deps.js";
import type { RuntimeTurnFileChangeMap } from "../types.js";
import {
  GIT_TURN_SCRATCH_PREFIX,
  removeGitTurnScratchDir,
  scheduleOnceStaleGitTurnScratchSweep,
} from "./git-turn-shadow-cleanup.js";
import {
  getRepoGitShadowCircuitState,
  runRepoGitShadowExclusive,
  tripRepoGitShadowCircuit,
} from "./git-turn-shadow-coordinator.js";
import {
  DEFAULT_GIT_COMMAND_TIMEOUT_MS,
  runGitShadowCommand,
  type RunGitShadowCommandOptions,
} from "./git-turn-shadow-process.js";
import {
  GIT_MAX_TURN_DIFF_FILES,
  parseGitDiffTreeNumstatZ,
  runScopedGitShadowDiff,
  type GitTurnDiffEntry,
  type LocatedGitWorkspace,
} from "./git-turn-shadow-scoped-diff.js";
import {
  captureWorktreeEntryMap,
  classifyChangedWorktreePaths,
  GIT_MAX_DIRTY_STATUS_ENTRIES,
  GIT_MAX_STATUS_STDOUT_BYTES,
  parseGitStatusPorcelainV1Z,
  type WorktreeEntryFingerprint,
} from "./git-turn-shadow-status.js";
import {
  locateGitShadowWorkspace,
  readBoundedGitIndexSnapshot,
} from "./git-turn-shadow-workspace.js";

export { parseGitDiffTreeNumstatZ, type GitTurnDiffEntry };

const MAX_PENDING_SNAPSHOTS_PER_SESSION = 4;

interface GitTurnBeforeSnapshot {
  beforeEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  beforeIndexBytes: Buffer | null;
  beforeIndexSha: string;
}

export interface GitTurnShadowSession {
  cleanup(): Promise<void>;
  collectDiffAfterBash(beforeTree: string | null, signal?: AbortSignal): Promise<GitTurnDiffEntry[]>;
  getScratchDirectoryForTesting(): string | null;
  snapshotBeforeBash(signal?: AbortSignal): Promise<string | null>;
}

export interface CreateGitTurnShadowSessionOptions {
  circuitCooldownMs?: number;
  commandTimeoutMs?: number;
  gitArgsPrefix?: readonly string[];
  gitExecutable?: string;
  logger?: Logger;
  maxDirtyStatusEntries?: number;
  skipBackgroundStaleSweep?: boolean;
  workingDirectory: string;
}

export function createGitTurnShadowSession(
  options: CreateGitTurnShadowSessionOptions,
): GitTurnShadowSession {
  if (!options.skipBackgroundStaleSweep) {
    scheduleOnceStaleGitTurnScratchSweep(options.logger);
  }

  const timeoutMs = options.commandTimeoutMs ?? DEFAULT_GIT_COMMAND_TIMEOUT_MS;
  const maxDirtyEntries = options.maxDirtyStatusEntries ?? GIT_MAX_DIRTY_STATUS_ENTRIES;
  let locatedPromise: Promise<LocatedGitWorkspace | null> | null = null;
  let activeScratchDir: string | null = null;
  let lastScratchDirForTesting: string | null = null;
  let snapshotSeq = 0;
  const pendingSnapshots = new Map<string, GitTurnBeforeSnapshot>();

  const execGit = (
    args: readonly string[],
    runOptions: Omit<RunGitShadowCommandOptions, "gitArgsPrefix" | "gitExecutable" | "timeoutMs">,
  ) =>
    runGitShadowCommand(args, {
      ...runOptions,
      gitArgsPrefix: options.gitArgsPrefix,
      gitExecutable: options.gitExecutable,
      timeoutMs,
    });

  const ensureWorkspace = async (signal?: AbortSignal): Promise<LocatedGitWorkspace | null> => {
    if (!locatedPromise) {
      locatedPromise = locateGitShadowWorkspace({
        execGit,
        signal,
        workingDirectory: options.workingDirectory,
      });
    }
    const located = await locatedPromise;
    if (!located) locatedPromise = null;
    return located;
  };

  const queryDirtyStatusRecords = async (
    workspace: LocatedGitWorkspace,
    stage: "after_status" | "before_status",
    signal?: AbortSignal,
  ) => {
    const statusRes = await execGit(["status", "--porcelain=v1", "-z", "-uall", "--no-renames"], {
      abortOnTruncate: true,
      cwd: workspace.root,
      maxStdoutBytes: GIT_MAX_STATUS_STDOUT_BYTES,
      signal,
    });
    if (statusRes.aborted || statusRes.spawnError) return null;
    if (statusRes.timedOut) {
      tripRepoGitShadowCircuit({
        cooldownMs: options.circuitCooldownMs,
        detail: { stage, timeoutMs },
        logger: options.logger,
        reason: "timeout",
        repoRoot: workspace.root,
      });
      return null;
    }
    if (statusRes.truncated) {
      tripRepoGitShadowCircuit({
        cooldownMs: options.circuitCooldownMs,
        detail: { stage },
        logger: options.logger,
        reason: "status_truncated",
        repoRoot: workspace.root,
      });
      return null;
    }
    if (statusRes.exitCode !== 0) return null;
    const records = parseGitStatusPorcelainV1Z(statusRes.stdout, [], workspace.excludedPrefixes);
    if (records.length > maxDirtyEntries) {
      tripRepoGitShadowCircuit({
        cooldownMs: options.circuitCooldownMs,
        detail: { dirtyEntryCount: records.length, maxDirtyEntries, stage },
        logger: options.logger,
        reason: "too_many_dirty_entries",
        repoRoot: workspace.root,
      });
      return null;
    }
    return records;
  };

  return {
    getScratchDirectoryForTesting: () => activeScratchDir ?? lastScratchDirForTesting,
    async snapshotBeforeBash(signal?: AbortSignal): Promise<string | null> {
      const workspace = await ensureWorkspace(signal);
      if (!workspace) return null;
      const circuit = getRepoGitShadowCircuitState(workspace.root);
      if (circuit.open) {
        options.logger?.debug("Skipped git turn shadow snapshot while circuit breaker is open", {
          event: "turn.git_shadow.circuit_skip",
          module: "core.runtime",
          reason: circuit.reason ?? "unknown",
          remainingMs: circuit.remainingMs,
        });
        return null;
      }

      return await runRepoGitShadowExclusive(
        workspace.root,
        async () => {
          if (getRepoGitShadowCircuitState(workspace.root).open) return null;
          let indexSnapshot;
          try {
            indexSnapshot = await readBoundedGitIndexSnapshot(workspace.gitDir);
          } catch (readIndexErr) {
            options.logger?.debug("Failed to read git index before Bash", {
              errorMessage:
                readIndexErr instanceof Error ? readIndexErr.message : String(readIndexErr),
              event: "turn.git_shadow.index_read_failed",
              module: "core.runtime",
            });
            return null;
          }
          if (indexSnapshot.oversizedBytes !== undefined) {
            tripRepoGitShadowCircuit({
              cooldownMs: options.circuitCooldownMs,
              detail: { indexBytes: indexSnapshot.oversizedBytes },
              logger: options.logger,
              reason: "index_too_large",
              repoRoot: workspace.root,
            });
            return null;
          }

          const records = await queryDirtyStatusRecords(workspace, "before_status", signal);
          if (!records) return null;
          const beforeEntries = await captureWorktreeEntryMap({
            capturePreContent: true,
            records,
            repoRoot: workspace.root,
          });
          const token = createHash("sha256")
            .update(`${++snapshotSeq}:${indexSnapshot.sha256}:${records.length}`)
            .digest("hex")
            .slice(0, 40);
          if (pendingSnapshots.size >= MAX_PENDING_SNAPSHOTS_PER_SESSION) {
            const oldestKey = pendingSnapshots.keys().next().value;
            if (oldestKey !== undefined) pendingSnapshots.delete(oldestKey);
          }
          pendingSnapshots.set(token, {
            beforeEntries,
            beforeIndexBytes: indexSnapshot.bytes,
            beforeIndexSha: indexSnapshot.sha256,
          });
          return token;
        },
        { abortedFallback: null, signal },
      );
    },
    async collectDiffAfterBash(
      beforeToken: string | null,
      signal?: AbortSignal,
    ): Promise<GitTurnDiffEntry[]> {
      if (!beforeToken) return [];
      const beforeSnapshot = pendingSnapshots.get(beforeToken);
      pendingSnapshots.delete(beforeToken);
      if (!beforeSnapshot || signal?.aborted) return [];

      const workspace = await ensureWorkspace(signal);
      if (!workspace || getRepoGitShadowCircuitState(workspace.root).open) return [];

      return await runRepoGitShadowExclusive(
        workspace.root,
        async () => {
          if (getRepoGitShadowCircuitState(workspace.root).open) return [];
          let afterIndex;
          try {
            afterIndex = await readBoundedGitIndexSnapshot(workspace.gitDir);
          } catch (readAfterIndexIgnored) {
            // Bash 破坏或锁死 .git/index 时安全降级为空增量，不阻断工具结果投递。
            void readAfterIndexIgnored;
            return [];
          }
          if (afterIndex.oversizedBytes !== undefined) {
            tripRepoGitShadowCircuit({
              cooldownMs: options.circuitCooldownMs,
              detail: { indexBytes: afterIndex.oversizedBytes },
              logger: options.logger,
              reason: "index_too_large",
              repoRoot: workspace.root,
            });
            return [];
          }

          const afterRecords = await queryDirtyStatusRecords(workspace, "after_status", signal);
          if (!afterRecords) return [];
          const afterEntries = await captureWorktreeEntryMap({
            capturePreContent: false,
            records: afterRecords,
            repoRoot: workspace.root,
          });
          const indexChanged = afterIndex.sha256 !== beforeSnapshot.beforeIndexSha;

          if (!indexChanged) {
            const fastClassified = await classifyChangedWorktreePaths({
              afterEntries,
              beforeEntries: beforeSnapshot.beforeEntries,
              repoRoot: workspace.root,
            });
            if (fastClassified.smallTextChangedPaths.length === 0) {
              return fastClassified.directEntries.slice(0, GIT_MAX_TURN_DIFF_FILES);
            }
          }

          const rawScratch = await mkdtemp(join(tmpdir(), GIT_TURN_SCRATCH_PREFIX));
          const scratch = await realpath(rawScratch).catch(() => rawScratch);
          activeScratchDir = scratch;
          lastScratchDirForTesting = scratch;
          try {
            return await runScopedGitShadowDiff({
              afterEntries,
              afterIndexBytes: afterIndex.bytes,
              beforeEntries: beforeSnapshot.beforeEntries,
              beforeIndexBytes: beforeSnapshot.beforeIndexBytes,
              circuitCooldownMs: options.circuitCooldownMs,
              execGit,
              indexChanged,
              logger: options.logger,
              scratch,
              signal,
              timeoutMs,
              workspace,
            });
          } finally {
            activeScratchDir = null;
            await removeGitTurnScratchDir(scratch, { logger: options.logger });
          }
        },
        { abortedFallback: [], signal },
      );
    },
    async cleanup(): Promise<void> {
      pendingSnapshots.clear();
      locatedPromise = null;
      const dir = activeScratchDir;
      activeScratchDir = null;
      if (dir) {
        await removeGitTurnScratchDir(dir, { logger: options.logger });
      }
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
