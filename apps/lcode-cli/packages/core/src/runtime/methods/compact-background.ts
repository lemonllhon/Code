import { resolveModelCompactConfig } from "../../compact/execution-policy.js";
import {
  CompactPhase,
  CompactTrigger,
  CompactTimelineStatus,
  SessionEventType,
  createMessageId,
  shouldAutoCompact,
  traceContextToLogContext,
  type Model,
  type ModelNetworkStatusEvent,
  type SessionEvent,
  type TraceContext,
} from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { BackgroundCompactCandidate } from "../../compact/background-candidate.js";
import { DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS } from "../../compact/working-budget.js";
import {
  buildProviderRequestMessages,
  hasEnoughRuntimeEntriesToCompact,
  resolveCompactInputBudgetTokens,
  resolveCompactMaxPreservedTokens,
  selectCompactEntries,
} from "../helpers/index.js";
import { selectPersistedCompactTail } from "../helpers/compact-preservation.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { CompactConversationAttempt } from "./compact-active-types.js";
import { requestCompactConversationSummary } from "./compact-active-request.js";
import { commitCompactConversationSummary } from "./compact-active-commit.js";
import {
  formatCompactSummaryOrThrow,
  persistCompactTimelineEvent,
} from "./compact-active-helpers.js";
import { retainSessionStoreDependentCloseWork } from "./session-store-dependent-close-work.js";
import { filterTurnRecallOverlayEntries, type AutoCompactLoopContext } from "./turn-loop-state.js";
import { filterOutputTokenContinuationEntries } from "./turn-output-token-continuation.js";
import { resolveNormalRequestMaxOutputTokens } from "./model-token-limits.js";
import {
  backgroundAttempt,
  backgroundIdentity,
  backgroundCompactEligible,
  classifyBackgroundCompactFailureReason,
  isMergedPreservedTailWithinBudget,
  type ReadyCompact,
} from "./compact-background-context.js";
import { persistBackgroundCompact, restoreBackgroundCompact } from "./compact-background-store.js";

export type RuntimeBackgroundCompact = BackgroundCompactCandidate<ReadyCompact>;
const PREPARE_RATIO = 0.8;
const MID_TURN_SOFT_SYNC_CEILING_RATIO = 1.4;
const identity = backgroundIdentity;

