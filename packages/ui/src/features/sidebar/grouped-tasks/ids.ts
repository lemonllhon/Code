import type { LCodeTaskMeta } from "@lcode/shared";
import { buildTaskWorkspaceKey } from "@/features/sidebar/model/taskQueryCache.js";

function taskKey(
  task: Pick<LCodeTaskMeta, "workspacePath" | "workspaceIdentity" | "taskId">,
): string {
  return `${buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity)}\u0000${task.taskId}`;
}

export { taskKey };
