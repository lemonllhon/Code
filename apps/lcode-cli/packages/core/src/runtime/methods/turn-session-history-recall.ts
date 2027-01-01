import { READ_SESSION_CONTEXT_TOOL_NAME, type SessionId } from "@lcode/contracts";
import { traceContextToLogContext } from "../deps.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import {
  SESSION_HISTORY_AUTO_RECALL_BOUNDS,
  SESSION_HISTORY_AUTO_RECALL_RESULT_LIMIT,
  buildSessionHistoryAutoRecallAttachment,
} from "../../session-context/session-history-auto-recall.js";
import { analyzeHistoryQuery } from "../../session-context/session-history-query.js";
import { isSessionHistorySearchTaskType } from "../../session-context/session-history-search.js";
import { searchSessionHistory } from "../../session-context/session-history-search-service.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  isTurnContinuationRecoveryActive,
} from "./turn-output-token-continuation.js";
import { hasLatestOverlayContent } from "./turn-live-overlay-cache.js";

const INFO_SUMMARY_LATENCY_THRESHOLD_MS = 50;

export interface PreparedSessionHistoryRecall {
  render?: (
    readSessionContextAvailable: boolean,
  ) => ReturnType<typeof buildSessionHistoryAutoRecallAttachment>;
}

/**
 * 从当前 TurnRequestState（派生自 canonical MessageHistory）提取已被 ReadSessionContext 成功深读
 * 且未归档/未压缩的历史会话 ID，避免同一会话在当前上下文已载入原文时被重复召回预览。
 */
export function collectLoadedPriorSessionIds(entries: readonly RuntimeMessageEntry[]): SessionId[] {
  const callToSessionId = new Map<string, SessionId>();
  const loaded = new Set<SessionId>();
  for (const entry of entries) {
    if (entry.kind === "attachment") continue;
    const { message } = entry;
    if (message.role === "assistant" && Array.isArray(message.toolCalls)) {
      for (const toolCall of message.toolCalls) {
        if (toolCall.name !== READ_SESSION_CONTEXT_TOOL_NAME) continue;
        if (!toolCall.input || typeof toolCall.input !== "object") continue;
        const sessionId = (toolCall.input as { sessionId?: unknown }).sessionId;
        if (typeof sessionId === "string" && sessionId.trim().length > 0) {
          callToSessionId.set(toolCall.id, sessionId.trim() as SessionId);
        }
      }
      continue;
    }
    if (
      message.role === "tool" &&
      message.toolCallId &&
      message.isError !== true &&
      !entry.archivedToolResultHash
    ) {
      const targetSessionId = callToSessionId.get(message.toolCallId);
      if (!targetSessionId) continue;
      const text = typeof message.content === "string" ? message.content : "";
      if (text.includes("No persisted session was found for ")) continue;
      loaded.add(targetSessionId);
    }
  }
  return [...loaded];
}

