import {
  SessionEventType,
  createChildTraceContext,
  traceContextToLogContext,
  buildCompactPrompt,
} from "../deps.js";
import { resolveModelRequestSessionTypeFromTaskType } from "./model-request-session-type.js";
import {
  countCompactMediaBlocks,
  getRuntimeEntriesToSummarize,
  selectCompactEntriesAfterPromptTooLong,
  isTurnCancellationError,
  isModelContextExceededError,
  isModelMediaTooLargeError,
  truncateCompactSummaryRequestEntriesAfterPromptTooLong,
} from "../helpers/index.js";
import type { RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  canUseCompactSummaryTruncationFallback,
  capCompactSummaryMaxOutputTokens,
  createCompactContextExceededFinishError,
  createCompactPromptTooLongError,
  prepareCompactSummaryRequestMessages,
} from "./compact-active-helpers.js";
import {
  runCompactSummaryModelRequest,
  compactSummaryInvocationContext,
} from "./compact-summary-model-request.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "./model-runtime-headers.js";
import { recordModelUsageFact } from "./usage-observability.js";
import { filterOutputTokenContinuationEntries } from "./turn-output-token-continuation.js";
import { runWithModelInvocationContext } from "@lcode/contracts";
import { nativeContextFromEntries, nativeModelScope } from "./compact-native-context.js";
import type {
  CompactConversationAttempt,
  CompactConversationSelection,
  CompactSummaryAttemptResult,
} from "./compact-active-types.js";

