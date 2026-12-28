import {
  COMPACT_PROMPT_TOO_LONG_USER_MESSAGE,
  CompactTrigger,
  CoreErrorType,
  MAX_OUTPUT_TOKENS_FOR_SUMMARY,
  createCoreError,
  formatCompactSummary,
} from "../deps.js";
import type {
  CompactTimelinePayload,
  Model,
  SessionEvent,
  SessionEventType,
  TraceContext,
} from "../deps.js";
import { resolveNormalRequestMaxOutputTokens } from "./model-token-limits.js";
import {
  buildProviderRequestMessages,
  createModelContextExceededFinishError,
  isContextExceededFinishReason,
  logCompactMediaRetryProjection,
  logMediaBudgetProjection,
  logMediaCapabilityProjection,
  projectCompactMediaForRetry,
  projectMessagesForModelMediaPolicy,
  projectMessagesWithMediaAttachmentPaths,
  readRawFinishReason,
} from "../helpers/index.js";
import type { RuntimeModelTextResult, RunModelTextRequestOptions } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { projectCompactSummaryTranscript } from "../helpers/compact-summary-transcript.js";
import { isPrivacyTurnInput, privacyHistoryEndIndex } from "../helpers/provider-entry-origins.js";
import { selectPrivacyHistory, type ModelInputMessage, type ModelRequest } from "@lcode/contracts";

const COMPACT_TOOL_USE_DENIAL_MESSAGE = "Tool use is not allowed during compaction";
const COMPACT_TOOL_USE_DENIAL_REASON = "compaction agent should only produce text summary";

export function createCompactPromptTooLongError(options: {
  attempt: number;
  cause?: unknown;
  preCompactTokenCount: number;
}): Error {
  return createCoreError(CoreErrorType.ModelContextExceeded, COMPACT_PROMPT_TOO_LONG_USER_MESSAGE, {
    cause: options.cause instanceof Error ? options.cause : undefined,
    context: {
      compactPromptTooLongAttempts: options.attempt,
      preCompactTokenCount: options.preCompactTokenCount,
    },
    recoverable: true,
    // compact 内部已经完成最多 3 次旧轮次截断重试；
    // 最终仍超窗时不能再被 auto compact 外层重试放大成 3x3。
    retryable: false,
  });
}

export function createCompactContextExceededFinishError(
  result: RuntimeModelTextResult,
): Error | undefined {
  const rawFinishReason = readRawFinishReason(result.providerMetadata);
  if (
    !isContextExceededFinishReason(result.finishReason, rawFinishReason) &&
    !isCompactEmptyLengthFinish(result)
  ) {
    return undefined;
  }

  return createModelContextExceededFinishError({
    finishReason: result.finishReason,
    rawFinishReason,
  });
}

function isCompactEmptyLengthFinish(result: RuntimeModelTextResult): boolean {
  // GLM/Z.AI compact 可能以 length + 空文本完成，真实含义是没有可保存的 summary；
  // 仅在 compact 路径把它归类为超窗压力，复用已有 prompt-too-long 降输入重试。
  return result.finishReason.trim().toLowerCase() === "length" && result.text.trim().length === 0;
}

export async function persistCompactTimelineEvent(
  runtime: AgentRuntimeInternal,
  type: SessionEventType,
  payload: CompactTimelinePayload,
  traceContext: TraceContext,
  events: SessionEvent[],
): Promise<void> {
  await runtime.persistCompactTimeline(payload, traceContext);
  const event = runtime.createEvent(type, payload, traceContext);
  await runtime.appendEvent(event, traceContext);
  events.push(event);
}

