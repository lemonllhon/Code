// 会话活跃等待阶段（preparing / waitingForModel / compacting）的唯一投影辅助。
// host 是 ProductProjection 原实例的窄借用视图；函数不持有副本或另建 owner。
import type { ConversationDelta, SessionActivitySummary } from "@lcode/shared/lcode-protocol-v4";
import { controlPatch } from "./product-projection-session.js";
import type { ProductProjectionState } from "./product-projection-state.js";

type ActivityClearHost = Pick<ProductProjectionState, "snapshot">;
type WaitingActivityHost = Pick<ProductProjectionState, "snapshot" | "contextWindowState">;

export function clearApiRetryAndNonCompactActivity(
  host: ActivityClearHost,
  options: { clearApiRetry?: boolean; clearActivity?: boolean },
): ConversationDelta[] {
  const clearRetry = options.clearApiRetry === true && host.snapshot.control.apiRetry !== null;
  const currentActivity = host.snapshot.control.activity;
  const clearActivity =
    options.clearActivity === true &&
    currentActivity !== undefined &&
    currentActivity.phase !== "compacting";
  if (!clearRetry && !clearActivity) return [];
  return [
    {
      op: "state.updated",
      patch: controlPatch(host, {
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

function sameSessionActivity(
  a: SessionActivitySummary | undefined,
  b: SessionActivitySummary | undefined,
): boolean {
  return (
    a?.phase === b?.phase && a?.startedAt === b?.startedAt && a?.inputTokens === b?.inputTokens
  );
}
