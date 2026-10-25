import type { WindowHostControllerTaskListItem } from "@lcode/services";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";

export interface QuickConversationScope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type QuickConversationTaskStatus =
  | "needsInput"
  | "error"
  | "ready"
  | "running"
  | "idle"
  | "offline";

const PRIORITY: Record<QuickConversationTaskStatus, number> = {
  needsInput: 0,
  error: 1,
  ready: 2,
  running: 3,
  idle: 4,
  offline: 5,
};

export function quickConversationTaskStatus(
  task: WindowHostControllerTaskListItem,
): QuickConversationTaskStatus {
  if (task.sourceAvailability === "offline") return "offline";
  if (task.liveStatus === "waiting") return "needsInput";
  if (task.liveStatus === "error") return "error";
  if (task.liveStatus === "completed" && task.unreadAt !== undefined) return "ready";
  return task.liveStatus === "running" ? "running" : "idle";
}

export function selectQuickConversationTasks(
  tasks: readonly WindowHostControllerTaskListItem[],
  scope: QuickConversationScope,
) {
  const workspaceKey = scope.workspaceIdentity?.trim() || scope.workspacePath;
  return tasks
    .filter(
      (task) =>
        (task.workspaceIdentity?.trim() || task.workspacePath) === workspaceKey &&
        (task.remoteSessionId ?? null) === (scope.remoteSessionId ?? null),
    )
    .sort(
      (left, right) =>
        PRIORITY[quickConversationTaskStatus(left)] -
          PRIORITY[quickConversationTaskStatus(right)] ||
        right.updatedAt - left.updatedAt ||
        left.taskId.localeCompare(right.taskId),
    );
}

export function latestQuickConversationReply(rows: readonly ConversationRow[]): string {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind === "userInput") return "";
    if (row.kind === "assistantText" && row.text)
      return row.text.length > 6000 ? `${row.text.slice(0, 6000)}…` : row.text;
  }
  return "";
}
