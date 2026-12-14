import {
  CompactTimelineStatus,
  SessionEventType,
  createMessageId,
  buildCompactSummaryMessage,
  buildManualCompactBoundary,
  createCompactBoundaryId,
  getUsageTotalTokens,
  traceContextToLogContext,
} from "../deps.js";
import {
  buildPostCompactReadStateReminderEntries,
  countCompactPreservedRuntimeMessages,
  buildPostCompactRuntimeEntries,
  estimateRuntimeEntryTokens,
  readApprovedPlanFileReferenceEntry,
  throwIfTurnAborted,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { legacySyntheticRuntimeMetadata } from "../../agent/message-history.js";
import { prepareReadFileStateForCompactedContext } from "../../tool/read-file-state.js";
import { selectPersistedCompactTail } from "../helpers/compact-preservation.js";
import {
  formatCompactSummaryOrThrow,
  persistCompactTimelineEvent,
} from "./compact-active-helpers.js";
import {
  filterOutputTokenContinuationEntries,
  preserveCanonicalContextPrefix,
} from "./turn-output-token-continuation.js";
import type {
  CompactConversationAttempt,
  CompactSummaryAttemptResult,
} from "./compact-active-types.js";
import type { MessageId } from "../deps.js";

const POST_COMPACT_FILE_REMINDER_MAX_TOKENS = 8_000;
const POST_COMPACT_SINGLE_FILE_MAX_TOKENS = 2_000;
const POST_COMPACT_REMINDER_BUDGET_RATIO = 0.05;

export async function commitCompactConversationSummary(
  this: AgentRuntimeInternal,
  context: CompactConversationAttempt,
  summaryResult: CompactSummaryAttemptResult,
  lastSummarizedMessageId: MessageId | undefined,
): ReturnType<AgentRuntimeInternal["compactActiveConversation"]> {
  const {
    activeEntries,
    attempt,
    compactModel,
    compactReason,
    compactTimeline,
    customInstructions,
    events,
    maxAttempts,
    options,
    phase,
    preCompactTokenCount,
    trigger,
    turnTraceContext,
    useMidConversationSystem,
  } = context;
  const { currentSelection, entriesToSummarize, modelTraceContext, preservedEntries, result } =
    summaryResult;
  throwIfTurnAborted(options.abortSignal);
  const summary = formatCompactSummaryOrThrow(this, result);
  const persistedSummary = summary;
  const planFileReferenceEntry = this.fileSystemPort
    ? await readApprovedPlanFileReferenceEntry({
        abortSignal: options.abortSignal,
        fileSystemPort: this.fileSystemPort,
        logger: this.logger,
        sessionId: this.sessionId,
        traceContext: modelTraceContext,
        workspaceRoot: this.workspaceRoot,
      })
    : undefined;
  const postCompactReminderEntries = [
    ...(planFileReferenceEntry ? [planFileReferenceEntry] : []),
    ...buildPostCompactReadStateReminderEntries({
      preservedEntries,
      readFileState: this.readFileState,
      workspaceKey: this.config.workspaceIdentity?.trim() || this.workspaceRoot,
      members: this.projectContextForTools?.members.flatMap((member) => {
        const workspaceKey = member.workspaceIdentity?.trim() || member.workspacePath;
        const reads = this.workspaceReadStates.get(workspaceKey);
        return reads && reads !== this.readFileState
          ? [{ workspaceKey, reads, memberId: member.memberId }]
          : [];
      }),
      maxFileApproxTokens: POST_COMPACT_SINGLE_FILE_MAX_TOKENS,
      maxTotalApproxTokens: Math.min(
        POST_COMPACT_FILE_REMINDER_MAX_TOKENS,
        Math.floor(
          (options.autoCompactThreshold ?? preCompactTokenCount) *
            POST_COMPACT_REMINDER_BUDGET_RATIO,
        ),
      ),
    }),
  ];

  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      content: summary,
      stopReason: result.finishReason,
      usage: result.usage,
      querySource: "compact",
      toolCallCount: 0,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelCompleteEvent, modelTraceContext);
  events.push(modelCompleteEvent);

  const summaryMessageId = createMessageId();
  const summaryMessageContent = buildCompactSummaryMessage(persistedSummary, {
    suppressFollowup: true,
    sessionId: this.sessionId,
  });
  // Continue 没有对应 Session message；无 store 的统计也不能把它计入保留记录。
  const recordablePreservedEntries = filterOutputTokenContinuationEntries(preservedEntries);
  const preservation = this.sessionStore
    ? await selectPersistedCompactTail({
        sessionStore: this.sessionStore,
        sessionId: this.sessionId,
        groupsPreserved: currentSelection.groupsPreserved,
        tailHeadMessageId: options.preservedTailHeadMessageId,
        summaryMessageId,
      })
    : { keptMessageCount: countCompactPreservedRuntimeMessages(recordablePreservedEntries) };
  const postCompactEntries = buildPostCompactRuntimeEntries(
    activeEntries,
    {
      message: {
        role: "user",
        content: summaryMessageContent,
      },
      metadata: {
        ...legacySyntheticRuntimeMetadata(),
        compactProvenance: "summary",
        ...(result.nativeWindow ? { nativeWindow: result.nativeWindow } : {}),
      },
    },
    {
      postCompactReminderEntries,
      preservedEntries,
    },
  );
  const truePostCompactTokenCount = estimateRuntimeEntryTokens(postCompactEntries, {
    useMidConversationSystem,
  });
  const providerPostCompactTokenCount = getUsageTotalTokens(result.usage);
  const compactBoundary = buildManualCompactBoundary({
    boundaryId: createCompactBoundaryId(),
    autoCompactThreshold: options.autoCompactThreshold,
    compactReason,
    customInstructions,
    lastSummarizedMessageId,
    phase,
    postCompactTokenCount: providerPostCompactTokenCount,
    preCompactTokenCount,
    summarizedMessageCount: entriesToSummarize.length,
    summaryMessageId,
    traceContext: turnTraceContext,
    trigger,
    ...(currentSelection.groupsPreserved > 0
      ? {
          keptMessageCount: preservation.keptMessageCount,
        }
      : {}),
    preservedSegment: preservation.preservedSegment,
    truePostCompactTokenCount,
    willRetriggerNextTurn:
      options.autoCompactThreshold !== undefined
        ? truePostCompactTokenCount >= options.autoCompactThreshold
        : undefined,
  });
  if (result.nativeWindow) compactBoundary.nativeWindow = result.nativeWindow;
  compactBoundary.compressionMethod = result.nativeWindow ? "native" : "summary";

  throwIfTurnAborted(options.abortSignal);
  await this.persistCompactSummary(
    summaryMessageId,
    summaryMessageContent,
    persistedSummary,
    compactBoundary,
    modelTraceContext,
    {
      model: compactModel,
      operationId: compactTimeline.operationId,
      postCompactReminderEntries,
    },
  );

  const compactBoundaryEvent = this.createEvent(
    SessionEventType.CompactBoundary,
    // 原生窗口只存 SessionStore；广播重复携带密文会放大 stdio/replay 与 Renderer 内存。
    { ...compactBoundary, nativeWindow: undefined },
    turnTraceContext,
  );
  await this.appendEvent(compactBoundaryEvent, turnTraceContext);
  events.push(compactBoundaryEvent);

  const compactCompletedPayload = this.buildCompactTimelinePayload(compactTimeline, {
    compressionMethod: compactBoundary.compressionMethod,
    ...(maxAttempts > 1 ? { attempt, maxAttempts } : {}),
    boundaryId: compactBoundary.boundaryId,
    endedAt: Date.now(),
    postCompactTokenCount: providerPostCompactTokenCount,
    replace: true,
    status: CompactTimelineStatus.Completed,
    summaryMessageId,
    tailStartMessageId: lastSummarizedMessageId,
    truePostCompactTokenCount,
  });
  await persistCompactTimelineEvent(
    this,
    SessionEventType.CompactCompleted,
    compactCompletedPayload,
    turnTraceContext,
    events,
  );

  this.latestConversationMessageId = summaryMessageId;
  const recordablePostCompactEntries = filterOutputTokenContinuationEntries(postCompactEntries);
  this.messageHistory.replaceMessages(
    options.activeEntries
      ? preserveCanonicalContextPrefix(
          this.messageHistory.borrowReadOnlyRuntimeEntries(),
          recordablePostCompactEntries,
        )
      : recordablePostCompactEntries,
  );
  for (const state of this.workspaceReadStates.values())
    prepareReadFileStateForCompactedContext(state);
  this.nativeCompactFallbackRequired = false;
  // 保留两轮不代表固定字节数；成功提交后记录派生数量，区分大新轮次与旧尾部累加。
  this.logger?.info("Compact tail committed", {
    ...traceContextToLogContext(turnTraceContext),
    event: "compact.tail.committed",
    module: "core.runtime",
    groupsPreserved: currentSelection.groupsPreserved,
    ...(context.inputBudgetTokens !== undefined
      ? { inputBudgetTokens: context.inputBudgetTokens }
      : {}),
    ...(context.maxPreservedTokens !== undefined
      ? { maxPreservedTokens: context.maxPreservedTokens }
      : {}),
    preservedEntryCount: preservedEntries.length,
    keptMessageCount: preservation.keptMessageCount,
    preservedTokenCount: estimateRuntimeEntryTokens(preservedEntries, { useMidConversationSystem }),
    truePostCompactTokenCount,
  });
  return {
    displayText: "Compacted",
    entries: postCompactEntries,
    outcome: "compacted",
    tokenCount: providerPostCompactTokenCount,
  };
}
