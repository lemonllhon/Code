import type { MemoryRecallItem } from "@lcode/shared/lcode-protocol-v4";
import { traceContextToLogContext } from "../deps.js";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import { ProjectMemoryRecallIndex } from "../../memory/recall/index.js";
import {
  freezeMemoryInjection,
  memoryEffectWorkspaceKey,
} from "../../memory/effect-observation.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  isTurnContinuationRecoveryActive,
} from "./turn-output-token-continuation.js";
import { hasLatestOverlayContent } from "./turn-live-overlay-cache.js";
import {
  ensureMutedMemoryRecallLoaded,
  flushPendingMutedMemoryRecallIfPersisted,
  toMemoryRecallItems,
} from "./memory-recall-mute.js";

export interface PreparedProjectMemoryRecall {
  attachment?: string;
  matchCount?: number;
  injection?: RegularTurnLoopState["memoryEffectInjection"];
  recalledItems?: MemoryRecallItem[];
  scope?: RegularTurnLoopState["memoryEffectScope"];
}

export async function prepareProjectMemoryRecallForTurn(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<PreparedProjectMemoryRecall> {
  if (
    state.memoryRecallAttempted ||
    state.modelStepCount !== 0 ||
    isTurnContinuationRecoveryActive(state.turnRequestState)
  ) {
    return {};
  }

  // attempt 必须先于任何 I/O 落位；否则失败重试或 provider failover 会重复扫描与注入。
  state.memoryRecallAttempted = true;
  const query = state.turnRecallQuery?.trim();
  if (!query || !runtime.memoryRoot || !runtime.fileSystemPort) return {};

  const startedAt = Date.now();
  runtime.projectMemoryRecallIndex ??= new ProjectMemoryRecallIndex();
  try {
    await ensureMutedMemoryRecallLoaded(runtime);
    await flushPendingMutedMemoryRecallIfPersisted(runtime);
    const mutedFilenames = runtime.mutedMemoryFilenames;
    const outcome = await runtime.projectMemoryRecallIndex.recall({
      fileSystem: runtime.fileSystemPort,
      ...(mutedFilenames && mutedFilenames.size > 0 ? { mutedFilenames } : {}),
      query,
      rootDir: runtime.memoryRoot,
      signal: state.turnAbortSignal,
      traceContext: state.turnTraceContext,
      ...(runtime.config?.memory?.rankingExperimentEnabled === true
        ? {
            rankingExperiment: {
              workspaceKey: memoryEffectWorkspaceKey(
                runtime.config.memory.workspaceIdentity,
                runtime.workspaceRoot,
              ),
              onUnavailable: () =>
                runtime.logger?.warn("Memory ranking experiment unavailable", {
                  event: "memory.ranking.unavailable",
                  module: "core.runtime",
                }),
            },
          }
        : {}),
    });
    const prepared: PreparedProjectMemoryRecall = {};
    // 合并未屏蔽前的顶层候选与实际注入项：确保已屏蔽记忆仍可在面板恢复，同时新补位注入的记忆也完整可见。
    const recalledItems = toMemoryRecallItems([
      ...(outcome.candidateResults ?? []),
      ...outcome.results,
    ]);
    if (recalledItems.length > 0) {
      prepared.recalledItems = recalledItems;
    }
    if (outcome.attachment) {
      prepared.attachment = outcome.attachment;
      prepared.matchCount = outcome.results.length;
      if (runtime.config?.memory?.observationEnabled === true) {
        prepared.injection = freezeMemoryInjection(outcome.results);
        prepared.scope = {
          rootDir: runtime.memoryRoot,
          workspaceKey: memoryEffectWorkspaceKey(
            runtime.config.memory.workspaceIdentity,
            runtime.workspaceRoot,
          ),
        };
      }
    }
    if ((outcome.scan?.failedDirectories ?? 0) > 0 || (outcome.health?.failedFileCount ?? 0) > 0) {
      // 部分扫描失败是显式健康事实，不应被当作完整的无匹配结果，也不能把原始路径写日志。
      runtime.logger?.warn("Project memory recall was incomplete", {
        ...traceContextToLogContext(state.turnTraceContext),
        event: "memory.recall.incomplete",
        failedDirectories: outcome.scan?.failedDirectories ?? 0,
        failedFileCount: outcome.health?.failedFileCount ?? 0,
        module: "core.runtime",
      });
    }
    runtime.logger?.debug("Project memory recall completed", {
      ...traceContextToLogContext(state.turnTraceContext),
      candidateCount: outcome.candidateCount,
      durationMs: Date.now() - startedAt,
      event: "memory.recall.completed",
      indexedCount: outcome.indexedCount,
      matchCount: outcome.matchCount,
      module: "core.runtime",
      outputCharacterCount: outcome.attachment?.length ?? 0,
    });
    return prepared;
  } catch (error) {
    if (state.turnAbortSignal.aborted) return {};
    // Recall 是可恢复的辅助上下文：扫描失败不能阻断用户主 turn，也不能回退注入整库正文。
    runtime.logger?.warn("Project memory recall failed", {
      ...traceContextToLogContext(state.turnTraceContext),
      durationMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : "UnknownError",
      event: "memory.recall.failed",
      module: "core.runtime",
    });
    return {};
  }
}

export function commitPreparedProjectMemoryRecall(
  state: RegularTurnLoopState,
  prepared: PreparedProjectMemoryRecall,
): void {
  if (prepared.recalledItems && prepared.recalledItems.length > 0) {
    state.memoryRecallItems = prepared.recalledItems;
  }
  if (!prepared.attachment) return;
  state.memoryRecallMatchCount = prepared.matchCount;
  // 跨轮实时 overlay 已原位保活同一记忆召回正文时跳过重复追加，避免污染尾部与浪费 Token；正文变更时仍追加最新结果。
  if (
    !hasLatestOverlayContent(state.turnRequestState.entries, "memory_recall", prepared.attachment)
  ) {
    appendTurnRequestEntries(state.turnRequestState, [
      systemReminderAttachmentEntry("memory_recall", prepared.attachment),
    ]);
  }
  if (prepared.injection) state.memoryEffectInjection = prepared.injection;
  if (prepared.scope) state.memoryEffectScope = prepared.scope;
}

export async function appendProjectMemoryRecallForTurn(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  const prepared = await prepareProjectMemoryRecallForTurn(runtime, state);
  commitPreparedProjectMemoryRecall(state, prepared);
}
