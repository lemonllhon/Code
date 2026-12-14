import { resolveModelCompactConfig } from "../../compact/execution-policy.js";
import {
  CompactPhase,
  DEFAULT_MICROCOMPACT_MAX_THRESHOLD_TOKENS,
  SessionEventType,
  buildDefaultMicrocompactThreshold,
  getAutoCompactThreshold,
  traceContextToLogContext,
} from "../deps.js";
import type {
  AutoCompactPolicyConfig,
  LocalMicrocompactPolicyConfig,
  Model,
  SessionEvent,
  TraceContext,
} from "../deps.js";
import { maybeLocalMicrocompactRuntimeEntries, throwIfTurnAborted } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { resolveNormalRequestMaxOutputTokens } from "./model-token-limits.js";
import type { TurnRequestState } from "./turn-loop-state.js";
import {
  filterOutputTokenContinuationEntries,
  preserveCanonicalContextPrefix,
} from "./turn-output-token-continuation.js";
import { resolveCompactWorkingBudget } from "../../compact/working-budget.js";
import { markFoldedReadRangesForReplay } from "../helpers/compact-post-reminders.js";
import { assertTurnRequestBranch } from "./turn-output-token-continuation.js";
import { saveMicrocompactBoundary } from "./microcompact-store.js";

export async function microcompactIfNeeded(
  this: AgentRuntimeInternal,
  turnTraceContext: TraceContext,
  events: SessionEvent[],
  abortSignal: AbortSignal | undefined,
  context: {
    model: Model;
    modelStepIndex: number;
    phase: CompactPhase;
    turnRequestState: TurnRequestState;
    archiveReadAvailable?: boolean;
  },
): Promise<void> {
  if (this.config.forkedParentContext) return;
  if (resolveModelCompactConfig(this.config.compact, context.model).enabled === false) return;
  // 没有持久化原文所有者时不能默认清理，避免不可恢复的纯占位符。
  if (
    !this.sessionStore?.saveSessionEntry ||
    !this.sessionStore.sessionEntries ||
    !context.archiveReadAvailable
  )
    return;
  throwIfTurnAborted(abortSignal);

  const autoConfig: AutoCompactPolicyConfig = {
    contextWindow: context.model.properties.contextWindow,
    ...resolveModelCompactConfig(this.config.compact, context.model),
    maxOutputTokens: resolveNormalRequestMaxOutputTokens({
      modelMaxOutputTokens: context.model.optionSpecs.maxOutputTokens.max,
    }),
    modelContextBudgetStrategy: this.config.modelContextBudgetStrategy,
  };
  const microcompactConfig = resolveLocalMicrocompactConfig(autoConfig);
  const useMidConversationSystem =
    this.config.midConversationSystem?.mode === "force" ||
    context.model.properties.supportsMidConversationSystem;
  const result = maybeLocalMicrocompactRuntimeEntries({
    config: microcompactConfig,
    entries: context.turnRequestState.entries,
    lastAssistantCompletedAtMs: this.lastAssistantCompletedAtMs,
    useMidConversationSystem,
    sessionId: this.sessionId,
  });

  if (!result.payload || !result.archived?.length) {
    this.logger?.debug("Microcompact skipped", {
      ...traceContextToLogContext(turnTraceContext),
      event: "compact.micro.skipped",
      estimatedTokenCount: result.decision.estimatedTokenCount,
      modelStepIndex: context.modelStepIndex,
      module: "core.runtime",
      phase: context.phase,
      reason: result.decision.reason,
      thresholdTokens: result.decision.thresholdTokens,
      trigger: result.decision.trigger,
    });
    return;
  }

  const payload = {
    ...result.payload,
    traceId: turnTraceContext.traceId,
    turnId: turnTraceContext.turnId,
  };
  const event = this.createEvent(SessionEventType.MicrocompactBoundary, payload, turnTraceContext);
  assertTurnRequestBranch(this, context.turnRequestState);
  if (!(await saveMicrocompactBoundary(this, event, result.archived))) return;
  assertTurnRequestBranch(this, context.turnRequestState);
  // 已落盘的同分支边界在普通 Stop 时也需提交，否则冷热恢复会得到不同工作集。
  const recordableEntries = filterOutputTokenContinuationEntries(result.entries);
  const cleared = new Set(payload.clearedToolCallIds);
  for (const [key, state] of this.workspaceReadStates)
    markFoldedReadRangesForReplay(
      state,
      context.turnRequestState.entries,
      recordableEntries,
      cleared,
      key,
      state === this.readFileState,
    );
  this.messageHistory.replaceMessages(
    preserveCanonicalContextPrefix(
      this.messageHistory.borrowReadOnlyRuntimeEntries(),
      recordableEntries,
    ),
  );
  context.turnRequestState.entries = result.entries;
  try {
    await this.appendEvent(event, turnTraceContext);
    events.push(event);
  } catch {
    this.logger?.warn("Microcompact event publication failed", {
      event: "compact.micro.publish_failed",
    });
  }

  this.logger?.info("Microcompact applied", {
    ...traceContextToLogContext(turnTraceContext),
    clearedMessageCount: payload.clearedMessageCount,
    event: "compact.micro.applied",
    modelStepIndex: context.modelStepIndex,
    module: "core.runtime",
    phase: context.phase,
    postMicrocompactTokenCount: payload.postMicrocompactTokenCount,
    preMicrocompactTokenCount: payload.preMicrocompactTokenCount,
    tokensSaved: payload.tokensSaved,
    trigger: payload.trigger,
  });
  throwIfTurnAborted(abortSignal);
}

export function resolveLocalMicrocompactConfig(
  config: AutoCompactPolicyConfig,
): LocalMicrocompactPolicyConfig {
  const fullCompactThreshold = resolveCompactWorkingBudget({
    capacityThreshold: getAutoCompactThreshold(config),
    messages: [],
    workingContextTokens: config.workingContextTokens,
  }).threshold;
  // 根因：用户将工作上下文软预算调大（如 872K）时，旧默认将 microcompact 阈值跟随放大至 ~754K，
  // 导致整场长会话在触顶前从不折叠历史大型工具输出，单轮请求膨胀至数 MB JSON。
  // 修复依据：在未显式配置 microcompact.thresholdTokens 时，对自动派生阈值施加 240K 热工作集上限。
  return {
    ...config.microcompact,
    enabled: config.microcompact?.enabled !== false,
    thresholdTokens:
      config.microcompact?.thresholdTokens ??
      Math.min(
        buildDefaultMicrocompactThreshold(fullCompactThreshold),
        DEFAULT_MICROCOMPACT_MAX_THRESHOLD_TOKENS,
      ),
  };
}
