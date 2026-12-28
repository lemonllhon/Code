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

const MAX_RECENT_ENTRIES = 192;
const MAX_RECENT_INPUTS = 2;

function recentUserQueries(state: RegularTurnLoopState, query: string): string[] {
  const { entries } = state.turnRequestState;
  const previous: string[] = [];
  let aligned = false;
  // 请求里还有工具结果、系统附件和内部续轮。仅从能与本轮原文对齐的连续真实用户输入取主题。
  const start = Math.max(0, entries.length - MAX_RECENT_ENTRIES);
  for (let index = entries.length - 1; index >= start; index--) {
    const entry = entries[index]!;
    if (entry.metadata?.compactProvenance === "summary") break;
    if (entry.kind === "attachment" || entry.message.role !== "user") continue;
    const content = entry.message.content;
    if (
      entry.metadata?.source !== "real_user" ||
      entry.metadata.excludeFromRecallTopic ||
      typeof content !== "string" ||
      entry.inlineGuide
    )
      break;
    if (!aligned) {
      if (content.trim() !== query) break;
      aligned = true;
    } else {
      previous.push(content);
      if (previous.length === MAX_RECENT_INPUTS) break;
    }
  }
  return previous;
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
      recentUserQueries: recentUserQueries(state, query),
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
    const recalledItems = toMemoryRecallItems(outcome.results, outcome.candidateResults);
    if (recalledItems.length > 0) {
      prepared.recalledItems = recalledItems;
    }
    if (outcome.attachment) {
      prepared.attachment = outcome.attachment;
      // 同一文件可贡献多段正文。任务卡与右栏按同一份去重后的文件清单计数。
      prepared.matchCount = recalledItems.filter((item) => item.injected).length;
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
