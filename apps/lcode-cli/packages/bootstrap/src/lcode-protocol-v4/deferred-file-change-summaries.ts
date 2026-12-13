import type { SessionEvent, TurnFileChangeSummary } from "@lcode/contracts";
import {
  MAX_PARALLEL_ARTIFACT_READS,
  aggregateCheckpointGroupToTurnSummary,
  buildColdFileChangeSummariesForGroups,
  groupWorkspaceCheckpointsByMessageId,
  type ReadArtifact,
  type WorkspaceCheckpointWithTurn,
} from "./cold-file-change-summaries.js";
import { mergeColdGitTurnDiffSummariesByMessageId } from "./cold-git-turn-diff-summaries.js";

/**
 * 冷打开首帧仅交付末尾 60 行；只对末尾 120 条消息内的工作区 checkpoint 急切读盘，
 * 覆盖首帧及初始首轮补齐，更早轮次延后到 rowsRange 按需物化。
 */
const COLD_EAGER_FILE_CHANGE_TAIL_MESSAGES = 120;

export interface DeferredFileChangeHydrator {
  readonly deferredTurnCount: number;
  hasPending(): boolean;
  hasPendingMessageId(messageId: string): boolean;
  resolveMessageIds(
    messageIds: readonly string[],
  ): Promise<ReadonlyMap<string, TurnFileChangeSummary | null>>;
  markApplied(messageId: string): void;
}

export interface TailFirstColdFileChangeSummariesResult {
  summaries: ReadonlyMap<string, TurnFileChangeSummary>;
  deferredCheckpointsByMessageId: ReadonlyMap<string, readonly WorkspaceCheckpointWithTurn[]>;
  deferredHydrator: DeferredFileChangeHydrator | null;
}

function createDeferredFileChangePlaceholder(
  checkpoints: readonly WorkspaceCheckpointWithTurn[],
): TurnFileChangeSummary {
  const estimatedFiles = Math.max(
    1,
    checkpoints.reduce((max, { checkpoint }) => Math.max(max, checkpoint.fileCount ?? 0), 0),
  );
  return {
    additions: 0,
    deletions: 0,
    files: estimatedFiles,
    items: [],
  };
}

/**
 * 为冷打开阶段延后的历史轮次创建按 messageId 单飞、并发有界（上限 8）的按需加载器。
 *
 * 只持有待补齐 checkpoint 引用与 readArtifact 闭包，不持有完整 reader / 内存事件列表。
 */
function createDeferredFileChangeHydrator(input: {
  deferredCheckpointsByMessageId: ReadonlyMap<string, readonly WorkspaceCheckpointWithTurn[]>;
  onArtifactError?: (messageId: string, error: unknown) => void;
  readArtifact: ReadArtifact;
}): DeferredFileChangeHydrator {
  const pendingByMessageId = new Map<string, readonly WorkspaceCheckpointWithTurn[]>(
    input.deferredCheckpointsByMessageId,
  );
  const inFlightByMessageId = new Map<string, Promise<TurnFileChangeSummary | null>>();
  const resolvedByMessageId = new Map<string, TurnFileChangeSummary | null>();
  const deferredTurnCount = pendingByMessageId.size;

  return {
    deferredTurnCount,
    hasPending() {
      return pendingByMessageId.size > 0;
    },
    hasPendingMessageId(messageId: string) {
      return pendingByMessageId.has(messageId);
    },
    async resolveMessageIds(messageIds: readonly string[]) {
      const uniqueTargets: string[] = [];
      const seen = new Set<string>();
      for (const messageId of messageIds) {
        if (seen.has(messageId) || !pendingByMessageId.has(messageId)) continue;
        seen.add(messageId);
        uniqueTargets.push(messageId);
      }

      const toStart: Array<{
        messageId: string;
        checkpoints: readonly WorkspaceCheckpointWithTurn[];
        resolve: (value: TurnFileChangeSummary | null) => void;
      }> = [];
      const waits: Array<readonly [string, Promise<TurnFileChangeSummary | null>]> = [];

      for (const messageId of uniqueTargets) {
        if (resolvedByMessageId.has(messageId)) {
          waits.push([messageId, Promise.resolve(resolvedByMessageId.get(messageId) ?? null)]);
          continue;
        }
        const existingFlight = inFlightByMessageId.get(messageId);
        if (existingFlight) {
          waits.push([messageId, existingFlight]);
          continue;
        }
        const checkpoints = pendingByMessageId.get(messageId);
        if (!checkpoints) continue;
        let resolvePromise!: (value: TurnFileChangeSummary | null) => void;
        const flight = new Promise<TurnFileChangeSummary | null>((resolve) => {
          resolvePromise = resolve;
        });
        inFlightByMessageId.set(messageId, flight);
        toStart.push({ messageId, checkpoints, resolve: resolvePromise });
        waits.push([messageId, flight]);
      }

      if (toStart.length > 0) {
        let cursor = 0;
        const workerCount = Math.min(MAX_PARALLEL_ARTIFACT_READS, toStart.length);
        const perGroupConcurrency = Math.max(
          1,
          Math.floor(MAX_PARALLEL_ARTIFACT_READS / workerCount),
        );
        void Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < toStart.length) {
              const task = toStart[cursor];
              cursor += 1;
              if (!task) continue;
              let summary: TurnFileChangeSummary | null = null;
              try {
                summary = await aggregateCheckpointGroupToTurnSummary({
                  checkpoints: task.checkpoints,
                  concurrency: perGroupConcurrency,
                  readArtifact: input.readArtifact,
                });
              } catch (error) {
                input.onArtifactError?.(task.messageId, error);
              } finally {
                if (pendingByMessageId.has(task.messageId)) {
                  resolvedByMessageId.set(task.messageId, summary);
                }
                inFlightByMessageId.delete(task.messageId);
                task.resolve(summary);
              }
            }
          }),
        );
      }

      const result = new Map<string, TurnFileChangeSummary | null>();
      await Promise.all(
        waits.map(async ([messageId, promise]) => {
          result.set(messageId, await promise);
        }),
      );
      return result;
    },
    markApplied(messageId: string) {
      pendingByMessageId.delete(messageId);
      resolvedByMessageId.delete(messageId);
    },
  };
}

