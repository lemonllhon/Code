import {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  CompactTimelineStatus,
  SessionEventType,
  createMessageId,
  createPartId,
  shouldAutoCompact,
  type Model,
  type SessionEvent,
  type TraceContext,
} from "../deps.js";
import { BackgroundCompactCandidate } from "../../compact/background-candidate.js";
import { DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS } from "../../compact/working-budget.js";
import {
  buildProviderRequestMessages,
  estimateRuntimeEntryTokens,
  hasEnoughRuntimeEntriesToCompact,
  selectCompactEntries,
} from "../helpers/index.js";
import { selectPersistedCompactTail } from "../helpers/compact-preservation.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type {
  CompactConversationAttempt,
  CompactSummaryAttemptResult,
} from "./compact-active-types.js";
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
import type { RuntimeMessageEntry } from "../../agent/message-history.js";

type ReadyCompact = {
  context: CompactConversationAttempt;
  summary: CompactSummaryAttemptResult;
  lastMessageId: AgentRuntimeInternal["latestConversationMessageId"];
};
export type RuntimeBackgroundCompact = BackgroundCompactCandidate<ReadyCompact>;
const PREPARE_RATIO = 0.8;
function identity(
  runtime: AgentRuntimeInternal,
  model: Model,
  entries: readonly RuntimeMessageEntry[],
) {
  return {
    branch: runtime.branchGeneration,
    model: JSON.stringify([
      model.providerId,
      model.modelId,
      model.options,
      model.properties,
      model.nativeCompactionCapability,
    ]),
    entries,
  };
}

/** Scheduled only by successful turn completion; shares the original model/ledger/admission. */
export function scheduleBackgroundCompact(
  runtime: AgentRuntimeInternal,
  model: Model,
  traceContext: TraceContext,
): void {
  if (
    !runtime.sessionStore ||
    runtime.shuttingDown ||
    runtime.config.compact?.enabled === false ||
    runtime.config.taskType === "workflow_child" ||
    runtime.config.taskType === "nested_workflow_child" ||
    runtime.config.taskType === "subagent_child"
  )
    return;
  const entries = [
    ...filterTurnRecallOverlayEntries(
      filterOutputTokenContinuationEntries(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
    ),
  ];
  const messages = buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
  const config = {
    ...runtime.config.compact,
    contextWindow: model.properties.contextWindow,
    maxOutputTokens: resolveNormalRequestMaxOutputTokens({
      modelMaxOutputTokens: model.optionSpecs.maxOutputTokens.max,
    }),
    workingContextTokens:
      (runtime.config.compact?.workingContextTokens ?? DEFAULT_COMPACT_WORKING_CONTEXT_TOKENS) *
      PREPARE_RATIO,
    modelContextBudgetStrategy: runtime.config.modelContextBudgetStrategy,
  };
  const decision = shouldAutoCompact({
    messages,
    config,
    consecutiveFailures: runtime.autoCompactConsecutiveFailures,
  });
  if (!decision.shouldCompact) return;
  const selection = selectCompactEntries({ entries, trigger: CompactTrigger.Auto });
  if (
    !hasEnoughRuntimeEntriesToCompact(selection.entriesForSummary) ||
    selection.groupsPreserved <= 0
  )
    return;
  const slot = (runtime.backgroundCompact ??= new BackgroundCompactCandidate());
  const frozenIdentity = identity(runtime, model, entries);
  const lastMessageId = runtime.latestConversationMessageId;
  const work = slot.start(frozenIdentity, async (abortSignal) => {
    const events: SessionEvent[] = [];
    const context: CompactConversationAttempt = {
      activeEntries: entries,
      compactModel: model,
      compactTools: [],
      attempt: 1,
      maxAttempts: 1,
      compactReason: CompactReason.ContextLimit,
      customInstructions: undefined,
      events,
      phase: CompactPhase.PreRequest,
      trigger: CompactTrigger.Auto,
      turnTraceContext: traceContext,
      preCompactTokenCount: estimateRuntimeEntryTokens(entries),
      useMidConversationSystem:
        runtime.config.midConversationSystem?.mode === "force" ||
        model.properties.supportsMidConversationSystem,
      compactTimeline: {
        operationId: `cmp_${crypto.randomUUID()}`,
        messageId: createMessageId(),
        partId: createPartId(),
        trigger: CompactTrigger.Auto,
        phase: CompactPhase.PreRequest,
        compactReason: CompactReason.ContextLimit,
        startedAt: Date.now(),
        preCompactTokenCount: decision.tokenCount,
      },
      options: {
        abortSignal,
        activeEntries: entries,
        model,
        backgroundCandidate: true,
        autoCompactThreshold: decision.threshold,
      },
    };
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
    return { context, summary, lastMessageId };
  });
  if (!work) return;
  // Cancellation and ordinary failure are optional candidate outcomes; no accepted history was changed.
  const settled = work.catch(() => {
    runtime.logger?.warn("Background compact candidate unavailable", {
      event: "compact.background.unavailable",
      module: "core.runtime",
    });
  });
  retainSessionStoreDependentCloseWork(runtime, settled);
}

export async function activateBackgroundCompact(
  runtime: AgentRuntimeInternal,
  context: AutoCompactLoopContext,
  traceContext: TraceContext,
  events: SessionEvent[],
  abortSignal?: AbortSignal,
): Promise<boolean> {
  const candidate = runtime.backgroundCompact?.take(
    identity(runtime, context.model, context.turnRequestState.entries),
  );
  if (!candidate) return false;
  const { value, appended } = candidate;
  const commitContext: CompactConversationAttempt = {
    ...value.context,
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
  return result.outcome === "compacted";
}
