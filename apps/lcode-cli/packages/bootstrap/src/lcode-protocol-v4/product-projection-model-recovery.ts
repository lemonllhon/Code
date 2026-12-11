// 模型请求重试、断流恢复与 active-turn 准入，不改变统计事实来源。
// host 是 ProductProjection 原实例的窄借用视图；函数不持有副本或另建 owner。
import type {
  ModelNetworkStatusPayload,
  SessionEvent,
  StreamRecoveryRetryStartedPayload,
  StreamRecoveryStartedPayload,
} from "@lcode/contracts";
import {
  sessionSpeedFallbackSchema,
  type ApiRetryState,
  type ConversationDelta,
} from "@lcode/shared/lcode-protocol-v4";
import { isSessionModelQuerySource } from "./model-output-statistics.js";
import {
  clearApiRetryAndNonCompactActivity,
  waitingForModelActivityPatch,
} from "./product-projection-activity.js";
import { positiveInteger } from "./product-projection-model-config.js";
import { closeStreamingRows } from "./product-projection-model-stream.js";
import { ms } from "./product-projection-rows.js";
import { controlPatch, isRunning } from "./product-projection-session.js";
import type { ProductProjectionState } from "./product-projection-state.js";
import { closeOpenToolRows } from "./product-projection-tool-lifecycle.js";

type ModelNetworkStatusHost = Pick<
  ProductProjectionState,
  | "snapshot"
  | "currentTurnId"
  | "rowIndexById"
  | "streamingTextRowId"
  | "streamingReasoningRowId"
  | "contextWindowState"
>;

type StreamRecoveryTailDiscardedHost = Pick<
  ProductProjectionState,
  | "snapshot"
  | "rowIndexById"
  | "streamingTextRowId"
  | "streamingReasoningRowId"
  | "toolRowIdByCallId"
  | "openForegroundToolCallIds"
  | "fileToolInputPreviewByCallId"
  | "currentTurnId"
>;

type SetApiRetryHost = Pick<ProductProjectionState, "snapshot">;

// ── 流式输出 ──

export function onModelNetworkStatus(
  host: ModelNetworkStatusHost,
  event: SessionEvent,
): ConversationDelta[] {
  if (!acceptsActiveModelEvent(host, event)) return [];
  const payload = event.payload as ModelNetworkStatusPayload;
  // 辅助标题/记忆请求可与前台并发，不能把它们的重试或完成投影成会话重连。
  if (!isSessionModelQuerySource(payload.querySource)) return [];
  switch (payload.type) {
    case "model_retry_scheduled": {
      const attempt = positiveInteger(payload.attempt, 1);
      const maxAttempts = Math.max(positiveInteger(payload.maxAttempts, attempt + 1), attempt + 1);
      return setApiRetry(host, {
        attempt,
        maxAttempts,
        nextRetryAt: ms(event) + nonNegativeInteger(payload.delayMs, 0),
        reasonCode: modelRetryReasonCode(payload.reason),
      });
    }
    case "model_request_started": {
      const activityPatch = waitingForModelActivityPatch(host, ms(event));
      if (
        host.snapshot.control.stopState === "stopping" &&
        isSessionModelQuerySource(payload.querySource) &&
        String(event.sessionId) === host.snapshot.sessionId
      ) {
        // 模型切换只取消旧请求，同轮的新请求是明确恢复边界，不能继承停止展示。
        return [
          ...closeStreamingRows(host, "interrupted"),
          {
            op: "state.updated",
            patch: controlPatch(host, {
              stopState: "stoppable",
              apiRetry: null,
              ...activityPatch,
            }),
          },
        ];
      }
      if (payload.streamRecovery) {
        const nextRetry = streamRecoveryApiRetry(
          payload.streamRecovery.retryNumber,
          payload.streamRecovery.maxRetries,
          ms(event),
          host.snapshot.control.apiRetry?.reasonCode ?? "fault.network.sseDisconnected",
        );
        const retryChanged = !sameApiRetry(host.snapshot.control.apiRetry, nextRetry);
        if (!retryChanged && !activityPatch) return [];
        return [
          {
            op: "state.updated",
            patch: controlPatch(host, {
              ...(retryChanged ? { apiRetry: nextRetry } : {}),
              ...activityPatch,
            }),
          },
        ];
      }
      // adapter attempt=2+ 只说明重试请求已发出，不代表连接恢复；
      // 保持当前重试状态，等首个有效 text/reasoning/tool 进展再清理，避免标签闪退。
      const clearRetry =
        positiveInteger(payload.attempt, 1) <= 1 && host.snapshot.control.apiRetry !== null;
      if (!clearRetry && !activityPatch) return [];
      return [
        {
          op: "state.updated",
          patch: controlPatch(host, {
            ...(clearRetry ? { apiRetry: null } : {}),
            ...activityPatch,
          }),
        },
      ];
    }
    case "model_request_completed": {
      const deltas = clearApiRetryAndNonCompactActivity(host, {
        clearApiRetry: true,
        clearActivity: true,
      });
      const speedFallback = projectSpeedFallback(host, event, payload);
      if (speedFallback) deltas.push(speedFallback);
      return deltas;
    }
    case "model_request_failed":
      if (
        payload.reason === "cancelled" &&
        !payload.retryable &&
        isSessionModelQuerySource(payload.querySource) &&
        String(event.sessionId) === host.snapshot.sessionId &&
        (!host.snapshot.usage.modelOutput ||
          host.snapshot.usage.modelOutput.activeRequestId === payload.requestId)
      ) {
        // 实测 stop 已在毫秒内取消模型，但千余个 reasoning part 的持久化延迟了
        // TurnComplete。先收口实时流与停止展示，整轮/lease 仍等真实收尾，不伪造完成。
        return [
          ...closeStreamingRows(host, "interrupted", { retainForQueuedDeltas: true }),
          {
            op: "state.updated",
            patch: controlPatch(host, {
              stopState: "stopping",
              apiRetry: null,
              ...(host.snapshot.control.activity?.phase !== "compacting"
                ? { activity: undefined }
                : {}),
            }),
          },
        ];
      }
      return payload.retryable
        ? []
        : clearApiRetryAndNonCompactActivity(host, {
            clearApiRetry: true,
            clearActivity: true,
          });
    // 根因：runner-stream-observation 在 reasoning_start/text_start/tool_input_start（尚无可见字符）
    // 即发布 model_first_content，提前清除 waitingForModel 会让 UI 出现空白塌陷或回闪旧工具。
    // 修复依据：仅作为遥测里程碑忽略，待真正可见的 ModelStreaming / ToolCall / 完成事件清除等待态。
    case "model_first_content":
    case "model_first_text":
    case "model_stream_stalled":
    case "model_first_provider_event":
    // 准入等待的两端是 runtime 观测，不是 UI 状态：
    // 不映射成重试/等待标签。
    case "model_request_queued":
    case "model_request_admitted":
      return [];
  }
}

