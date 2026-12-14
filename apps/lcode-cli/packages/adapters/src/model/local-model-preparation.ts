import {
  beginLocalTurnPreparation,
  hasLocalTurnPreparationObserver,
  type ModelToolChoice,
  type TraceContext,
} from "@lcode/contracts";
import { createProviderNetworkObservation } from "@lcode/provider-node/network";
import type { LocalTtftRequestPreparationDetail } from "@lcode/shared";
import { runWithAnthropicToolChoiceNone } from "./model-request-body-fetch.js";

interface PreparationRequest {
  traceContext?: TraceContext;
  abortSignal?: AbortSignal;
  toolChoice?: ModelToolChoice;
}
type Outcome = "completed" | "failed" | "cancelled";

/** 两种 Runner 共用原 attempt 的观测接线，不拥有业务调用或清理状态。 */
export function invokeObservedModel<T>(
  attempt: {
    attemptRequest: PreparationRequest;
    resolved?: { providerKind?: string };
    statusContext: { requestId: string };
    finishAdapterPreparation?: (outcome?: Outcome) => void;
    networkObservation?: ReturnType<typeof createModelNetworkObservation>;
  },
  invoke: () => T,
): T {
  attempt.finishAdapterPreparation?.();
  attempt.networkObservation = createModelNetworkObservation(
    attempt.attemptRequest,
    attempt.statusContext.requestId,
  );
  const run = () =>
    runWithAnthropicToolChoiceNone(
      attempt.resolved?.providerKind === "anthropic" &&
        attempt.attemptRequest.toolChoice === "none",
      invoke,
    );
  return attempt.networkObservation ? attempt.networkObservation.run(run) : run();
}

export function beginModelPreparation(
  request: PreparationRequest,
  detail: LocalTtftRequestPreparationDetail,
  requestId?: string,
) {
  return beginLocalTurnPreparation(request.traceContext ?? {}, "request_assembly", detail, {
    requestId,
  });
}

export function measureModelPreparation<T>(
  request: PreparationRequest,
  detail: LocalTtftRequestPreparationDetail,
  run: () => Promise<T>,
  requestId?: string,
): Promise<T> {
  if (!hasLocalTurnPreparationObserver(request.traceContext)) return run();
  const finish = beginModelPreparation(request, detail, requestId);
  let pending: Promise<T>;
  try {
    pending = run();
  } catch (error) {
    finish(request.abortSignal?.aborted ? "cancelled" : "failed");
    throw error;
  }
  return pending.then(
    (result) => {
      finish();
      return result;
    },
    (error) => {
      finish(request.abortSignal?.aborted ? "cancelled" : "failed");
      throw error;
    },
  );
}

/** 只借用原 recorder；关闭采集时不创建 ALS scope 或订阅 Undici。 */
export function createModelNetworkObservation(request: PreparationRequest, requestId: string) {
  if (!hasLocalTurnPreparationObserver(request.traceContext)) return undefined;
  const begin = (detail: LocalTtftRequestPreparationDetail) =>
    beginLocalTurnPreparation(request.traceContext ?? {}, "request_assembly", detail, {
      requestId,
    });
  const finishSdk = begin("sdk_prepare");
  let finishNetwork: ReturnType<typeof begin> | undefined;
  let finishWait: ReturnType<typeof begin> | undefined;
  let sent = false;
  const scope = createProviderNetworkObservation(requestId, (event) => {
    if (event === "network_prepare") {
      finishSdk();
      finishNetwork = begin("network_prepare");
    } else if (event === "transport_dispatch") {
      finishNetwork?.();
      begin("transport_dispatch")();
      finishWait = begin("http_send_wait");
    } else {
      sent = true;
      finishWait?.();
      begin("http_send")();
    }
  });
  return {
    run: scope.run,
    finish(outcome: Outcome = request.abortSignal?.aborted ? "cancelled" : "completed") {
      scope.finish();
      finishSdk(outcome);
      finishNetwork?.(outcome);
      // mock/其他 backend 没有真实发送事件：保留未观测，不能把 response 当成首字节发送。
      if (sent || outcome !== "completed") finishWait?.(outcome);
    },
  };
}
