import { resolveModelCompactConfig } from "../../compact/execution-policy.js";
import {
  CompactTrigger,
  CompactTimelineStatus,
  SessionEventType,
  createMessageId,
  shouldAutoCompact,
  type Model,
  type SessionEvent,
  type TraceContext,
} from "../deps.js";
import { BackgroundCompactCandidate } from "../../compact/background-candidate.js";
import { DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS } from "../../compact/working-budget.js";
import {
  buildProviderRequestMessages,
  hasEnoughRuntimeEntriesToCompact,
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
  type ReadyCompact,
} from "./compact-background-context.js";
import { persistBackgroundCompact, restoreBackgroundCompact } from "./compact-background-store.js";

export type RuntimeBackgroundCompact = BackgroundCompactCandidate<ReadyCompact>;
const PREPARE_RATIO = 0.8;
const identity = backgroundIdentity;

/** Runtime idle maintenance shares the original model/ledger/admission. */
export function scheduleBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  traceContext: TraceContext,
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
  const entries = [
    ...filterTurnRecallOverlayEntries(
      filterOutputTokenContinuationEntries(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
    ),
  ];
  const messages = buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
  const config = {
    ...resolveModelCompactConfig(runtime.config.compact, model),
    contextWindow: model.properties.contextWindow,
    maxOutputTokens: resolveNormalRequestMaxOutputTokens({
      modelMaxOutputTokens: model.optionSpecs.maxOutputTokens.max,
    }),
    workingContextTokens:
      (resolveModelCompactConfig(runtime.config.compact, model).workingContextTokens ??
        DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS) * PREPARE_RATIO,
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
  const selection = selectCompactEntries({ entries, trigger: CompactTrigger.Auto });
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
    const context = backgroundAttempt(runtime, model, entries, traceContext, decision.threshold);
    context.options.abortSignal = abortSignal;
    runtime.logger?.info("Background compact started", {
      event: "compact.background.started",
      module: "core.runtime",
      operationId: context.compactTimeline.operationId,
      inputCount: decision.tokenCount,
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
  const settled = work.catch(() => {
    runtime.logger?.warn("Background compact candidate unavailable", {
      event: "compact.background.unavailable",
      module: "core.runtime",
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
    { ...value.summary, preservedEntries: [...value.summary.preservedEntries, ...appended] },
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
