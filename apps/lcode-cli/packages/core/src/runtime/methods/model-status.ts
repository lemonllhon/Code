import { SessionEventType, traceContextToLogContext } from "../deps.js";
import type {
  ModelNetworkStatusEvent,
  ModelStatusSink,
  ModelStreamRecoveryStatus,
  SessionEvent,
  TraceContext,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";

interface ModelStatusSinkOptions {
  waitPreparation?: import("./model-wait-preparation.js").ModelWaitPreparation;
  onStatus?: (event: ModelNetworkStatusEvent) => void;
  streamRecovery?: ModelStreamRecoveryStatus;
}

export function createModelStatusSink(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
  events: SessionEvent[],
  options: ModelStatusSinkOptions = {},
): ModelStatusSink {
  return {
    publish: async (statusEvent: ModelNetworkStatusEvent): Promise<void> => {
      const eventPayload = options.streamRecovery
        ? { ...statusEvent, streamRecovery: options.streamRecovery }
        : statusEvent;
      options.onStatus?.(eventPayload);
      if (
        eventPayload.type === "model_request_failed" ||
        eventPayload.type === "model_request_completed"
      )
        options.waitPreparation?.cancel(eventPayload.requestId);
      this.logModelNetworkStatus(eventPayload, traceContext);
      const event = this.createEvent(
        SessionEventType.ModelNetworkStatus,
        eventPayload,
        traceContext,
      );
      await this.appendEvent(event, traceContext);
      events.push(event);
      // 先完成 started 事件的分配和发布。等待摘要不能越过请求归属边界。
      if (
        eventPayload.type === "model_request_started" &&
        (!eventPayload.querySource || eventPayload.querySource === "main_turn")
      )
        options.waitPreparation?.start(eventPayload.requestId);
    },
  };
}

export function logModelNetworkStatus(
  this: AgentRuntimeInternal,
  statusEvent: ModelNetworkStatusEvent,
  traceContext: TraceContext,
): void {
  const baseContext = {
    ...traceContextToLogContext(traceContext),
    attempt: statusEvent.attempt,
    toolCallId: statusEvent.toolCallId,
    maxAttempts: statusEvent.maxAttempts,
    modelId: statusEvent.modelId,
    providerId: statusEvent.providerId,
    providerKind: statusEvent.providerKind,
    requestId: statusEvent.requestId,
    streamRecoveryAnchorId: statusEvent.streamRecovery?.anchorId,
    streamRecoveryFromRequestId: statusEvent.streamRecovery?.recoveredFromRequestId,
    streamRecoveryMaxRetries: statusEvent.streamRecovery?.maxRetries,
    streamRecoveryRetryNumber: statusEvent.streamRecovery?.retryNumber,
    transport: statusEvent.transport,
  };

  switch (statusEvent.type) {
    case "model_request_queued":
      this.logger?.debug("Model network request queued for admission", {
        ...baseContext,
        event: "model.network.queued",
        module: "core.runtime",
        status: "waiting",
      });
      return;

    case "model_request_admitted":
      this.logger?.debug("Model network request admitted", {
        ...baseContext,
        event: "model.network.admitted",
        module: "core.runtime",
        queuedMs: statusEvent.queuedMs,
        status: "started",
      });
      return;

    case "model_request_started":
      this.logger?.debug("Model network request started", {
        ...baseContext,
        event: "model.network.started",
        module: "core.runtime",
        status: "started",
      });
      return;

    case "model_request_completed":
      this.logger?.info("Model network request completed", {
        ...baseContext,
        durationMs: statusEvent.durationMs,
        event: "model.network.completed",
        finishReason: statusEvent.finishReason,
        module: "core.runtime",
        status: "completed",
      });
      return;

    case "model_request_failed": {
      // 原因：同一主动取消已是正常生命周期事实，不能在 Core 再放大成网络故障。
      const cancelled = statusEvent.reason === "cancelled";
      this.logger?.[cancelled ? "info" : "warn"](
        cancelled ? "Model network request cancelled" : "Model network request failed",
        {
          ...baseContext,
          durationMs: statusEvent.durationMs,
          event: cancelled ? "model.network.cancelled" : "model.network.failed",
          module: "core.runtime",
          reason: statusEvent.reason,
          retryable: statusEvent.retryable,
          status: statusEvent.reason === "cancelled" ? "cancelled" : "failed",
          statusCode: statusEvent.statusCode,
          streamOutputCommitted: statusEvent.streamOutputCommitted,
          errorCode: statusEvent.errorCode,
        },
      );
      return;
    }

    case "model_retry_scheduled":
      this.logger?.warn("Model network retry scheduled", {
        ...baseContext,
        delayMs: statusEvent.delayMs,
        event: "model.network.retry_scheduled",
        module: "core.runtime",
        nextAttempt: statusEvent.nextAttempt,
        reason: statusEvent.reason,
        status: "waiting",
        statusCode: statusEvent.statusCode,
        errorCode: statusEvent.errorCode,
      });
      return;

    case "model_stream_stalled":
      this.logger?.warn("Model network stream stalled", {
        ...baseContext,
        event: "model.network.stream_stalled",
        idleMs: statusEvent.idleMs,
        module: "core.runtime",
        status: "waiting",
        timeoutMs: statusEvent.timeoutMs,
      });
  }
}
