import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";

/** 会话级阻塞项：存在排队输入、待处理命令/交互或持续目标时，本轮不得发起或保留预测。 */
export function hasComposerPredictionTurnBlocker(snapshot: ConversationSnapshot | null): boolean {
  return Boolean(
    !snapshot ||
    snapshot.queue.items.length ||
    snapshot.pendingCommands.length ||
    snapshot.pendingInteractions.length ||
    snapshot.goal,
  );
}

/** 提取当前最新普通用户 Agent 轮次的 turnId，用于跨帧关联同轮在线完成资格。 */
export function composerPredictionTurnKey(snapshot: ConversationSnapshot | null): string | null {
  if (!snapshot) return null;
  const header = snapshot.rows.window.findLast((row) => row.kind === "turnHeader");
  if (
    header?.kind !== "turnHeader" ||
    header.origin !== "userInput" ||
    (header.executionKind ?? "agent") !== "agent"
  ) {
    return null;
  }
  return header.turnId;
}

/** 只消费权威完成/来源字段，不从回答文字或 canStop 单字段猜测完成。 */
export function composerPredictionBoundary(snapshot: ConversationSnapshot | null): string | null {
  if (
    !snapshot ||
    snapshot.control.phase !== "completedSuccess" ||
    snapshot.control.canStop ||
    hasComposerPredictionTurnBlocker(snapshot) ||
    snapshot.backgroundWorks.some(
      (work) => work.status === "running" || work.status === "resultPending",
    ) ||
    snapshot.subagents?.running.length ||
    snapshot.workflowRuns?.runs.some((run) => run.status === "pending" || run.status === "running")
  )
    return null;
  const rows = snapshot.rows.window;
  const header = rows.findLast((row) => row.kind === "turnHeader");
  if (
    header?.kind !== "turnHeader" ||
    header.origin !== "userInput" ||
    (header.executionKind ?? "agent") !== "agent" ||
    header.state !== "completedSuccess"
  )
    return null;
  const assistant = rows.findLast(
    (row) => row.kind === "assistantText" && row.turnId === header.turnId,
  );
  return assistant?.kind === "assistantText" && assistant.state === "complete"
    ? (assistant.entityId ?? null)
    : null;
}