/** Runtime idle maintenance shares the original model/ledger/admission. */
export function scheduleBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  traceContext: TraceContext,
  options?: {
    entries?: readonly RuntimeMessageEntry[];
    reason?: "idle" | "mid_turn_soft_budget";
    midTurnDecision?: {
      threshold: number;
      tokenCount: number;
    };
  },
): Promise<void> | undefined {
  if (!backgroundCompactEligible(runtime)) return;
  if (
    model.executionPolicy?.context.background === false ||
    model.executionPolicy?.context.enabled === false
  )
    return;
  const skip = (reason: string) =>
    runtime.logger?.info("Background compact skipped", {
      event: "compact.background.skipped",
      module: "core.runtime",
      reason,
    });
  const sourceEntries = options?.entries ?? runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const entries = [
    ...filterTurnRecallOverlayEntries(filterOutputTokenContinuationEntries(sourceEntries)),
  ];
  // 根因：轮中触发时 autoCompactIfNeeded 已结合权威 provider_usage 判定越过软预算；
  // 若此处丢弃 tokenOverride 仅按本地字符估算重算，估算偏低会误报 below_threshold 并退回前台同步阻塞。
  let decisionThreshold: number;
  let decisionTokenCount: number;
  if (options?.midTurnDecision) {
    decisionThreshold = options.midTurnDecision.threshold;
    decisionTokenCount = options.midTurnDecision.tokenCount;
  } else {
    const messages = buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
    const isMidTurnSoftBudget = options?.reason === "mid_turn_soft_budget";
    const resolvedWorkingContextTokens =
      resolveModelCompactConfig(runtime.config.compact, model).workingContextTokens ??
      DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS;
    const config = {
      ...resolveModelCompactConfig(runtime.config.compact, model),
      contextWindow: model.properties.contextWindow,
      maxOutputTokens: resolveNormalRequestMaxOutputTokens({
        modelMaxOutputTokens: model.optionSpecs.maxOutputTokens.max,
      }),
      workingContextTokens: isMidTurnSoftBudget
        ? resolvedWorkingContextTokens
        : resolvedWorkingContextTokens * PREPARE_RATIO,
      modelContextBudgetStrategy: runtime.config.modelContextBudgetStrategy,
    };
    const decision = shouldAutoCompact({
      messages,
      config,
      consecutiveFailures: runtime.autoCompactConsecutiveFailures,
    });
    if (!decision.shouldCompact) {
      skip(decision.reason);
      return;
    }
    decisionThreshold = decision.threshold;
    decisionTokenCount = decision.tokenCount;
  }
  const useMidConversationSystem =
    runtime.config.midConversationSystem?.mode === "force" ||
    model.properties.supportsMidConversationSystem;
  const maxPreservedTokens = resolveCompactMaxPreservedTokens(
    resolveCompactInputBudgetTokens(model),
  );
  const selection = selectCompactEntries({
    entries,
    maxPreservedTokens,
    trigger: CompactTrigger.Auto,
    useMidConversationSystem,
  });
  if (
    !hasEnoughRuntimeEntriesToCompact(selection.entriesForSummary) ||
    selection.groupsPreserved <= 0
  ) {
    skip("protected_history");
    return;
  }
  const slot = (runtime.backgroundCompact ??= new BackgroundCompactCandidate());
  const frozenIdentity = identity(runtime, model, entries);
  const lastMessageId = runtime.latestConversationMessageId;
  const work = slot.start(frozenIdentity, async (abortSignal) => {
    const context = backgroundAttempt(runtime, model, entries, traceContext, decisionThreshold);
    context.options.abortSignal = abortSignal;
    runtime.logger?.info("Background compact started", {
      event: "compact.background.started",
      module: "core.runtime",
      operationId: context.compactTimeline.operationId,
      inputCount: decisionTokenCount,
    });
    const tail = await selectPersistedCompactTail({
      sessionStore: runtime.sessionStore!,
      sessionId: runtime.sessionId,
      summaryMessageId: createMessageId(),
      groupsPreserved: selection.groupsPreserved,
    });
    context.options.preservedTailHeadMessageId = tail.preservedSegment?.headMessageId;
    if (!context.options.preservedTailHeadMessageId)
      throw new Error("Background compact has no durable preserved tail");
    const summary = await requestCompactConversationSummary.call(runtime, context, selection);
    formatCompactSummaryOrThrow(runtime, summary.result);
    abortSignal.throwIfAborted();
    const ready = { context, summary, lastMessageId };
    let persisted = false;
    try {
      persisted = await persistBackgroundCompact(runtime, model, ready, abortSignal);
    } catch {
      abortSignal.throwIfAborted();
      // 存储失败不能丢弃已经完成的摘要再计费；内存候选仍走同一前缀与提交校验。
      runtime.logger?.warn("Background compact persistence failed", {
        event: "compact.background.failed",
        module: "core.runtime",
        reason: "persistence_failed",
        operationId: context.compactTimeline.operationId,
      });
    }
    abortSignal.throwIfAborted();
    if (persisted)
      runtime.logger?.info("Background compact persisted", {
        event: "compact.background.persisted",
        module: "core.runtime",
        operationId: context.compactTimeline.operationId,
      });
    runtime.logger?.info("Background compact ready", {
      event: "compact.background.ready",
      module: "core.runtime",
      operationId: context.compactTimeline.operationId,
      persisted,
      durationMs: Date.now() - context.compactTimeline.startedAt,
    });
    return ready;
  });
  if (!work) {
    skip("candidate_or_cooldown");
    return;
  }
  // Cancellation and ordinary failure are optional candidate outcomes; no accepted history was changed.
  const settled = work.catch((error: unknown) => {
    runtime.logger?.warn("Background compact candidate unavailable", {
      event: "compact.background.unavailable",
      module: "core.runtime",
      reason: classifyBackgroundCompactFailureReason(error),
    });
  });
  // 自动压缩候选可随删除取消，但仍需等它结算后才能清理会话存储。
  retainSessionStoreDependentCloseWork(runtime, settled, "backgroundCompact");
  return work;
}

