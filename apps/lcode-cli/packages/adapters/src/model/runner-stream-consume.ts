import type { ModelStreamEvent } from "@lcode/contracts";
import { blankStopError } from "./empty-completion-retry.js";
import { type AttemptAdmission } from "./request-admission.js";
import { isIncompleteStop, isSafeEmptyStream } from "./runner-diagnostic-summary.js";
import {
  isBlankStopCompletion,
  isReasoningOnlyStopCompletion,
  isZeroOutputModelCompletion,
} from "./runner-diagnostics.js";
import { publishModelStatus, publishModelTelemetryMilestone } from "./runner-status.js";
import { readNextWithStreamIdleTimeout } from "./stream-idle-timeout.js";

import { statusPublishOptions } from "./runner-attempt-status.js";
import type { ModelRunnerRetryState } from "./runner-request-state.js";
import { compactDirectToolCallCommitEvent } from "./runner-stream-boundary.js";
import { handleStreamChunk } from "./runner-stream-chunk.js";
import {
  observeVisibleStreamEvent,
  publishVisibleMilestones,
} from "./runner-stream-observation.js";
import type { StreamAttemptState, StreamRunnerInput } from "./runner-stream-state.js";

type AttemptState = Pick<
  StreamAttemptState,
  | "resolved"
  | "attempt"
  | "attemptRequest"
  | "retryBudgetAttempt"
  | "startedAt"
  | "streamIdleTimeoutMs"
  | "emittedEvent"
  | "emittedRetryBoundaryEvent"
  | "emittedError"
  | "retryScheduledFromStreamChunk"
  | "pendingRetrySafeEvents"
  | "diagnostics"
  | "heldEmptyStop"
  | "attemptAbortController"
  | "statusContext"
  | "toolCallAssembler"
  | "streamIterator"
  | "streamReachedNaturalEnd"
  | "attemptFailed"
  | "awaitIteratorClose"
  | "requestHeaders"
  | "requestHeaderCount"
  | "timeToFirstProviderEventMs"
  | "timeToFirstContentMs"
  | "timeToFirstTextMs"
  | "streamMaxIdleMs"
  | "streamStallCount"
  | "streamOutputCommitted"
>;
type RetryState = Pick<ModelRunnerRetryState, "emptyCompletionRetryCount" | "pendingRetryYield">;