function projectSpeedFallback(
  host: Pick<ModelNetworkStatusHost, "snapshot" | "currentTurnId">,
  event: SessionEvent,
  payload: Extract<ModelNetworkStatusPayload, { type: "model_request_completed" }>,
): ConversationDelta | undefined {
  const config = host.snapshot.config;
  const previous = config.speedFallback;
  const turnId = event.turnId;
  const selection = config.modelSelection;
  const fallback = payload.speedFallback;
  // 只有当前主轮次实际发出的模型档位可调整草稿，侧路和旧轮次事件可能迟到。
  if (
    !fallback ||
    !turnId ||
    String(turnId) !== host.currentTurnId ||
    payload.querySource !== "main_turn" ||
    host.snapshot.control.stopState === "stopping" ||
    selection?.providerId !== payload.providerId ||
    selection?.modelId !== payload.modelId ||
    selection?.options?.speed !== fallback.from ||
    fallback.from === fallback.to
  )
    return undefined;
  if (
    previous?.turnId === String(turnId) &&
    previous.providerId === payload.providerId &&
    previous.modelId === payload.modelId &&
    previous.from === fallback.from &&
    previous.to === fallback.to
  )
    return undefined;
  const speed = sessionSpeedFallbackSchema.safeParse({
    eventId: String(event.id),
    turnId: String(turnId),
    providerId: payload.providerId,
    modelId: payload.modelId,
    from: fallback.from,
    to: fallback.to,
  });
  if (!speed.success) return undefined;
  return { op: "state.updated", patch: { config: { ...config, speedFallback: speed.data } } };
}

export function onStreamRecoveryStarted(
  host: ModelNetworkStatusHost,
  event: SessionEvent,
): ConversationDelta[] {
  if (!acceptsActiveModelEvent(host, event)) return [];
  const payload = event.payload as StreamRecoveryStartedPayload;
  return setApiRetry(
    host,
    streamRecoveryApiRetry(
      payload.retryNumber,
      payload.maxRetries,
      ms(event),
      streamRecoveryReasonCode(payload.failureKind),
    ),
  );
}

