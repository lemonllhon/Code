import { traceContextToLogContext } from "../deps.js";
import { isModelMediaTooLargeError } from "../helpers/model-errors.js";
import { mediaRequestBytes } from "../helpers/media-sliding-window.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { closeRetryYieldRecoveryStepIfNeeded } from "./turn-model-step-failover.js";
import type { ModelStepExecution, ModelStepOptions } from "./turn-model-step-types.js";

/**
 * 当供应商因图片数超限或 413 媒体体积过大拒绝请求时，在原派发预算内按从旧到新额外卸载一批历史媒体并受控重试 1 次。
 * 不触碰 SessionStore 与 MessageHistory 原始条目，禁止无限静默重发。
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
  if (!isModelMediaTooLargeError(input.error)) return false;
  const sentMediaCount = execution.requestMediaCount ?? 0;
  if (
    !input.safe ||
    input.partialText.length > 0 ||
    sentMediaCount <= 0 ||
    (state.reactiveMediaOffloadRetryCount ?? 0) >= 1 ||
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

  const nextHistoricalCap = Math.floor(historicalSentCount / 2);
  state.reactiveMediaOffloadRetryCount = (state.reactiveMediaOffloadRetryCount ?? 0) + 1;
  state.maxRetainedHistoricalMedia = nextHistoricalCap;

  runtime.logger?.info("Provider rejected media payload; offloading older historical media for 1 retry", {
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
  });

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
