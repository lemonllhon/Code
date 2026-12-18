import { resolveWorkspaceKey, type LCodeTaskMeta } from "@lcode/shared";
import type { ILCodeTaskService } from "../task-index/lcodeTaskService.js";
import { TaskIndexStateError, type TaskIndexTarget } from "../task-index/taskDeletionGuard.js";
import type { TaskIndexRepo } from "../task-index/taskIndexRepo.js";
import {
  pruneTaskAdapterMemoryByTasks,
  pruneTaskAdapterMemoryByWorkspace,
  type TaskAdapterMemoryTables,
} from "./taskAdapterMemoryCleanup.js";

// 仅供同进程的项目/工作树生命周期结算已确认清理的会话；不暴露可通过任务 RPC 传入的跳过锁选项。
export const finalizeRemovedProjectTasks = Symbol("finalizeRemovedProjectTasks");
export interface ProjectTaskCleanupPort {
  [finalizeRemovedProjectTasks](
    scope: Omit<TaskIndexTarget, "taskId">,
    taskIds: Iterable<string>,
    wholeWorkspace?: boolean,
  ): Promise<void>;
}

export function createProjectTaskFinalizer(
  repo: Pick<TaskIndexRepo, "purgeTaskHistory">,
  memory: TaskAdapterMemoryTables,
  emitDeleted: (target: TaskIndexTarget, meta: LCodeTaskMeta) => void,
): ProjectTaskCleanupPort[typeof finalizeRemovedProjectTasks] {
  return async (scope, taskIds, wholeWorkspace = false) => {
    const ids = new Set(taskIds);
    for (const taskId of ids) {
      const target = { ...scope, taskId };
      const meta = await repo.purgeTaskHistory(target, "workspace");
      emitDeleted(target, meta);
    }
    const key = resolveWorkspaceKey(scope);
    if (wholeWorkspace) pruneTaskAdapterMemoryByWorkspace(memory, key);
    else pruneTaskAdapterMemoryByTasks(memory, key, ids);
  };
}

export async function setProjectMemberTaskArchived(
  service: Pick<ILCodeTaskService, "getTaskMeta" | "archiveTask" | "unarchiveTask">,
  target: TaskIndexTarget,
  archived: boolean,
): Promise<void> {
  const meta = await service.getTaskMeta(target);
  if (!meta || (archived && meta.locked)) return;
  if (!archived) {
    await service.unarchiveTask(target);
    return;
  }
  try {
    await service.archiveTask(target);
  } catch (error) {
    // 工作集冻结归档清单后仍可能发生上锁；尊重会话锁，不阻塞其余成员。
    if (!(error instanceof TaskIndexStateError && error.code === "TASK_LOCKED")) throw error;
  }
}