export async function restoreReadyBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  trace: TraceContext,
): Promise<boolean> {
  if (!backgroundCompactEligible(runtime)) return false;
  const slot = (runtime.backgroundCompact ??= new BackgroundCompactCandidate());
  if (slot.state !== "idle") return slot.state === "ready";
  const entries = filterTurnRecallOverlayEntries(
    filterOutputTokenContinuationEntries(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
  );
  const ready = await restoreBackgroundCompact(runtime, model, entries, trace);
  if (!ready || runtime.shuttingDown || runtime.backgroundCompact !== slot || slot.state !== "idle")
    return false;
  slot.restore(identity(runtime, model, ready.context.activeEntries), ready);
  runtime.logger?.info("Background compact restored", {
    event: "compact.background.restored",
    module: "core.runtime",
  });
  return true;
}

export async function activateBackgroundCompact(
  runtime: AgentRuntimeInternal,
  context: AutoCompactLoopContext,
  traceContext: TraceContext,
  events: SessionEvent[],
  abortSignal?: AbortSignal,
): Promise<boolean> {
  const slot = runtime.backgroundCompact;
  if (!backgroundCompactEligible(runtime) || slot?.state !== "ready") return false;
  // 引用不可取回时，候选可能来自另一种请求表示，暂不把它提交到本轮。
  if (
    context.archiveReadAvailable === false &&
    context.turnRequestState.entries.some(
      (entry) => entry.kind !== "attachment" && entry.archivedToolResultHash,
    )
  )
    return false;
  const candidate = slot.take(identity(runtime, context.model, context.turnRequestState.entries));
  if (!candidate) return false;
  const { value, appended } = candidate;
  const mergedPreserved = [...value.summary.preservedEntries, ...appended];
  if (
    appended.length > 0 &&
    !isMergedPreservedTailWithinBudget(runtime, context.model, mergedPreserved)
  ) {
    runtime.logger?.info("Background compact skipped", {
      event: "compact.background.skipped",
      module: "core.runtime",
      reason: "appended_exceeds_preserved_budget",
    });
    return false;
  }
  const commitContext: CompactConversationAttempt = {
    ...value.context,
    // 原因：沿用准备开始时间会把数小时的闲置算成前台压缩等待；生成耗时已在 ready 诊断记录。
    compactTimeline: { ...value.context.compactTimeline, startedAt: Date.now() },
    events,
    turnTraceContext: traceContext,
    options: {
      ...value.context.options,
      backgroundCandidate: false,
      abortSignal,
      activeEntries: context.turnRequestState.entries,
    },
    activeEntries: context.turnRequestState.entries,
  };
  await persistCompactTimelineEvent(
    runtime,
    SessionEventType.CompactStarted,
    runtime.buildCompactTimelinePayload(commitContext.compactTimeline, {
      status: CompactTimelineStatus.Started,
    }),
    traceContext,
    events,
  );
  const result = await commitCompactConversationSummary.call(
    runtime,
    commitContext,
    { ...value.summary, preservedEntries: mergedPreserved },
    value.lastMessageId,
  );
  context.turnRequestState.entries = result.entries;
  runtime.logger?.info("Background compact activated", {
    event: "compact.background.activated",
    module: "core.runtime",
    operationId: commitContext.compactTimeline.operationId,
  });
  return result.outcome === "compacted";
}

export function maybeDeferMidTurnSoftBudgetCompact(
  runtime: AgentRuntimeInternal,
  context: AutoCompactLoopContext,
  decision: {
    capacityThreshold: number;
    threshold: number;
    tokenCount: number;
  },
  activeEntries: readonly RuntimeMessageEntry[],
  traceContext: TraceContext,
): boolean {
  if (context.phase !== CompactPhase.MidTurn || decision.threshold >= decision.capacityThreshold) {
    return false;
  }
  const softSyncCeiling = Math.min(
    decision.capacityThreshold,
    Math.floor(decision.threshold * MID_TURN_SOFT_SYNC_CEILING_RATIO),
  );
  if (decision.tokenCount >= softSyncCeiling) {
    return false;
  }
  if (
    !backgroundCompactEligible(runtime) ||
    context.model.executionPolicy?.context.background === false ||
    context.model.executionPolicy?.context.enabled === false
  ) {
    return false;
  }
  // 根因：大窗口模型轮中刚越过 192k 软工作预算时距硬容量仍有充裕余量，此前同步摘要会阻塞前台
  // 30+ 秒并打碎正在命中的热前缀缓存。修复依据：低于 1.4x 软同步上限时非阻塞启动后台候选，
  // 让前台沿用热缓存继续推进，待候选 ready 后在下一步边界由 activateBackgroundCompact 零等待切换。
  const pendingAlready = runtime.backgroundCompact?.state === "pending";
  if (!pendingAlready) {
    scheduleBackgroundCompact(runtime, context.model, traceContext, {
      entries: activeEntries,
      reason: "mid_turn_soft_budget",
      midTurnDecision: {
        threshold: decision.threshold,
        tokenCount: decision.tokenCount,
      },
    });
  }
  if (runtime.backgroundCompact?.state !== "pending") {
    if (runtime.backgroundCompact?.isCoolingDown()) {
      // 根因：处于 192k–268.8k 软预算安全区间（距硬容量仍有充裕余量）时，若后台候选因上次
      // 失败或消费处于 5 分钟冷却期，此前返回 false 会立刻跌落为阻塞前台数分钟的同步压缩。
      // 修复依据：冷却期内继续非阻塞放行；冷却结束后自动重起后台，触达 softSyncCeiling 仍强同步兜底。
      runtime.logger?.info(
        "Mid-turn soft-budget compaction deferred while background cooldown active",
        {
          ...traceContextToLogContext(traceContext),
          capacityThreshold: decision.capacityThreshold,
          event: "compact.foreground.deferred",
          inputCount: decision.tokenCount,
          module: "core.runtime",
          reason: "mid_turn_background_cooldown",
          softSyncCeiling,
        },
      );
      return true;
    }
    return false;
  }
  runtime.logger?.info("Mid-turn soft-budget compaction deferred to background candidate", {
    ...traceContextToLogContext(traceContext),
    capacityThreshold: decision.capacityThreshold,
    event: "compact.foreground.deferred",
    inputCount: decision.tokenCount,
    module: "core.runtime",
    reason: pendingAlready ? "mid_turn_background_pending" : "mid_turn_background_started",
    softSyncCeiling,
  });
  return true;
}

export function yieldPendingBackgroundCompactOnForegroundContention(
  runtime: AgentRuntimeInternal,
  event: ModelNetworkStatusEvent,
): boolean {
  if (event.type !== "model_request_failed" || event.retryable !== true) return false;
  const isContentionFailure =
    event.reason === "rate_limited" ||
    event.reason === "server_error" ||
    event.statusCode === 429 ||
    (event.statusCode !== undefined && event.statusCode >= 500);
  if (!isContentionFailure || runtime.backgroundCompact?.state !== "pending") return false;
  // 原因：轮中软预算后台摘要与主回合共享上游并发配额；主回合遭遇可重试 429/5xx 竞争时
  // 立即中止在途后台摘要并保留冷却期，避免后续重试持续撞限流或在下一步立刻重起竞争。
  if (!runtime.backgroundCompact.cancelPending({ keepCooldown: true })) return false;
  runtime.logger?.info("Background compact cancelled", {
    event: "compact.background.cancelled",
    failureReason: event.reason,
    module: "core.runtime",
    reason: "foreground_contention",
    statusCode: event.statusCode,
  });
  return true;
}