/**
 * 尾窗急切 + 历史按需的冷文件摘要构建。
 *
 * 根因：长会话可累积上千条工作区 checkpoint JSON 文件，冷打开首帧却只展示末尾 60 行；
 * 过去同步读盘解析全历史 artifact 占据了数秒冷恢复耗时。
 * 修复依据：仅对末尾 eagerTailMessageCount 条消息急切读取 artifact；更早轮次写入
 * 存在性占位（保留 ModelComplete / RewindPerformed / canRewindFiles 语义），真实统计
 * 由 rowsRange 命中对应 turnHeader 时按需物化。
 */
export async function buildColdFileChangeSummariesTailFirst(input: {
  events: readonly SessionEvent[];
  messageIds: readonly string[];
  eagerTailMessageCount?: number;
  onArtifactError?: (messageId: string, error: unknown) => void;
  readArtifact: ReadArtifact;
}): Promise<TailFirstColdFileChangeSummariesResult> {
  const checkpointsByMessageId = groupWorkspaceCheckpointsByMessageId(
    input.events,
    input.messageIds,
  );
  const eagerTailCount = input.eagerTailMessageCount ?? COLD_EAGER_FILE_CHANGE_TAIL_MESSAGES;
  const eagerMessageIds =
    !Number.isFinite(eagerTailCount) || input.messageIds.length <= eagerTailCount
      ? new Set(input.messageIds)
      : new Set(input.messageIds.slice(-Math.max(0, Math.floor(eagerTailCount))));

  const eagerGroups: Array<[string, WorkspaceCheckpointWithTurn[]]> = [];
  const deferredCheckpointsByMessageId = new Map<string, readonly WorkspaceCheckpointWithTurn[]>();
  for (const [messageId, checkpoints] of checkpointsByMessageId) {
    if (eagerMessageIds.has(messageId)) {
      eagerGroups.push([messageId, checkpoints]);
    } else {
      deferredCheckpointsByMessageId.set(messageId, checkpoints);
    }
  }

  const summaries = await buildColdFileChangeSummariesForGroups({
    groups: eagerGroups,
    onArtifactError: input.onArtifactError,
    readArtifact: input.readArtifact,
  });
  for (const [messageId, checkpoints] of deferredCheckpointsByMessageId) {
    summaries.set(messageId, createDeferredFileChangePlaceholder(checkpoints));
  }
  mergeColdGitTurnDiffSummariesByMessageId(input.events, input.messageIds, summaries);
  const deferredHydrator =
    deferredCheckpointsByMessageId.size > 0
      ? createDeferredFileChangeHydrator({
          deferredCheckpointsByMessageId,
          onArtifactError: input.onArtifactError,
          readArtifact: input.readArtifact,
        })
      : null;

  return { summaries, deferredCheckpointsByMessageId, deferredHydrator };
}
