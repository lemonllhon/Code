import { useCallback } from "react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { bumpTaskListMembershipVersion } from "@/features/conversation/transport/taskListMembershipVersion.js";
import { buildTaskEntityKey } from "@/features/sidebar/model/taskQueryCache.js";
import {
  markTaskQueryCacheScopesStale,
  useTaskQueryCacheStore,
} from "@/features/sidebar/store/taskQueryCacheStore.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

type LockTarget = Pick<LCodeTaskMeta, "workspacePath" | "workspaceIdentity" | "taskId" | "locked">;
// 菜单会在选择后卸载；按目标隔离在途请求，行内按钮和重新打开的菜单不能并发提交。
const pendingLocks = new Set<string>();

function projectCommittedLock(target: LockTarget, locked: boolean) {
  const { workspacePath, workspaceIdentity, taskId } = target;
  const key = buildTaskEntityKey(target);
  // 锁回执不表示活动时间或列表成员变化。只改仍存在的行，不让迟到回执复活已移除的任务。
  useTaskQueryCacheStore.setState((state) => {
    const row = state.taskMetaByEntityKey[key];
    return !row || Boolean(row.locked) === locked
      ? state
      : { taskMetaByEntityKey: { ...state.taskMetaByEntityKey, [key]: { ...row, locked } } };
  });
  const store = useLCodeSessionStore.getState();
  const { taskListCache, optimisticTaskListByTaskId } = store.getWorkspaceState(
    workspacePath,
    workspaceIdentity,
  );
  if (taskListCache?.some((row) => row.taskId === taskId && Boolean(row.locked) !== locked)) {
    store.setTaskListCache(
      workspacePath,
      taskListCache.map((row) => (row.taskId === taskId ? { ...row, locked } : row)),
      workspaceIdentity,
    );
  }
  const overlay = optimisticTaskListByTaskId[taskId];
  if (overlay && Boolean(overlay.locked) !== locked) {
    store.upsertOptimisticTaskListItem(workspacePath, { ...overlay, locked }, workspaceIdentity);
  }
  markTaskQueryCacheScopesStale([target]);
  bumpTaskListMembershipVersion();
}

export function useTaskLockAction(task: LockTarget | null, remoteSessionId?: string) {
  const { intl } = useLCodeIntl();
  const taskId = task?.taskId;
  const workspacePath = task?.workspacePath;
  const workspaceIdentity = task?.workspaceIdentity;
  const locked = Boolean(task?.locked);
  const { rpcReady, services } = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId,
    workspaceIdentity,
  );

  return useCallback(async () => {
    const reportFailure = () =>
      toast(intl.formatMessage({ id: "taskList.lockUpdateFailed" }), { variant: "warning" });
    if (!rpcReady || !workspacePath || !taskId) {
      reportFailure();
      return;
    }
    const target = { taskId, workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) };
    const key = buildTaskEntityKey(target);
    if (pendingLocks.has(key)) return;
    pendingLocks.add(key);
    try {
      const meta = await services.lcodeTaskService.setTaskLocked({ ...target, locked: !locked });
      projectCommittedLock(target, Boolean(meta.locked));
    } catch (error) {
      logger.warn("[useTaskLockAction] setTaskLocked failed", error);
      reportFailure();
    } finally {
      pendingLocks.delete(key);
    }
  }, [intl, locked, rpcReady, services, taskId, workspaceIdentity, workspacePath]);
}