export async function* consumeStreamAttempt(
  input: StreamRunnerInput,
  retryState: RetryState,
  state: AttemptState,
  admission: AttemptAdmission,
  repairThinkingSignatureRejection: (error: unknown) => boolean,
  closeAttemptBeforeRetryYield: () => Promise<void>,
): AsyncGenerator<ModelStreamEvent> {
  while (true) {
    // prepare 已创建 iterator；唯一清理 owner 只在终止或重试退出路径置空。
    const next = await readNextWithStreamIdleTimeout(state.streamIterator!, {
      abortController: state.attemptAbortController.controller,
      onTimeout: async (error) => {
        state.streamStallCount += 1;
        state.streamMaxIdleMs = Math.max(state.streamMaxIdleMs, error.idleMs);
        await publishModelStatus(
          {
            ...state.statusContext,
            attempt: state.attempt,
            idleMs: error.idleMs,
            message: error.message,
            requestHeaderCount: state.requestHeaderCount,
            requestHeaders: state.requestHeaders,
            timeoutMs: error.timeoutMs,
            timestamp: new Date().toISOString(),
            type: "model_stream_stalled",
          },
          statusPublishOptions(input, admission),
        );
      },
      timeoutMs: state.streamIdleTimeoutMs,
    });
    if (next.done) {
      state.streamReachedNaturalEnd = true;
      break;
    }
    if (state.timeToFirstProviderEventMs === undefined) {
      state.timeToFirstProviderEventMs = Date.now() - state.startedAt;
      await publishModelTelemetryMilestone(
        {
          ...state.statusContext,
          attempt: state.attempt,
          elapsedMs: state.timeToFirstProviderEventMs,
          timestamp: new Date(state.startedAt + state.timeToFirstProviderEventMs).toISOString(),
          type: "model_first_provider_event",
        },
        { logger: input.logger, statusSink: input.statusSink },
      );
    }

    let event: Awaited<ReturnType<typeof handleStreamChunk>>;
    try {
      event = await handleStreamChunk({
        apiKeyAttempt: state.resolved.apiKeyAttempt,
        admission,
        attempt: state.attempt,
        chunk: next.value,
        diagnostics: state.diagnostics,
        emittedRetryBoundaryEvent: state.emittedRetryBoundaryEvent,
        beforeRetryYieldEvaluation: closeAttemptBeforeRetryYield,
        input: {
          ...input,
          request: state.attemptRequest,
          resolved: state.resolved,
        },
        pendingRetrySafeEvents: state.pendingRetrySafeEvents,
        requestAbortSignal: input.request.abortSignal,
        requestHeaderCount: state.requestHeaderCount,
        requestHeaders: state.requestHeaders,
        repairThinkingSignatureRejection,
        retryBudgetAttempt: state.retryBudgetAttempt,
        startedAt: state.startedAt,
        statusContext: state.statusContext,
        toolCallAssembler: state.toolCallAssembler,
      });
    } catch (error) {
      const directToolCommit = compactDirectToolCallCommitEvent(input.request, next.value);
      if (directToolCommit) {
        // 完整 direct tool-call 已是 provider 事件；name/input 校验即使抛错，
        // 也不能让 adapter 当作首事件前失败再次 SSE 重放。
        state.emittedRetryBoundaryEvent = true;
        for (const pendingEvent of state.pendingRetrySafeEvents.splice(0)) {
          state.emittedEvent = true;
          yield pendingEvent;
        }
        // 无 raw message-block provenance 的 provider 可能直接给完整 tool-call。
        // 先把 inferred block stop 交给隐藏 collector，再传播校验错误，避免 HTTP 重放。
        state.emittedEvent = true;
        yield directToolCommit;
      }
      throw error;
    }
    // 空白终态只允许紧跟自然 EOF。后到的业务错误由原错误链路优先裁决。
    if (state.heldEmptyStop && state.heldEmptyStop.kind !== "reasoning" && !event.emittedError)
      throw blankStopError();
    const finish = event.visibleEvents.find((entry) => entry.type === "finish");
    if (finish && !event.emittedError && !input.request.preserveProviderStreamBoundaries) {
      const { diagnostics } = state;
      const stop = {
        finishReason: diagnostics.finishReason,
        rawFinishReason: diagnostics.rawFinishReason,
        reasoningLength: diagnostics.reasoningDeltaChars,
        nonWhitespaceTextLength: diagnostics.nonWhitespaceTextChars,
        toolCallCount: diagnostics.toolCallCount,
      };
      const zeroOutput = isZeroOutputModelCompletion({
        ...stop,
        textLength: diagnostics.textDeltaChars,
        usage: diagnostics.usage,
      });
      // 已交给 Core 的同一段续写共享空答预算，即使后续异常结束的用量为零也不能再重发。
      const incomplete =
        input.request.emptyStopContinuation &&
        zeroOutput &&
        isIncompleteStop(stop.finishReason, stop.rawFinishReason);
      if (
        !state.emittedRetryBoundaryEvent &&
        (incomplete ||
          (isBlankStopCompletion(input.request, stop) && !diagnostics.hasUnexpectedStop)) &&
        isSafeEmptyStream(diagnostics)
      ) {
        if (typeof stop.rawFinishReason === "string") {
          finish.providerMetadata = {
            ...finish.providerMetadata,
            rawFinishReason: stop.rawFinishReason,
          };
        }
        state.heldEmptyStop = { kind: incomplete ? "incomplete" : "blank", finish };
      } else if (isReasoningOnlyStopCompletion(stop)) {
        state.heldEmptyStop = { kind: "reasoning", finish };
      }
      // finish 会把已缓存的 start 一并刷给 core；暂存到自然 EOF，避免重试的前奏外泄。
      if (state.heldEmptyStop || zeroOutput) event.visibleEvents.length = 0;
    }
    state.emittedError = state.emittedError || event.emittedError;
    state.emittedEvent = state.emittedEvent || event.emittedEvent;
    state.emittedRetryBoundaryEvent =
      state.emittedRetryBoundaryEvent || event.emittedRetryBoundaryEvent;

    if (event.retryScheduled) {
      // SSE error chunk 的 retry 是正常控制流，不会进入 catch；
      // 若不显式标记失败，finally 会跳过旧 attempt 的 iterator/tee 清理。
      // 下一次物理请求必须等待本轮 abort 与有界清理后才能启动。
      state.attemptFailed = true;
      state.awaitIteratorClose = true;
      state.retryScheduledFromStreamChunk = true;
      retryState.pendingRetryYield = event.deferredRetryYield;
      break;
    }
    if (event.terminalError) {
      throw event.terminalError;
    }
    if (event.visibleEvents.length > 0) {
      for (const visibleEvent of event.visibleEvents) {
        const observation = observeVisibleStreamEvent(visibleEvent, Date.now() - state.startedAt);
        await publishVisibleMilestones(input, state, observation);
        state.streamOutputCommitted = state.streamOutputCommitted || observation.outputCommitted;
        yield visibleEvent;
      }
    }
  }
}
