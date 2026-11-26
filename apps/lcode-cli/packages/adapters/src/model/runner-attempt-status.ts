import type { Logger, ModelSpeedFallback, ModelStatusSink } from "@lcode/contracts";
import { classifyModelFailure } from "./failure-classifier.js";
import type { AttemptAdmission } from "./request-admission.js";
import type { AiSdkModelTextRequest } from "./runner-runtime.js";
import {
  createStatusContext,
  modelStatusContextToLogContext,
  publishModelStatus,
} from "./runner-status.js";

export function statusPublishOptions(
  input: {
    logger?: Logger;
    request: AiSdkModelTextRequest;
    statusSink?: ModelStatusSink;
  },
  admission?: AttemptAdmission,
) {
  return {
    logger: input.logger,
    requestStatusSink: input.request.statusSink,
    statusSink: input.statusSink,
    // 本次尝试的准入票据也是它的状态事件汇。
    ...(admission?.ticket === undefined ? {} : { admissionTicket: admission.ticket }),
  };
}

export async function publishRetryScheduledStatus(
  input: {
    logger?: Logger;
    request: AiSdkModelTextRequest;
    statusSink?: ModelStatusSink;
  },
  statusContext: ReturnType<typeof createStatusContext>,
  attempt: number,
  delayMs: number,
  failure: ReturnType<typeof classifyModelFailure>,
  requestHeaders: Record<string, string>,
  responseHeaders: Record<string, string>,
  admission: AttemptAdmission,
  settleAttempt: () => Promise<void> | void,
  speedFallback?: ModelSpeedFallback,
): Promise<void> {
  // 重试事实要等旧路由完成收口。先保留准入票据，供治理器按这次退避结算。
  try {
    await settleAttempt();
  } catch (error) {
    const settlement = classifyModelFailure(error);
    const { baseURL: _baseURL, ...requestContext } = modelStatusContextToLogContext(
      statusContext,
      attempt,
    );
    input.logger?.warn("Model retry blocked by attempt settlement", {
      ...requestContext,
      event: "model.retry.blocked_by_feedback",
      status: "failed",
      originalStatusCode: failure.statusCode,
      originalReason: failure.reason,
      reason: settlement.reason,
      routingCode: settlement.routing?.code,
      routingPhase: settlement.routing?.phase,
      routingScope: settlement.routing?.scope,
      routingDispatch: settlement.routing?.dispatch,
    });
    throw error;
  }
  await publishModelStatus(
    {
      ...statusContext,
      attempt,
      delayMs,
      message: failure.message,
      nextAttempt: attempt + 1,
      reason: failure.retryReason,
      ...(speedFallback ? { speedFallback } : {}),
      requestHeaderCount: Object.keys(requestHeaders).length,
      requestHeaders,
      responseHeaderCount: Object.keys(responseHeaders).length,
      responseHeaders,
      statusCode: failure.statusCode,
      errorCode: failure.code,
      retryAfterMs: failure.retryAfterMs,
      timestamp: new Date().toISOString(),
      type: "model_retry_scheduled",
    },
    statusPublishOptions(input, admission),
  );
  admission.release();
}
