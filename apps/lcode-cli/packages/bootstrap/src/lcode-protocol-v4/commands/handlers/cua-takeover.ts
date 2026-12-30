import { cuaTurnGate } from "@lcode/core";
import { SessionEventType, type SessionEvent, type TurnSteerQueuedPayload } from "@lcode/contracts";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import { commandPayloadSchemas, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

function localRecord(record: V4SessionRecordView) {
  return (
    !record.parentSessionId &&
    !record.workspace.remoteSessionId &&
    !isRemoteWorkspaceIdentity(record.workspace.workspaceIdentity ?? "")
  );
}

function activeOwner(record: V4SessionRecordView, turnId: string) {
  // V4 已由 Core 持有运行时轮次，普通会话不再创建 legacy activeAbortController。
  // 有真实运行时查询时不能用旧 controller 消除轮次不匹配。
  return record.app.runtime?.getActiveTurnInfo
    ? record.app.runtime.getActiveTurnInfo()?.turnId === turnId
    : Boolean(record.activeAbortController);
}

function sealTurn(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  sessionId: string,
  turnId: string,
) {
  const release = cuaTurnGate.takeOver({
    sessionId,
    turnId,
    workingDirectory: record.workspace.workspacePath,
    workspaceIdentity: record.workspace.workspaceIdentity,
  });
  // 先封闭 handler 准入，避免审批解除后旧请求抢先执行。
  for (const id of host.interactions?.pendingCuaApprovals(sessionId, turnId) ?? []) {
    host.interactions?.resolve(id, { optionId: "deny" });
  }
  return release;
}

/** 只观察本次 sendInput 订阅的实时接纳事件。恢复历史和投影重建不经过此路径。 */
export function observeCuaGuide(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  sessionId: string,
  inputId: string,
) {
  const turnId = record.app.runtime?.getActiveTurnInfo?.()?.turnId;
  if (!turnId || record.app.sessionId !== sessionId || !localRecord(record)) return;
  // 接纳引导期间，首次审批可能已批准但 ToolCallStarted 尚未投影。
  // 仅在原 record 和 Core 轮次仍一致时使用这次审批的归属。
  const awaitingApproval = Boolean(
    host.interactions?.pendingCuaApprovals(sessionId, turnId).length,
  );
  const current = () =>
    host.getRecord(sessionId) === record &&
    record.app.sessionId === sessionId &&
    localRecord(record) &&
    activeOwner(record, turnId) &&
    (awaitingApproval || host.getActiveCuaTurn?.(sessionId) === turnId);
  if (!current()) return;
  return (event: SessionEvent) => {
    if (
      event.type !== SessionEventType.TurnSteerQueued ||
      event.sessionId !== sessionId ||
      event.turnId !== turnId
    )
      return;
    const p = event.payload as TurnSteerQueuedPayload;
    if (
      p.source ||
      p.targetTurnId !== turnId ||
      p.inputId !== inputId ||
      p.intent?.sourceCommandId !== inputId ||
      p.intent.kind !== "sendText" ||
      p.delivery !== "guide" ||
      p.intent.admittedDelivery !== "guide" ||
      !current()
    )
      return;
    // 释放回执只决定键鼠状态，不能反过来拒绝已接纳的用户输入。
    void sealTurn(host, record, sessionId, turnId);
  };
}

export async function takeOverComputerUse(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<undefined> {
  const { expectedTurnId } = commandPayloadSchemas.takeOverComputerUse.parse(envelope.payload);
  const record = requireRecord(host, envelope.sessionId);
  const sessionId = envelope.sessionId!;
  const current = () =>
    record.app.sessionId === sessionId &&
    host.getRecord(sessionId) === record &&
    localRecord(record) &&
    activeOwner(record, expectedTurnId) &&
    host.getActiveCuaTurn?.(sessionId) === expectedTurnId;
  if (!current()) {
    throw Object.assign(new Error("No active local Computer Use turn"), {
      reasonCode: "fault.command.cuaStaleTurn",
    });
  }
  const released = await sealTurn(host, record, sessionId, expectedTurnId);
  // 原因：sealTurn 中止运行中的 CUA cell 后，本轮可能在等待 Helper 释放回执期间自然结束（activeTurn=undefined）；
  // 修复依据：只要原本地会话 record 未替换、且没有更新的轮次取代 expectedTurnId，同代 Helper 返回 released=true 即确认释放。
  const liveTurnId = record.app.runtime?.getActiveTurnInfo?.()?.turnId;
  const activeCuaTurn = host.getActiveCuaTurn?.(sessionId);
  const stillSameLocalOwner =
    record.app.sessionId === sessionId &&
    host.getRecord(sessionId) === record &&
    localRecord(record) &&
    (liveTurnId === undefined || liveTurnId === expectedTurnId) &&
    (!activeCuaTurn || activeCuaTurn === expectedTurnId);
  if (!released || !stillSameLocalOwner)
    throw Object.assign(new Error("Computer Use release unconfirmed"), {
      reasonCode: "fault.command.cuaReleaseUnconfirmed",
    });
  return undefined;
}
