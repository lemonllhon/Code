import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";

export function monotonicNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function roundedDuration(startedAt: number, endedAt: number): number {
  return Math.max(0, Math.round(endedAt - startedAt));
}

/**
 * 是否为 runtime 换代/回收导致的瞬态 subscribe 失败。
 *
 * 三种文案都来自同一次回收：transport 关闭时 LCodeProtocolClient.rejectAll 打断在途请求
 * （transport closed），复用已回收 client 时 assertNotDisposed 早退（client disposed），
 * 以及 runtime 尚未重新拉起时的 fail-fast（runtime is not running）。
 */
export function isRuntimeRecycleError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    // 冷订阅可能亲自拉起新 runtime；restart 令在途 ACK 失效后仍须有界重订，不能停在 error。
    message.includes("fault.subscription.runtimeRestarted") ||
    message.includes("LCode agent transport closed") ||
    message.includes("LCode Protocol client disposed") ||
    message.includes("LCode Protocol client is disposed") ||
    message.includes("LCode Agent runtime is not running")
  );
}

/**
 * 准备期在 TurnStarted 之前失败或取消时，投影不会产出 userInput/queue 行，但权威控制态会携带
 * lastSettledInputCommandId / lastError.sourceCommandId；桌面实时流与手机快照恢复统一按此收口。
 */
function isCommandSettledByTerminalControl(
  snapshot: ConversationSnapshot | null,
  commandId: string,
): boolean {
  if (!snapshot) return false;
  return (
    snapshot.control.lastSettledInputCommandId === commandId ||
    snapshot.control.lastError?.sourceCommandId === commandId
  );
}

export function resolveTerminalFailedSendCommandId(
  snapshot: ConversationSnapshot | null,
): string | null {
  if (!snapshot) return null;
  const { lastError, lastSettledInputCommandId, phase } = snapshot.control;
  if (lastError?.sourceCommandId) return lastError.sourceCommandId;
  if (lastSettledInputCommandId && (phase === "completedInterrupted" || phase === "error")) {
    return lastSettledInputCommandId;
  }
  return null;
}

/** 从权威快照收集已完成入队、转正、维护执行或准备期终态收口的 commandId（供本地账本结算）。 */
export function collectSettledCommandIdsFromSnapshot(snapshot: ConversationSnapshot): Set<string> {
  const settled = new Set<string>();
  if (snapshot.control.lastSettledInputCommandId) {
    settled.add(snapshot.control.lastSettledInputCommandId);
  }
  if (snapshot.control.lastError?.sourceCommandId) {
    settled.add(snapshot.control.lastError.sourceCommandId);
  }
  for (const item of snapshot.queue.items) {
    if (item.sourceCommandId) settled.add(item.sourceCommandId);
  }
  for (const row of snapshot.rows.window) {
    if (row.kind === "userInput" && row.sourceCommandId) settled.add(row.sourceCommandId);
    if (row.kind === "timelineMarker" && row.marker.type === "compact" && row.sourceCommandId) {
      settled.add(row.sourceCommandId);
    }
  }
  return settled;
}

export function hasAcceptedInputProjection(
  snapshot: ConversationSnapshot | null,
  commandId: string,
): boolean {
  if (!snapshot) return false;
  if (isCommandSettledByTerminalControl(snapshot, commandId)) return true;
  if (snapshot.queue.items.some((item) => item.sourceCommandId === commandId)) return true;
  return snapshot.rows.window.some(
    (row) =>
      row.kind === "userInput" && row.origin === "realUser" && row.sourceCommandId === commandId,
  );
}

export function computeRemainingOptimisticCommands<
  TCommand extends { commandId: string; type: string },
>(
  optimisticCommands: readonly TCommand[],
  snapshot: ConversationSnapshot,
  acceptedInputCommandTypes: ReadonlySet<string>,
): TCommand[] {
  const acknowledged = new Set<string>(
    snapshot.pendingCommands.map((command) => command.commandId),
  );
  const inputProjectionIds = new Set<string>();
  if (snapshot.control.lastSettledInputCommandId) {
    acknowledged.add(snapshot.control.lastSettledInputCommandId);
    inputProjectionIds.add(snapshot.control.lastSettledInputCommandId);
  }
  if (snapshot.control.lastError?.sourceCommandId) {
    acknowledged.add(snapshot.control.lastError.sourceCommandId);
    inputProjectionIds.add(snapshot.control.lastError.sourceCommandId);
  }
  for (const item of snapshot.queue.items) {
    inputProjectionIds.add(item.sourceCommandId);
  }
  for (const row of snapshot.rows.window) {
    if (row.kind === "userInput" && row.sourceCommandId) {
      acknowledged.add(row.sourceCommandId);
      if (row.origin === "realUser") inputProjectionIds.add(row.sourceCommandId);
    }
  }
  return optimisticCommands.filter((command) =>
    acceptedInputCommandTypes.has(command.type)
      ? !inputProjectionIds.has(command.commandId)
      : !acknowledged.has(command.commandId),
  );
}

export function logSubagentProjectionTransition(
  topic: string,
  previous: ConversationSnapshot | null,
  next: ConversationSnapshot,
  delivery: "snapshot" | "deltas",
): void {
  const previousIds = previous?.subagents?.running.map((item) => item.childSessionId) ?? [];
  const nextIds = next.subagents?.running.map((item) => item.childSessionId) ?? [];
  if (
    previousIds.length === nextIds.length &&
    previousIds.every((childSessionId, index) => childSessionId === nextIds[index])
  ) {
    return;
  }
  // 交互 bug 的根因位于订阅快照交接，不在 React DOM；仅在 Agent 运行集变化时
  // 记录轻量身份与水位，使本地复现能区分合法终态和迟到快照覆盖。
  logger.info("[v4-store] running subagent projection changed", {
    delivery,
    nextBackgroundWorkIds: next.backgroundWorks
      .filter((work) => work.kind === "subagent" && work.status === "running")
      .map((work) => work.childSessionId ?? work.workId),
    nextIds,
    nextSeq: next.seq,
    previousIds,
    previousSeq: previous?.seq ?? null,
    topic,
  });
}
