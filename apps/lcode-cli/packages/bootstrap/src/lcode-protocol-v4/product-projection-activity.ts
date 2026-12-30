// 会话活跃等待阶段（preparing / waitingForModel / compacting）的唯一投影辅助。
// host 是 ProductProjection 原实例的窄借用视图；函数不持有副本或另建 owner。
import { getLCodeToolFamilyForName } from "@lcode/shared";
import {
  modelWaitWorkSchema,
  type ConversationDelta,
  type SessionActivitySummary,
  type SessionControl,
} from "@lcode/shared/lcode-protocol-v4";
import type { ModelWaitPreparedPayload, SessionEvent } from "@lcode/contracts";
import type { CanonicalAssistantSegmentFact } from "./event-normalizer.js";
import { controlPatch } from "./product-projection-session.js";
import type { ProductProjectionState } from "./product-projection-state.js";

type ActivityClearHost = Pick<ProductProjectionState, "snapshot">;
type WaitingActivityHost = Pick<ProductProjectionState, "snapshot" | "contextWindowState">;

// 同一轮工具循环会发出多次请求。只有当前请求仍在等待时才接收结果，不能恢复已清空的提示。
export function onModelWaitPrepared(
  host: ActivityClearHost,
  event: SessionEvent,
): ConversationDelta[] {
  const activity = host.snapshot.control.activity;
  const payload = event.payload as ModelWaitPreparedPayload;
  if (
    activity?.phase !== "waitingForModel" ||
    activity.waitWork ||
    !payload?.requestId ||
    payload.requestId !== host.snapshot.usage.modelOutput?.activeRequestId ||
    host.snapshot.control.stopState === "stopping"
  )
    return [];
  const parsed = modelWaitWorkSchema.safeParse(payload.work);
  if (!parsed.success) return [];
  return [
    {
      op: "state.updated",
      patch: controlPatch(host, {
        activity: { ...activity, waitWork: parsed.data },
      }),
    },
  ];
}

export function advanceWaitStage(
  host: ActivityClearHost,
  waitStage: NonNullable<SessionActivitySummary["waitStage"]>,
): ConversationDelta[] {
  const activity = host.snapshot.control.activity;
  if (
    activity?.phase !== "waitingForModel" ||
    activity.waitStage === waitStage ||
    !host.snapshot.usage.modelOutput?.activeRequestId ||
    host.snapshot.control.stopState === "stopping"
  )
    return [];
  return [
    { op: "state.updated", patch: controlPatch(host, { activity: { ...activity, waitStage } }) },
  ];
}

export function clearApiRetryAndNonCompactActivity(
  host: ActivityClearHost,
  options: {
    clearApiRetry?: boolean;
    clearActivity?: boolean;
    cuaTurn?: SessionControl["cuaTurn"];
  },
): ConversationDelta[] {
  const clearRetry = options.clearApiRetry === true && host.snapshot.control.apiRetry !== null;
  const currentActivity = host.snapshot.control.activity;
  const clearActivity =
    options.clearActivity === true &&
    currentActivity !== undefined &&
    currentActivity.phase !== "compacting";
  if (!clearRetry && !clearActivity && !options.cuaTurn) return [];
  return [
    {
      op: "state.updated",
      patch: controlPatch(host, {
        ...(options.cuaTurn ? { cuaTurn: options.cuaTurn } : {}),
        ...(clearRetry ? { apiRetry: null } : {}),
        ...(clearActivity ? { activity: undefined } : {}),
      }),
    },
  ];
}

export function waitingForModelActivityPatch(
  host: WaitingActivityHost,
  startedAt: number,
): { activity: SessionActivitySummary } | undefined {
  // compact 阶段由 CompactStarted/Completed 独占，不能被主请求或并发事件覆盖。
  if (host.snapshot.control.activity?.phase === "compacting") return undefined;
  const usedTokens =
    host.contextWindowState.usedTokens > 0
      ? host.contextWindowState.usedTokens
      : host.snapshot.usage.contextWindow?.usedTokens;
  const nextActivity: SessionActivitySummary = {
    phase: "waitingForModel",
    startedAt,
    ...(usedTokens !== undefined && Number.isFinite(usedTokens) && usedTokens > 0
      ? { inputTokens: Math.floor(usedTokens) }
      : {}),
  };
  return sameSessionActivity(host.snapshot.control.activity, nextActivity)
    ? undefined
    : { activity: nextActivity };
}

/**
 * 判定当前 ModelStreaming 增量是否已经产出可见内容，可以安全清除非 compact 的等待提示。
 *
 * 根因：reasoning_start / text_start、空白增量及尚未解析出 command 的 Shell tool_input_start
 * 会先产出空壳行但 UI 会将其隐藏，若此时提前清空 waitingForModel，界面会先塌陷 ~44px（或回闪
 * 更早已完成工具），待首条有效内容到达后再顶回原位。
 * 修复依据：仅在真正产出可见正文/思考文本、非 Shell 工具开行或完整 tool_call 时清除等待态。
 */
export function streamingFactClearsWaitingActivity(
  fact: CanonicalAssistantSegmentFact,
  streamingDeltas: readonly ConversationDelta[],
): boolean {
  if (streamingDeltas.length === 0) return false;
  switch (fact.stream.kind) {
    case "text_delta":
    case "reasoning_delta":
      return fact.stream.delta.trim().length > 0;
    case "tool_call":
      return true;
    case "tool_input_start":
      return getLCodeToolFamilyForName(fact.stream.toolName ?? "") !== "shell";
    default:
      return false;
  }
}

function sameSessionActivity(
  a: SessionActivitySummary | undefined,
  b: SessionActivitySummary | undefined,
): boolean {
  return (
    a?.phase === b?.phase &&
    a?.startedAt === b?.startedAt &&
    a?.inputTokens === b?.inputTokens &&
    a?.waitStage === b?.waitStage &&
    a?.waitWork === b?.waitWork
  );
}
