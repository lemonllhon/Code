import { ModelFailureReason as ModelFailureReasonValue } from "@lcode/contracts";
import { type AttemptAdmission } from "./request-admission.js";
import { publishModelStatus } from "./runner-status.js";

import { statusPublishOptions } from "./runner-attempt-status.js";
import { closeStreamIteratorBestEffort } from "./runner-stream-cleanup.js";
import type { StreamAttemptState, StreamRunnerInput } from "./runner-stream-state.js";

type AttemptState = Pick<
  StreamAttemptState,
  | "attempt"
  | "startedAt"
  | "emittedError"
  | "attemptAbortController"
  | "statusContext"
  | "streamIterator"
  | "streamReachedNaturalEnd"
  | "attemptFailed"
  | "primaryFailureError"
  | "awaitIteratorClose"
  | "terminalStatusPublished"
  | "result"
  | "requestHeaders"
  | "requestHeaderCount"
  | "streamOutputCommitted"
  | "resolved"
>;

export async function closeAttemptBeforeRetryYield(
  input: Pick<StreamRunnerInput, "logger">,
  state: AttemptState,
): Promise<void> {
  // 先结束外层 iterator 和 SDK tee，让 transport 的物理结束进入原反馈队列。
  if (state.streamIterator && !state.streamReachedNaturalEnd) {
    state.attemptFailed = true;
    state.awaitIteratorClose = true;
    if (!state.attemptAbortController.signal.aborted) {
      state.attemptAbortController.controller.abort(
        new Error("Model stream attempt yielded before its retry."),
      );
    }
    await closeStreamIteratorBestEffort(state.streamIterator, {
      abortReason: state.attemptAbortController.signal.reason,
      attempt: state.attempt,
      logger: input.logger,
      primaryError: state.primaryFailureError,
      result: state.result,
      statusContext: state.statusContext,
    });
    state.streamIterator = undefined;
  }
  await state.resolved.apiKeyAttempt?.release();
}

export async function cleanupStreamAttempt(
  input: Pick<StreamRunnerInput, "logger" | "request" | "statusSink">,
  state: AttemptState,
  admission: AttemptAdmission,
): Promise<void> {
  const cleanupOptions = {
    abortReason: state.attemptAbortController.signal.reason,
    attempt: state.attempt,
    logger: input.logger,
    primaryError: state.primaryFailureError,
    statusContext: state.statusContext,
  };
  try {
    if (
      !state.streamReachedNaturalEnd &&
      (state.attemptFailed || input.request.preserveProviderStreamBoundaries === true)
    ) {
      // 普通 stream 的 429 retry 失败若不进入本清理分支，
      // AI SDK fullStream tee 会持有旧 provider 请求，连续重试会让后续物理请求卡在发送前。
      // 失败 attempt 必须无条件中止并释放；普通 consumer 主动提前结束仍保持原语义。
      if (!state.attemptAbortController.signal.aborted) {
        state.attemptAbortController.controller.abort(
          new Error("Model stream attempt ended before natural EOF."),
        );
      }
      if (!state.attemptFailed && !state.terminalStatusPublished && !state.emittedError) {
        // consumer 侧的校验异常只会触发 AsyncIteratorClose，不会回到上面的 catch；
        // 将已启动的物理请求收口为 cancelled，避免 fallback 前遗留悬空 started 状态。
        const completedAt = Date.now();
        await publishModelStatus(
          {
            ...state.statusContext,
            attempt: state.attempt,
            durationMs: completedAt - state.startedAt,
            message: "Model stream consumer closed before natural EOF.",
            reason: ModelFailureReasonValue.Cancelled,
            requestHeaderCount: state.requestHeaderCount,
            requestHeaders: state.requestHeaders,
            retryable: false,
            errorCode: "model_request_cancelled",
            errorPhase: "stream",
            exceptionType: "AbortError",
            streamOutputCommitted: state.streamOutputCommitted,
            timestamp: new Date(completedAt).toISOString(),
            type: "model_request_failed",
          },
          statusPublishOptions(input, admission),
        );
      }
      if (state.attemptFailed && state.awaitIteratorClose) {
        await closeStreamIteratorBestEffort(state.streamIterator, {
          ...cleanupOptions,
          abortReason: state.attemptAbortController.signal.reason,
          result: state.result,
        });
      } else {
        void closeStreamIteratorBestEffort(state.streamIterator, {
          ...cleanupOptions,
          abortReason: state.attemptAbortController.signal.reason,
        });
      }
    } else if (state.attemptAbortController.signal.aborted) {
      // 普通 main 保留既有生命周期：只有 caller/idle 已经 abort 时才 best-effort 关闭 iterator。
      void closeStreamIteratorBestEffort(state.streamIterator, {
        ...cleanupOptions,
        abortReason: state.attemptAbortController.signal.reason,
      });
    }
  } finally {
    state.attemptAbortController.cleanup();
    // 路由反馈失败也必须归还进程内的准入槽位。
    admission.release();
    await state.resolved.apiKeyAttempt?.release();
  }
}