export async function requestCompactConversationSummary(
  this: AgentRuntimeInternal,
  context: CompactConversationAttempt,
  selection: CompactConversationSelection,
): Promise<CompactSummaryAttemptResult> {
  const {
    activeEntries,
    attempt,
    compactModel,
    compactTools,
    compactTimeline,
    customInstructions,
    events,
    options,
    preCompactTokenCount,
    trigger,
    turnTraceContext,
    useMidConversationSystem,
  } = context;
  let currentSelection = selection;
  let preservedEntries = currentSelection.preservedEntries;
  let entriesForSummary = currentSelection.entriesForSummary;
  let entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
  const modelTraceContext = createChildTraceContext(turnTraceContext, {
    attributes: {
      model: `${compactModel.providerId}/${compactModel.modelId}`,
      querySource: "compact",
    },
  });
  const compactPrompt = buildCompactPrompt(customInstructions);
  let result: RuntimeModelTextResult;
  const MAX_COMPACT_RESELECT_ATTEMPTS = 2;
  let compactPromptTooLongAttempts = 0;
  let compactReselectAttempts = 0;
  let compactTruncationAttempts = 0;
  let stripMediaForSummary = false;
  let aggressiveSummaryTranscript = false;
  const enableAggressiveSummaryTranscript = (useNative: boolean): boolean => {
    if (useNative || aggressiveSummaryTranscript) return false;
    aggressiveSummaryTranscript = true;
    // 激进折叠必然用于上下文超限收敛，同时剥离媒体防止视觉载荷继续拖累摘要请求。
    stripMediaForSummary = true;
    this.logger?.info("Compact summary hit context limit; retrying with aggressive folding", {
      ...traceContextToLogContext(modelTraceContext),
      event: "compact.request.summary_transcript_fold.retry",
      module: "core.runtime",
    });
    return true;
  };
  const reselectEntriesAfterPromptTooLong = (cause: unknown): boolean => {
    // 原因：此前 reselect 既没有重试上限又与 truncate 共用 compactPromptTooLongAttempts，
    // 导致长会话连续失败慢爬 25 次（21+ 分钟）并永久饿死截断兜底（attempt >= 3 返回 null）。
    // 修复依据：reselect 与 truncate 各自维护独立有界计数，reselect 最多尝试 2 次后即转入截断兜底。
    if (compactReselectAttempts >= MAX_COMPACT_RESELECT_ATTEMPTS) return false;
    const reselected = selectCompactEntriesAfterPromptTooLong({
      currentGroupsPreserved: currentSelection.groupsPreserved,
      entries: activeEntries,
      maxPreservedTokens: context.maxPreservedTokens,
      promptTooLongCause: cause,
      trigger,
      useMidConversationSystem,
    });
    if (!reselected) return false;

    compactReselectAttempts += 1;
    compactPromptTooLongAttempts += 1;
    currentSelection = reselected;
    preservedEntries = reselected.preservedEntries;
    entriesForSummary = reselected.entriesForSummary;
    entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
    return true;
  };
  const truncateEntriesAfterPromptTooLong = (
    cause: unknown,
    reselectExhausted: boolean,
  ): boolean => {
    if (!canUseCompactSummaryTruncationFallback(trigger, reselectExhausted)) return false;

    const truncated = truncateCompactSummaryRequestEntriesAfterPromptTooLong({
      attempt: compactTruncationAttempts,
      cause,
      entriesForSummary,
      logger: this.logger,
      traceContext: modelTraceContext,
      useMidConversationSystem,
    });
    if (!truncated) return false;

    compactTruncationAttempts += 1;
    compactPromptTooLongAttempts += 1;
    entriesForSummary = truncated;
    entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
    return true;
  };

  while (true) {
    const previousTools =
      this.latestMainRequestTools?.modelKey === nativeModelScope(compactModel)
        ? this.latestMainRequestTools.tools
        : undefined;
    const useNative = Boolean(
      this.sessionStore &&
      compactModel.compact &&
      !customInstructions &&
      !options.forcePortableSummary &&
      !this.nativeCompactFallbackRequired &&
      compactModel.nativeCompactionCapability?.status === "supported" &&
      (compactModel.nativeCompactionCapability.protocol !== "anthropic-messages" || previousTools),
    );
    const requestTools =
      useNative && compactModel.nativeCompactionCapability?.protocol === "anthropic-messages"
        ? (previousTools ?? []).map((tool) => ({
            ...tool,
            execute: undefined,
          }))
        : compactTools;
    const projectionArgs = {
      preservedEntries,
      aggressiveSummaryTranscript,
      archiveReadAvailable: options.archiveReadAvailable,
      compactModel,
      compactPrompt,
      maxRetainedHistoricalMedia: options.maxRetainedHistoricalMedia,
      modelTraceContext,
      stripMediaForSummary,
      targetInputBudgetTokens: context.inputBudgetTokens,
      useMidConversationSystem,
      useNative,
    };
    const { messages: projectedRequestMessages, privacyHistory } =
      await prepareCompactSummaryRequestMessages(this, entriesForSummary, {
        ...projectionArgs,
        logProjections: true,
      });
    const recordableEntries = filterOutputTokenContinuationEntries(entriesForSummary);
    const projectedRecordableMessages =
      recordableEntries === entriesForSummary
        ? projectedRequestMessages
        : (await prepareCompactSummaryRequestMessages(this, recordableEntries, projectionArgs))
            .messages;
    const summaryHadMedia = countCompactMediaBlocks(projectedRequestMessages) > 0;

    const modelRequestEvent = this.createEvent(
      SessionEventType.ModelRequest,
      {
        // 事件误用了含 Continue 的实际请求数组，导致 query-local 提示进入持久化轨迹。
        // 与 v0.16.6 一致：事件记录过滤后的投影，下面的 provider 请求仍使用完整上下文。
        messages: projectedRecordableMessages,
        providerId: String(compactModel.providerId),
        modelId: String(compactModel.modelId),
        querySource: "compact",
        toolCount: requestTools.length,
        compactPromptTooLongRetry: compactPromptTooLongAttempts,
      },
      modelTraceContext,
    );
    await this.appendEvent(modelRequestEvent, modelTraceContext);
    events.push(modelRequestEvent);
    const modelStartedAt = Date.now();
    const networkEventStartIndex = events.length;
    const compactSummaryMaxOutputTokens = capCompactSummaryMaxOutputTokens(compactModel);
    const compactModelRequest = {
      ...(privacyHistory?.size && compactModel.privacyScope ? { privacyHistory } : {}),
      abortSignal: options.abortSignal,
      maxOutputTokens: compactSummaryMaxOutputTokens,
      messages: projectedRequestMessages,
      metadata: traceContextToLogContext(modelTraceContext),
      modelRequestSessionType: resolveModelRequestSessionTypeFromTaskType(this.config.taskType),
      modelCall: {
        attributes: {
          compactionOuterAttempt: attempt,
          compactionTrigger: trigger,
          backgroundCandidate: options.backgroundCandidate === true,
        },
        operation: "context_compaction" as const,
        operationId: compactTimeline.operationId,
      },
      statusSink: this.createModelStatusSink(modelTraceContext, events),
      // compact 的首个真实 provider event 结束 SSE retry 资格；隐藏 partial 在
      // content block 提交前仍可丢弃并 HTTP fallback，block end 后则禁止任何重放。
      preserveProviderStreamBoundaries: true,
      allowNonStreamingFallback:
        options.backgroundCandidate !== true && options.singleAttempt !== true,
      traceContext: modelTraceContext,
      tools: compactTools,
      refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(this, {
        abortSignal: options.abortSignal,
        model: compactModel,
        // 隔离压缩摘要请求的供应商会话态，避免 mid_turn compact 覆盖主对话等待 MCP 工具结果的 CLI 会话。
        sessionScopeLane: options.backgroundCandidate ? "compact_background" : "compact",
        traceContext: modelTraceContext,
      }),
    };

    try {
      if (useNative) {
        // 原因：完整请求作为 invocation context 会经 Runner spread 覆盖 tools，且额外保留整段历史。
        // 复用同一窄化 selector，业务载荷只由 ModelRequest 持有。
        const native = await runWithModelInvocationContext(
          compactSummaryInvocationContext(compactModelRequest),
          () =>
            compactModel.compact!({
              messages: projectedRequestMessages,
              ...(compactModelRequest.privacyHistory ? { privacyHistory } : {}),
              tools: requestTools,
              nativeContext: nativeContextFromEntries(entriesForSummary),
              abortSignal: options.abortSignal,
              options: { maxOutputTokens: compactSummaryMaxOutputTokens },
            }),
        );
        result =
          native.status === "compacted"
            ? {
                text:
                  native.summary ??
                  "Native compacted context. The complete provider window is retained with this summary; original evidence remains in this session history.",
                finishReason: "stop",
                usage: native.usage,
                nativeWindow: native.window,
              }
            : { text: "", finishReason: "error", usage: native.usage, nativeIncomplete: true };
      } else
        result = await runCompactSummaryModelRequest({
          logger: this.logger,
          model: compactModel,
          request: compactModelRequest,
        });
    } catch (error) {
      await recordModelUsageFact(this, {
        attemptIndex: compactPromptTooLongAttempts,
        error,
        events,
        model: compactModel,
        networkEventStartIndex,
        querySource: "compact",
        startedAt: modelStartedAt,
        status: isTurnCancellationError(error, options.abortSignal) ? "cancelled" : "error",
        traceContext: modelTraceContext,
      });
      if (isTurnCancellationError(error, options.abortSignal)) {
        throw error;
      }
      if (isModelMediaTooLargeError(error) && !stripMediaForSummary) {
        stripMediaForSummary = true;
        this.logger?.info("Compact summary hit media-size error; retrying with stripped media", {
          ...traceContextToLogContext(modelTraceContext),
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "compact.request.media_too_large.retry",
          module: "core.runtime",
        });
        continue;
      }
      // 原因：图片视觉 token 撑爆摘要窗口时供应商通常返回 ModelContextExceeded 而非 413；
      // 此前不剥图导致后台摘要直接失败、前台摘要把图片原样带进所有后续重试。
      if (isModelContextExceededError(error) && !stripMediaForSummary && summaryHadMedia) {
        stripMediaForSummary = true;
        this.logger?.info(
          "Compact summary hit context limit with media; retrying with stripped media",
          {
            ...traceContextToLogContext(modelTraceContext),
            errorMessage: error instanceof Error ? error.message : String(error),
            event: "compact.request.context_exceeded_strip_media.retry",
            module: "core.runtime",
          },
        );
        continue;
      }
      if (options.backgroundCandidate) throw error;
      if (isModelContextExceededError(error)) {
        // 原因：摘要请求超窗时先原地折叠超长工具参数/单段文本，再在保留尾预算上限内重选；
        // 当保留尾已触及预算上限无法继续扩尾时，允许 Auto/Reactive 安全截断最早待摘要轮次以收敛。
        if (enableAggressiveSummaryTranscript(useNative)) continue;
        if (reselectEntriesAfterPromptTooLong(error)) continue;
        if (truncateEntriesAfterPromptTooLong(error, true)) continue;
        throw createCompactPromptTooLongError({
          attempt: compactPromptTooLongAttempts,
          cause: error,
          preCompactTokenCount,
        });
      }
      throw error;
    }

    await recordModelUsageFact(this, {
      attemptIndex: compactPromptTooLongAttempts,
      events,
      model: compactModel,
      networkEventStartIndex,
      querySource: "compact",
      result,
      startedAt: modelStartedAt,
      status: "completed",
      toolCallCount: this.extractToolCallsFromResult(result).length,
      traceContext: modelTraceContext,
    });
    const contextError = createCompactContextExceededFinishError(result);
    if (contextError) {
      // compact summary 也可能以 finishReason 返回超窗而不是 throw；
      // 必须先剥离媒体再进入同一套折叠、预算受限重选与截断兜底逻辑，避免 finishReason 路径丢上下文或卡死。
      if (!stripMediaForSummary && summaryHadMedia) {
        stripMediaForSummary = true;
        this.logger?.info(
          "Compact summary hit length finish with media; retrying with stripped media",
          {
            ...traceContextToLogContext(modelTraceContext),
            errorMessage: contextError.message,
            event: "compact.request.context_exceeded_strip_media.retry",
            module: "core.runtime",
          },
        );
        continue;
      }
      if (enableAggressiveSummaryTranscript(useNative)) continue;
      if (reselectEntriesAfterPromptTooLong(contextError)) continue;
      if (truncateEntriesAfterPromptTooLong(contextError, true)) continue;
      throw createCompactPromptTooLongError({
        attempt: compactPromptTooLongAttempts,
        cause: contextError,
        preCompactTokenCount,
      });
    }
    break;
  }

  return { currentSelection, entriesToSummarize, modelTraceContext, preservedEntries, result };
}
