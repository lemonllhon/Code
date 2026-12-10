import {
  publishSelectionSideChatCreation,
  subscribeSelectionSideChatCreation,
  type SelectionSideChatCreationEvent,
} from "@/features/conversation/model/selectionSideChatCreation.js";
import type { CommandAck } from "@lcode/shared/lcode-protocol-v4";
import type { PendingCommandReplay } from "@/features/conversation/transport/pendingCommandReplay.js";
import type { PendingCommandClientContext } from "@/features/conversation/transport/pendingCommandWorkspace.js";
interface CreationEntry {
  commandId: string;
  sessionId: string | null;
  replay: PendingCommandReplay;
  clientContext?: PendingCommandClientContext;
}

/** 仅观察本次查询的结果，引用仍由原调用者写入；不新增 child/命令事实或重放队列。 */
export async function queryPendingSelectionSideChatResult(
  entry: CreationEntry,
  query: () => Promise<void>,
): Promise<string | undefined> {
  let child: string | undefined;
  const scope = entry.clientContext?.workspace;
  const unsubscribe = subscribeSelectionSideChatCreation((event) => {
    if (
      event.commandId === entry.commandId &&
      event.parentSessionId === entry.sessionId &&
      (event.workspaceIdentity?.trim() || event.workspacePath) ===
        (scope?.workspaceIdentity?.trim() || scope?.workspacePath) &&
      event.remoteSessionId === scope?.remoteSessionId &&
      event.status === "resolved"
    )
      child = event.childSessionId;
    return false;
  });
  try {
    await query();
    return child;
  } finally {
    unsubscribe();
  }
}
export function announceSelectionCreation(
  entry: CreationEntry,
  status: SelectionSideChatCreationEvent["status"],
  childSessionId?: string,
): boolean {
  const workspace = entry.clientContext?.workspace;
  if (entry.replay.kind !== "queryOnly" || !workspace || !entry.sessionId) return false;
  return publishSelectionSideChatCreation({
    ...workspace,
    parentSessionId: entry.sessionId,
    commandId: entry.commandId,
    firstInput: entry.replay.firstInput,
    status,
    ...(childSessionId ? { childSessionId } : {}),
  });
}
export function finishSelectionCreation(
  entry: CreationEntry,
  ack: CommandAck,
  settle: () => void,
): void {
  if (ack.status === "accepted" || ack.status === "duplicate") {
    if (ack.result?.type !== "createSelectionSideSession") {
      announceSelectionCreation(entry, "unconfirmed");
      return;
    }
    // 原呈现 owner 先接收 child，再清查询线索；没有 owner 时保留线索等待挂载后的对账。
    if (announceSelectionCreation(entry, "resolved", ack.result.sessionId)) settle();
  } else if (announceSelectionCreation(entry, "failed")) settle();
}