export async function prepareSessionHistoryRecallForTurn(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<PreparedSessionHistoryRecall> {
  if (
    state.sessionHistoryRecallAttempted ||
    state.modelStepCount !== 0 ||
    isTurnContinuationRecoveryActive(state.turnRequestState)
  ) {
    return {};
  }

  // attempt 必须先于配置判断和 I/O 落位；同 turn 的 failover/tool continuation 不能重跑。
  state.sessionHistoryRecallAttempted = true;
  if (runtime.config.sessionRecall?.enabled !== true) return {};
  if (!isSessionHistorySearchTaskType(runtime.config.taskType ?? "interactive")) return {};

  const query = state.turnRecallQuery?.trim();
  if (!query) return {};

  const analysis = analyzeHistoryQuery(query);
  if (!analysis.shouldAutoRecall) {
    runtime.logger?.debug("Session history recall skipped", {
      ...traceContextToLogContext(state.turnTraceContext),
      durationMs: 0,
      event: "session_history.recall.skipped",
      module: "core.runtime",
      skipReason: analysis.skipReason ?? "low_signal_query",
    });
    return {};
  }

  const excludeSessionIds = [
    ...new Set<SessionId>([
      ...analysis.explicitSessionIds,
      ...collectLoadedPriorSessionIds(state.turnRequestState.entries),
    ]),
  ].filter((sessionId) => sessionId !== runtime.sessionId);

  const startedAt = Date.now();
  const reportFailure = (error: unknown) => {
    if (state.turnAbortSignal.aborted) return;
    // 自动召回只是辅助上下文；查询或生成预览失败都不能阻断主 turn，也不能回退注入未过滤 transcript。
    runtime.logger?.warn("Session history recall failed", {
      ...traceContextToLogContext(state.turnTraceContext),
      durationMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : "UnknownError",
      event: "session_history.recall.failed",
      module: "core.runtime",
    });
  };
  try {
    const output = await searchSessionHistory({
      abortSignal: state.turnAbortSignal,
      bounds: SESSION_HISTORY_AUTO_RECALL_BOUNDS,
      currentSessionId: runtime.sessionId,
      ...(excludeSessionIds.length > 0 ? { excludeSessionIds } : {}),
      mode: "auto_recall",
      query: analysis.queryWithoutSessionIds || query,
      requestedLimit: SESSION_HISTORY_AUTO_RECALL_RESULT_LIMIT,
      sessionStore: runtime.sessionStore,
      workspaceIdentity: runtime.config.workspaceIdentity?.toString(),
      workspaceRoot: runtime.workspaceRoot,
    });
    const durationMs = Date.now() - startedAt;
    if (output.status === "unavailable") {
      runtime.logger?.warn("Session history recall unavailable", {
        ...traceContextToLogContext(state.turnTraceContext),
        durationMs,
        event: "session_history.recall.unavailable",
        module: "core.runtime",
        reason: output.reason,
        retryable: output.retryable,
      });
      return {};
    }

    return {
      render(readSessionContextAvailable) {
        try {
          const prepared = buildSessionHistoryAutoRecallAttachment(output, {
            readSessionContextAvailable,
          });
          const completionMetadata = {
            ...traceContextToLogContext(state.turnTraceContext),
            candidateSessionCount: output.candidateSessionCount,
            durationMs,
            event: "session_history.recall.completed",
            excludedSessionCount: excludeSessionIds.length,
            failedSessionCount: output.failedSessionCount,
            matchCount: output.matches.length,
            module: "core.runtime",
            outputCharacterCount: prepared?.attachment.length ?? 0,
            projectedCharacterCount: output.projectedCharacterCount,
            scannedMessageCount: output.scannedMessageCount,
            scannedSessionCount: output.scannedSessionCount,
            truncated: output.truncated,
          };
          runtime.logger?.debug("Session history recall completed", completionMetadata);
          if (output.matches.length > 0 || durationMs >= INFO_SUMMARY_LATENCY_THRESHOLD_MS) {
            runtime.logger?.info?.("Session history recall summary", completionMetadata);
          }
          return prepared;
        } catch (error) {
          reportFailure(error);
          return undefined;
        }
      },
    };
  } catch (error) {
    reportFailure(error);
    return {};
  }
}

export function commitPreparedSessionHistoryRecall(
  state: RegularTurnLoopState,
  recall: PreparedSessionHistoryRecall,
  readSessionContextAvailable = true,
): void {
  // 预览是本地只读召回，不代表允许模型深读。禁用全部工具或单独禁用深读时不提示调用。
  const blockedThisTurn =
    state.toolDisallowlist?.includes("*") ||
    state.toolDisallowlist?.includes(READ_SESSION_CONTEXT_TOOL_NAME) ||
    state.maxTurnsWrapUpActive;
  const prepared = recall.render?.(readSessionContextAvailable && !blockedThisTurn);
  if (!prepared) return;
  state.historyRecallMatchCount = prepared.matchCount;
  // 跨轮实时 overlay 已原位保活同一历史召回正文时跳过重复追加；正文变更时追加最新结果。
  if (
    !hasLatestOverlayContent(state.turnRequestState.entries, "session_recall", prepared.attachment)
  ) {
    const entry = systemReminderAttachmentEntry("session_recall", prepared.attachment);
    // 仅本轮禁用时不让后续请求继承旧权限；会话固定工具集仍保留原有缓存前缀。
    if (blockedThisTurn) entry.turnOnly = true;
    appendTurnRequestEntries(state.turnRequestState, [entry]);
  }
}

export async function appendSessionHistoryRecallForTurn(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  const prepared = await prepareSessionHistoryRecallForTurn(runtime, state);
  commitPreparedSessionHistoryRecall(state, prepared);
}
