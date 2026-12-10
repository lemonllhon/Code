import type { LCodeTaskMeta } from "@lcode/shared";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import type { LCodeArchivedTaskDeletionResult } from "../task-index/lcodeTaskService.js";
import type { TaskIndexRepo } from "../task-index/taskIndexRepo.js";

/**
 * 执行单任务 CLI 物理清理（两阶段查询 + 冻结集合提交），不影响所属项目、工作树或独立分叉会话。
 * 测试替身未注入 cleanupTaskSessions 时安全降级为空集合，避免破坏仅测试 tasks-index 的单元桩。
 */
export async function cleanupSingleCliTaskSession(
  agentService: Pick<ILCodeAgentService, "cleanupTaskSessions"> | Partial<ILCodeAgentService>,
  target: { workspacePath: string; workspaceIdentity?: string; taskId: string },
): Promise<string[]> {
  if (typeof agentService.cleanupTaskSessions !== "function") {
    return [];
  }
  const scope = {
    workspacePath: target.workspacePath,
    ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
  };
  const matching = await agentService.cleanupTaskSessions({
    ...scope,
    cleanup: { ...scope, rootSessionId: target.taskId },
  });
  if (matching.sessionIds.length === 0) {
    return [];
  }
  const deleted = await agentService.cleanupTaskSessions({
    ...scope,
    cleanup: { ...scope, rootSessionId: target.taskId, sessionIds: matching.sessionIds },
  });
  return deleted.sessionIds;
}

export async function executeTaskServiceDelete(deps: {
  agentService: Partial<ILCodeAgentService>;
  taskIndexRepo: Pick<TaskIndexRepo, "purgeTaskHistory">;
  updateIndexedTaskState: (
    params: { workspacePath: string; workspaceIdentity?: string; taskId: string },
    patch: { deleted: boolean },
  ) => Promise<LCodeTaskMeta>;
  setOverlay: (
    params: { workspacePath: string; workspaceIdentity?: string; taskId: string },
    patch: { deleted: boolean },
  ) => void;
  emitDeleted: (
    params: { workspacePath: string; workspaceIdentity?: string; taskId?: string },
    meta: LCodeTaskMeta | undefined,
  ) => void;
  pruneTasks: (
    params: { workspacePath: string; workspaceIdentity?: string },
    taskIds: ReadonlySet<string>,
  ) => void;
  params: {
    taskId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    purgeHistory?: boolean;
    purgeCliSession?: boolean;
  };
}): Promise<void> {
  const { params } = deps;
  if (params.purgeCliSession) {
    await cleanupSingleCliTaskSession(deps.agentService, params);
  }
  const purge = Boolean(params.purgeHistory || params.purgeCliSession);
  const meta = purge
    ? await deps.taskIndexRepo.purgeTaskHistory(params)
    : await deps.updateIndexedTaskState(params, { deleted: true });
  if (!purge) deps.setOverlay(params, { deleted: true });
  deps.emitDeleted(params, meta);
  if (purge) deps.pruneTasks(params, new Set([params.taskId]));
}

export async function executeArchivedTaskDelete(deps: {
  agentService: Partial<ILCodeAgentService>;
  taskIndexRepo: Pick<TaskIndexRepo, "listTaskMetas" | "deleteArchivedTask" | "purgeTaskHistory">;
  emitDeleted: (
    params: { workspacePath: string; workspaceIdentity?: string; taskId?: string },
    meta: LCodeTaskMeta | undefined,
  ) => void;
  pruneTasks: (
    params: { workspacePath: string; workspaceIdentity?: string },
    taskIds: ReadonlySet<string>,
  ) => void;
  params: { taskId: string; workspacePath: string; workspaceIdentity?: string };
}): Promise<boolean> {
  const { params } = deps;
  const archived = await deps.taskIndexRepo.listTaskMetas({ ...params, archived: true });
  if (!archived.some((item) => item.taskId === params.taskId)) return false;
  await cleanupSingleCliTaskSession(deps.agentService, params);
  const meta = await deps.taskIndexRepo.deleteArchivedTask(params);
  if (!meta) return false;
  const purged = await deps.taskIndexRepo.purgeTaskHistory(params);
  deps.emitDeleted(params, purged);
  deps.pruneTasks(params, new Set([params.taskId]));
  return true;
}

export async function executeArchivedTasksBatchDelete(deps: {
  agentService: Partial<ILCodeAgentService>;
  taskIndexRepo: Pick<TaskIndexRepo, "listTaskMetas" | "deleteArchivedTask" | "purgeTaskHistory">;
  emitDeleted: (
    params: { workspacePath: string; workspaceIdentity?: string; taskId?: string },
    meta: LCodeTaskMeta | undefined,
  ) => void;
  pruneTasks: (
    params: { workspacePath: string; workspaceIdentity?: string },
    taskIds: ReadonlySet<string>,
  ) => void;
  onItemFailure: (
    target: { workspacePath: string; workspaceIdentity?: string; taskId: string },
    error: unknown,
  ) => void;
  params: { workspacePath: string; workspaceIdentity?: string; taskIds: string[] };
}): Promise<LCodeArchivedTaskDeletionResult> {
  const { params } = deps;
  const result: LCodeArchivedTaskDeletionResult = {
    deletedTaskIds: [],
    skippedTaskIds: [],
    failedTaskIds: [],
  };
  const taskIds = [...new Set(params.taskIds)];
  if (taskIds.length === 0) return result;
  const archivedIds = new Set(
    (await deps.taskIndexRepo.listTaskMetas({ ...params, archived: true })).map(
      (item) => item.taskId,
    ),
  );
  for (const taskId of taskIds) {
    const target = {
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      taskId,
    };
    try {
      if (!archivedIds.has(taskId)) {
        result.skippedTaskIds.push(taskId);
        continue;
      }
      await cleanupSingleCliTaskSession(deps.agentService, target);
      const meta = await deps.taskIndexRepo.deleteArchivedTask(target);
      if (!meta) {
        result.skippedTaskIds.push(taskId);
        continue;
      }
      await deps.taskIndexRepo.purgeTaskHistory(target);
      result.deletedTaskIds.push(taskId);
    } catch (error) {
      result.failedTaskIds.push(taskId);
      deps.onItemFailure(target, error);
    }
  }
  if (result.deletedTaskIds.length > 0) {
    deps.emitDeleted(params, undefined);
    deps.pruneTasks(params, new Set(result.deletedTaskIds));
  }
  return result;
}