export function onStreamRecoveryTailDiscarded(
  host: StreamRecoveryTailDiscardedHost,
  event: SessionEvent,
): ConversationDelta[] {
  if (!acceptsActiveModelEvent(host, event)) return [];
  // Bug 原因：Core 已用 tail_discarded 切断失败 assistant attempt，但旧 V4 投影忽略该事件，
  // 下一次 reasoning/text 到达时会把旧行误收口为 complete。这里必须先标 interrupted，
  // 让恢复流用新 assistant identity 打开新行，避免 UI 看起来像一次连续完整输出。
  // Bug 原因：断流时已由 tool_input_start 打开、但还没等到 tool_call 定稿的工具行也属于
  // 被作废的 tail——core 只为已提交的工具合成终态，这些行没人收口；恢复请求会用新的
  // toolCallId 再开一行，UI 于是并排出现两张「正在编写工作流」。已提交（running /
  // pendingApproval）的行不在此列，它们的终态由 executor 自己发布。
  return [
    ...closeStreamingRows(host, "interrupted"),
    ...closeOpenToolRows(host, event, "cancelled", (row) => row.status === "inputStreaming"),
  ];
}

export function onStreamRecoveryRetryStarted(
  host: ModelNetworkStatusHost,
  event: SessionEvent,
): ConversationDelta[] {
  if (!acceptsActiveModelEvent(host, event)) return [];
  const payload = event.payload as StreamRecoveryRetryStartedPayload;
  return setApiRetry(
    host,
    streamRecoveryApiRetry(
      payload.retryNumber,
      payload.maxRetries,
      ms(event),
      host.snapshot.control.apiRetry?.reasonCode ?? "fault.network.sseDisconnected",
    ),
  );
}

function streamRecoveryApiRetry(
  retryNumber: number,
  maxRetriesValue: number,
  nextRetryAt: number,
  reasonCode: string,
): ApiRetryState {
  const attempt = positiveInteger(retryNumber, 1);
  const maxRetries = Math.max(positiveInteger(maxRetriesValue, attempt), attempt);
  return {
    attempt,
    maxAttempts: maxRetries + 1,
    nextRetryAt,
    reasonCode,
  };
}

export function setApiRetry(
  host: SetApiRetryHost,
  apiRetry: ApiRetryState | null,
): ConversationDelta[] {
  if (sameApiRetry(host.snapshot.control.apiRetry, apiRetry)) {
    return [];
  }
  return [
    {
      op: "state.updated",
      patch: controlPatch(host, { apiRetry }),
    },
  ];
}

function sameApiRetry(a: ApiRetryState | null, b: ApiRetryState | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.attempt === b.attempt &&
      a.maxAttempts === b.maxAttempts &&
      a.nextRetryAt === b.nextRetryAt &&
      a.reasonCode === b.reasonCode)
  );
}

export function acceptsActiveModelEvent(
  host: Pick<ProductProjectionState, "snapshot" | "currentTurnId">,
  event: SessionEvent,
): boolean {
  if (!isRunning(host)) return false;
  // 子智能体和独立会话都有自己的投影；缺少 turnId 的事件也不能跨 session 串状态。
  if (String(event.sessionId) !== host.snapshot.sessionId) return false;
  // stop/新一轮后旧请求可能迟到；仅凭 session 级状态会让旧 turn 的
  // retry/progress 覆盖当前输入栏。当前 runtime turn 已知时必须按 turnId 隔离。
  return (
    host.currentTurnId === null ||
    event.turnId === undefined ||
    String(event.turnId) === host.currentTurnId
  );
}

function modelRetryReasonCode(
  reason: Extract<ModelNetworkStatusPayload, { type: "model_retry_scheduled" }>["reason"],
): string {
  switch (reason) {
    case "route_cooling":
      return "fault.runtime.routeCooling";
    case "routing_unavailable":
      return "fault.runtime.routingUnavailable";
    case "rate_limited":
      return "fault.provider.rateLimited";
    case "provider_overloaded":
    case "server_error":
      return "fault.provider.serverError";
    case "timeout":
      return "fault.network.timeout";
    case "stream_idle_timeout":
      return "fault.network.sseStalled";
    case "stale_connection":
      return "fault.network.sseDisconnected";
    case "network_error":
      return "fault.network.unreachable";
    case "desktop_api_egress_unavailable":
      return "fault.network.desktopModelEgress";
    case "auth_refresh":
    case "reasoning_signature_repair":
      return "fault.provider.requestFailed";
  }
}

function streamRecoveryReasonCode(
  failureKind: StreamRecoveryStartedPayload["failureKind"],
): string {
  switch (failureKind) {
    case "provider_timeout":
      return "fault.network.timeout";
    case "provider_network_error":
      return "fault.network.unreachable";
    case "provider_stream_error":
      return "fault.network.sseDisconnected";
    case "provider_turn_failed":
    case "unknown":
      return "fault.provider.requestFailed";
  }
}

function nonNegativeInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
