import { randomUUID } from "node:crypto";
import { lcodeSessionTaskCleanupRefusalSchema, type LCodeTaskMeta } from "@lcode/shared";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import type { LCodeArchivedTaskDeletionResult } from "../task-index/lcodeTaskService.js";
import type { TaskIndexRepo } from "../task-index/taskIndexRepo.js";
import type { TaskIndexTarget } from "../task-index/taskDeletionGuard.js";

type WorkspaceScope = Omit<TaskIndexTarget, "taskId">;
interface DeleteDeps {
  agentService: Partial<ILCodeAgentService>;
  taskIndexRepo: Pick<
    TaskIndexRepo,
    "checkTaskCleanup" | "releaseRefusedTaskCleanup" | "purgeTaskHistory" | "deleteArchivedTask"
  >;
  emitDeleted: (
    target: WorkspaceScope & { taskId?: string },
    meta: LCodeTaskMeta | undefined,
  ) => void;
  pruneTasks: (scope: WorkspaceScope, taskIds: ReadonlySet<string>) => void;
}

function isCliCleanupRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === "LCodeProtocolClientError" &&
    "code" in error &&
    error.code === -32603 &&
    "data" in error &&
    lcodeSessionTaskCleanupRefusalSchema.safeParse(error.data).success
  );
}

/** 查询不会改动 CLI。只有 SQLite 在第二次核验后接受了该项，才发送冻结集合做物理删除。 */
async function purgeCliAndIndex(
  { agentService, taskIndexRepo }: DeleteDeps,
  target: TaskIndexTarget,
  archivedOnly: boolean,
): Promise<LCodeTaskMeta | null> {
  if (!(await taskIndexRepo.checkTaskCleanup(target, archivedOnly, "inspect"))) return null;
  if (agentService.cleanupTaskSessions) {
    const { workspacePath, workspaceIdentity, taskId: rootSessionId } = target;
    const scope = { workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) };
    const cleanup = { ...scope, rootSessionId };
    const matching = await agentService.cleanupTaskSessions({ ...scope, cleanup });
    if (matching.sessionIds.length) {
      const dispatchId = randomUUID();
      if (!(await taskIndexRepo.checkTaskCleanup(target, archivedOnly, "admit", dispatchId)))
        return null;
      try {
        await agentService.cleanupTaskSessions({
          ...scope,
          cleanup: { ...cleanup, sessionIds: matching.sessionIds },
        });
      } catch (error) {
        // 只有 CLI 确认尚未开始清理才撤销本次派发；断线、旧 CLI 或部分失败保留意图。
        if (isCliCleanupRefusal(error)) {
          await taskIndexRepo.releaseRefusedTaskCleanup(target, dispatchId);
        }
        throw error;
      }
    }
  }
  // 无 CLI 记录（或仅索引的旧测试替身）也必须在提交墓碑的事务里再次检查。
  return archivedOnly
    ? taskIndexRepo.deleteArchivedTask(target, true)
    : taskIndexRepo.purgeTaskHistory(target);
}

export async function executeTaskServiceDelete(
  deps: DeleteDeps & {
    updateIndexedTaskState: (
      params: TaskIndexTarget,
      patch: { deleted: boolean },
    ) => Promise<LCodeTaskMeta>;
    setOverlay: (params: TaskIndexTarget, patch: { deleted: boolean }) => void;
    params: TaskIndexTarget & { purgeHistory?: boolean; purgeCliSession?: boolean };
  },
): Promise<void> {
  const { params } = deps;
  const purge = Boolean(params.purgeHistory || params.purgeCliSession);
  let meta: LCodeTaskMeta | null;
  if (params.purgeCliSession) meta = await purgeCliAndIndex(deps, params, false);
  else if (purge) meta = await deps.taskIndexRepo.purgeTaskHistory(params);
  else {
    meta = await deps.updateIndexedTaskState(params, { deleted: true });
    deps.setOverlay(params, { deleted: true });
  }
  // 非归档删除只可能成功或抛错，绝不能把未获准清理当成成功。
  if (!meta) throw new Error("Task deletion was not admitted");
  deps.emitDeleted(params, meta);
  if (purge) deps.pruneTasks(params, new Set([params.taskId]));
}

export async function executeArchivedTaskDelete(
  deps: DeleteDeps & {
    params: TaskIndexTarget;
  },
): Promise<boolean> {
  const meta = await purgeCliAndIndex(deps, deps.params, true);
  if (!meta) return false;
  deps.emitDeleted(deps.params, meta);
  deps.pruneTasks(deps.params, new Set([deps.params.taskId]));
  return true;
}

export async function executeArchivedTasksBatchDelete(
  deps: DeleteDeps & {
    onItemFailure: (target: TaskIndexTarget, error: unknown) => void;
    params: WorkspaceScope & { taskIds: string[] };
  },
): Promise<LCodeArchivedTaskDeletionResult> {
  const { params } = deps;
  const result: LCodeArchivedTaskDeletionResult = {
    deletedTaskIds: [],
    skippedTaskIds: [],
    failedTaskIds: [],
  };
  for (const taskId of new Set(params.taskIds)) {
    const target = {
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      taskId,
    };
    try {
      const meta = await purgeCliAndIndex(deps, target, true);
      (meta ? result.deletedTaskIds : result.skippedTaskIds).push(taskId);
    } catch (error) {
      result.failedTaskIds.push(taskId);
      deps.onItemFailure(target, error);
    }
  }
  if (result.deletedTaskIds.length) {
    deps.emitDeleted(params, undefined);
    deps.pruneTasks(params, new Set(result.deletedTaskIds));
  }
  return result;
}