export async function prepareCompactSummaryRequestMessages(
  runtime: AgentRuntimeInternal,
  entriesForSummary: readonly RuntimeMessageEntry[],
  options: {
    aggressiveSummaryTranscript?: boolean;
    archiveReadAvailable?: boolean;
    compactModel: Model;
    compactPrompt: string;
    logProjections?: boolean;
    preservedEntries?: readonly RuntimeMessageEntry[];
    maxRetainedHistoricalMedia?: number;
    modelTraceContext: TraceContext;
    stripMediaForSummary: boolean;
    targetInputBudgetTokens?: number;
    useMidConversationSystem?: boolean;
    useNative: boolean;
  },
): Promise<Pick<ModelRequest, "messages" | "privacyHistory">> {
  // 原因：此前先将 role="tool" 转录为普通 user 并剥掉 toolCallId/toolCalls，再跑媒体滑窗，
  // 导致并行工具截图分组失效、无法关联 file_path 来源，且漏掉附件路径物化。
  // 修复依据：在转录之前先物化路径并执行媒体能力/滑窗投影；需要剥图时先剥图避免误触保护上限。
  const built = buildProviderRequestMessages({
    entries: options.useNative
      ? entriesForSummary
      : [
          ...entriesForSummary,
          { message: { role: "user" as const, content: options.compactPrompt } },
        ],
    applyCacheControl: !options.useNative,
    skipCacheWrite: !options.useNative,
    archiveReadAvailable: options.archiveReadAvailable,
    useMidConversationSystem: options.useMidConversationSystem,
  });
  let messages = built.messages;
  try {
    messages = await projectMessagesWithMediaAttachmentPaths(messages, runtime.artifactStore);
  } catch (error) {
    runtime.logger?.debug("Compact summary media attachment path materialization degraded", {
      event: "compact.request.media_path_materialization_degraded",
      module: "core.runtime",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
  if (options.stripMediaForSummary) {
    const mediaProjection = projectCompactMediaForRetry(messages);
    messages = mediaProjection.messages;
    if (options.logProjections) {
      logCompactMediaRetryProjection(runtime.logger, options.modelTraceContext, mediaProjection);
    }
  }
  const mediaPolicyProjection = projectMessagesForModelMediaPolicy(
    messages,
    options.compactModel.properties.inputFormat,
    {
      allowProtectedMediaOverflow: true,
      latestRealUserMessageIndex: options.useNative
        ? built.diagnostics.latestRealUserMessageIndex
        : -1,
      maxRetainedHistoricalMedia: options.maxRetainedHistoricalMedia,
      preserveLatestUserMedia: options.useNative,
    },
  );
  if (options.logProjections) {
    logMediaCapabilityProjection(
      runtime.logger,
      options.modelTraceContext,
      mediaPolicyProjection.capabilityProjection,
      {
        event: "compact.request.media_capability_projection",
        message: "Compact request media capability projection",
        model: `${options.compactModel.providerId}/${options.compactModel.modelId}`,
      },
    );
    logMediaBudgetProjection(
      runtime.logger,
      options.modelTraceContext,
      mediaPolicyProjection.mediaBudgetProjection,
      {
        event: "compact.request.media_projection",
        message: "Compact request media budget projection",
      },
    );
  }
  // 摘要指令是额外追加的 user，不是新一轮。先在原角色、调用 ID 均完整时
  // 认领历史，再跟踪转录实际保留的消息，不能把转录后的 user 一概当成旧工具结果。
  const projected = mediaPolicyProjection.messages;
  const end = options.preservedEntries?.some(isPrivacyTurnInput)
    ? "before-preserved-turn"
    : privacyHistoryEndIndex(
        options.useNative
          ? built
          : {
              messages: built.messages.slice(0, -1),
              sourceEntries: built.sourceEntries.slice(0, -1),
            },
      );
  const history = selectPrivacyHistory(projected, end);
  if (options.useNative) return { messages: projected, privacyHistory: history };
  const origins: number[] = [];
  const transcript = projectCompactSummaryTranscript(projected, {
    aggressive: options.aggressiveSummaryTranscript,
    targetInputBudgetTokens: options.targetInputBudgetTokens,
    onRetainedMessage: (index) => origins.push(index),
  });
  const privacyHistory = new Map<number, ModelInputMessage>();
  for (const [index, source] of origins.entries()) {
    if (history.has(source)) privacyHistory.set(index, transcript[index]!);
  }
  return { messages: transcript, privacyHistory };
}

export function buildCompactSummaryRequestMessages(
  entriesForSummary: readonly RuntimeMessageEntry[],
  compactPrompt: string,
  options: {
    aggressiveSummaryTranscript?: boolean;
    archiveReadAvailable?: boolean;
    targetInputBudgetTokens?: number;
    useMidConversationSystem?: boolean;
  } = {},
): RunModelTextRequestOptions["messages"] {
  return projectCompactSummaryTranscript(
    buildProviderRequestMessages({
      entries: [
        ...entriesForSummary,
        { message: { role: "user" as const, content: compactPrompt } },
      ],
      applyCacheControl: true,
      skipCacheWrite: true,
      archiveReadAvailable: options.archiveReadAvailable,
      useMidConversationSystem: options.useMidConversationSystem,
    }).messages,
    {
      aggressive: options.aggressiveSummaryTranscript,
      targetInputBudgetTokens: options.targetInputBudgetTokens,
    },
  );
}

export function formatCompactSummaryOrThrow(
  runtime: AgentRuntimeInternal,
  result: RuntimeModelTextResult,
): string {
  if (result.nativeIncomplete)
    throw createCoreError(
      CoreErrorType.ModelError,
      "Native compaction returned no complete window",
      {
        recoverable: true,
        retryable: false,
      },
    );
  const compactToolCalls = runtime.extractToolCallsFromResult(result);
  if (compactToolCalls.length > 0) {
    throw createCoreError(CoreErrorType.ModelError, COMPACT_TOOL_USE_DENIAL_MESSAGE, {
      context: {
        behavior: "deny",
        decisionReason: {
          reason: COMPACT_TOOL_USE_DENIAL_REASON,
          type: "other",
        },
        toolNames: compactToolCalls.map((toolCall) => toolCall.name),
      },
      recoverable: true,
      retryable: false,
    });
  }

  const summary = formatCompactSummary(result.text);
  // 非空也可能是 token 上限截断；提交半份摘要会丢约束并让冷恢复把它当成完整边界。
  if (
    result.finishReason.trim().toLowerCase() === "length" ||
    (result.text.includes("<summary>") && !result.text.includes("</summary>"))
  ) {
    throw createCoreError(CoreErrorType.ModelError, "Compact summary was incomplete", {
      recoverable: true,
      retryable: false,
    });
  }
  if (!summary) {
    throw createCoreError(CoreErrorType.ModelError, "Failed to generate compact summary", {
      recoverable: true,
      retryable: true,
    });
  }
  return summary;
}

export function canUseCompactSummaryTruncationFallback(
  trigger: CompactTrigger,
  reselectExhausted: boolean,
): boolean {
  if (trigger !== CompactTrigger.Auto && trigger !== CompactTrigger.Reactive) {
    return true;
  }
  return reselectExhausted;
}

export function capCompactSummaryMaxOutputTokens(model: Model): number {
  // Compact 是独立执行链，在这里显式选择模型上限与 summary 20K 上限中的较小值。
  const desired = Math.min(
    resolveNormalRequestMaxOutputTokens({
      modelMaxOutputTokens: model.optionSpecs.maxOutputTokens.max,
    }),
    MAX_OUTPUT_TOKENS_FOR_SUMMARY,
  );
  return Math.min(desired, model.optionSpecs.maxOutputTokens.max);
}
