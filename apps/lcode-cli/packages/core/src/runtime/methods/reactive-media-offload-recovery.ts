import { traceContextToLogContext } from "../deps.js";
import { estimateMessageMediaTokens } from "../../compact/media-token-estimate.js";
import { isModelContextExceededError, isModelMediaTooLargeError } from "../helpers/model-errors.js";
import { mediaRequestBytes } from "../helpers/media-sliding-window.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { closeRetryYieldRecoveryStepIfNeeded } from "./turn-model-step-failover.js";
import type { ModelStepExecution, ModelStepOptions } from "./turn-model-step-types.js";

const MAX_MEDIA_TOO_LARGE_OFFLOAD_RETRIES = 2;
const CONTEXT_EXCEEDED_MIN_HISTORICAL_MEDIA_TOKENS = 2_400;
const CONTEXT_EXCEEDED_MIN_HISTORICAL_MEDIA_WINDOW_RATIO = 0.05;

/**
 * 原因：此前仅对 413/media_too_large 做至多 1 次减半降载，遇严格限图或视觉 token 撑爆上下文窗口
 * （返回 ModelContextExceeded）时无法卸清历史媒体，导致直接跌入被动压缩并在保留尾携带旧图反复撞熔断。
 * 修复依据：413/媒体超限允许最多 2 次有界渐进降载（减半 → 0）；ModelContextExceeded 且本次请求
 * 携带显著历史媒体时，先执行 1 次历史媒体清零降载重试，不触碰规范 MessageHistory 与 SessionStore。
 */
export async function tryReactiveMediaOffloadRecovery(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: ModelStepOptions,
  execution: ModelStepExecution,
  input: {
    error: unknown;
    failedRequestId?: string;
    partialText: string;
    safe: boolean;
  },
): Promise<boolean> {
  const isMediaTooLarge = isModelMediaTooLargeError(input.error);
  const isContextExceeded = !isMediaTooLarge && isModelContextExceededError(input.error);
  if (!isMediaTooLarge && !isContextExceeded) return false;
  const sentMediaCount = execution.requestMediaCount ?? 0;
  if (
    !input.safe ||
    input.partialText.length > 0 ||
    sentMediaCount <= 0 ||
    state.turnAbortSignal.aborted
  ) {
    return false;
  }

  const protectedCount = countProtectedLatestUserMedia(
    options.messages,
    options.latestRealUserMessageIndex,
  );
  const historicalSentCount = Math.max(0, sentMediaCount - protectedCount);
  if (historicalSentCount <= 0) {
    return false;
  }

  if (isMediaTooLarge) {
    const attemptCount = state.reactiveMediaOffloadRetryCount ?? 0;
    if (attemptCount >= MAX_MEDIA_TOO_LARGE_OFFLOAD_RETRIES) return false;
    const nextHistoricalCap = attemptCount === 0 ? Math.floor(historicalSentCount / 2) : 0;
    state.reactiveMediaOffloadRetryCount = attemptCount + 1;
    state.maxRetainedHistoricalMedia = nextHistoricalCap;

    runtime.logger?.info(
      "Provider rejected media payload; offloading older historical media for bounded retry",
      {
        ...traceContextToLogContext(execution.modelTraceContext),
        errorMessage: input.error instanceof Error ? input.error.message : String(input.error),
        event: "model.request.media_offload.reactive_retry",
        historicalSentCount,
        modelId: execution.model.modelId,
        module: "core.runtime",
        nextHistoricalCap,
        protectedCount,
        providerId: execution.model.providerId,
        requestId: input.failedRequestId,
        retryCount: state.reactiveMediaOffloadRetryCount,
      },
    );
  } else {
    if (state.reactiveContextMediaOffloadAttempted) return false;
    const estimatedHistoricalMediaTokens = estimateHistoricalMediaTokens(
      options.messages,
      options.latestRealUserMessageIndex,
    );
    const windowThreshold = Math.floor(
      execution.executionContextWindow * CONTEXT_EXCEEDED_MIN_HISTORICAL_MEDIA_WINDOW_RATIO,
    );
    if (
      historicalSentCount < 2 &&
      estimatedHistoricalMediaTokens < CONTEXT_EXCEEDED_MIN_HISTORICAL_MEDIA_TOKENS &&
      estimatedHistoricalMediaTokens < windowThreshold
    ) {
      return false;
    }
    state.reactiveContextMediaOffloadAttempted = true;
    state.maxRetainedHistoricalMedia = 0;

    runtime.logger?.info(
      "Context window exceeded with retained historical media; offloading historical media before compaction",
      {
        ...traceContextToLogContext(execution.modelTraceContext),
        errorMessage: input.error instanceof Error ? input.error.message : String(input.error),
        estimatedHistoricalMediaTokens,
        event: "model.request.media_offload.context_exceeded_retry",
        historicalSentCount,
        modelId: execution.model.modelId,
        module: "core.runtime",
        nextHistoricalCap: 0,
        protectedCount,
        providerId: execution.model.providerId,
        requestId: input.failedRequestId,
      },
    );
  }

  await closeRetryYieldRecoveryStepIfNeeded.call(runtime, state, {
    assistantCreatedAt: execution.assistantCreatedAt,
    assistantMessageId: execution.assistantMessageId,
    failedStepClosed: false,
    finish: "user_media_input_recovered",
    model: execution.model,
    modelTraceContext: execution.modelTraceContext,
  });
  return true;
}

function estimateHistoricalMediaTokens(
  messages: ModelStepOptions["messages"],
  latestRealUserMessageIndex: number | undefined,
): number {
  let total = 0;
  for (let index = 0; index < messages.length; index += 1) {
    if (index === latestRealUserMessageIndex) continue;
    const message = messages[index];
    if (!message) continue;
    total += estimateMessageMediaTokens(message.content);
  }
  return total;
}

function countProtectedLatestUserMedia(
  messages: ModelStepOptions["messages"],
  latestRealUserMessageIndex: number | undefined,
): number {
  if (
    latestRealUserMessageIndex === undefined ||
    latestRealUserMessageIndex < 0 ||
    latestRealUserMessageIndex >= messages.length
  ) {
    return 0;
  }
  const latest = messages[latestRealUserMessageIndex];
  if (!latest || !Array.isArray(latest.content)) return 0;
  return latest.content.reduce((count, block) => count + (mediaRequestBytes(block) > 0 ? 1 : 0), 0);
}
