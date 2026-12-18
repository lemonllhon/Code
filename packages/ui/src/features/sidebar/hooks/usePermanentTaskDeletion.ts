import { createElement, useCallback, useRef } from "react";
import type { LCodeTaskMeta } from "@lcode/shared";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { toast } from "@/components/ui/toast.js";
import { clearV4ComposerDraft } from "@/features/composer/core/composerDraftStore.js";
import {
  getTaskListAttention,
  isTaskListRowActive,
} from "@/features/conversation/transport/taskListRowActivity.js";
import {
  paneWorkspaceKey,
  usePaneLayoutStore,
  V4_PRIMARY_PANE_ID,
} from "@/features/conversation/workbench/paneLayoutStore.js";
import { useWorkbenchGroupStore } from "@/features/conversation/workbench/workbenchGroupStore.js";
import { useRemotePinnedTaskStore } from "@/features/remote-connection/store/remotePinnedTaskStore.js";
import { useRemoteTimelineTaskStore } from "@/features/remote-connection/store/remoteTimelineTaskStore.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { removeTaskFromTaskCaches } from "@/features/sidebar/model/taskListMetaSync.js";
import { PermanentTaskDeleteDescription } from "@/features/sidebar/tasks/PermanentTaskDeleteDescription.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { evictPersistedTaskSnapshotCache } from "@/shared/hooks/useLCodeTaskService.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { logger } from "@/shared/lib/logger.js";

function closeWorkbenchPanesForDeletedTask(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}): void {
  const targetKey = params.workspaceIdentity?.trim() || params.workspacePath;
  for (const [paneId, binding] of Object.entries(usePaneLayoutStore.getState().panes)) {
    if (
      binding.sessionId === params.taskId &&
      paneWorkspaceKey(binding.workspaceScope) === targetKey
    ) {
      usePaneLayoutStore.getState().closePane(paneId);
    }
  }
  for (const [groupId, group] of Object.entries(useWorkbenchGroupStore.getState().groups)) {
    if (
      group.primaryBinding.sessionId === params.taskId &&
      paneWorkspaceKey(group.primaryBinding.workspaceScope) === targetKey
    ) {
      useWorkbenchGroupStore.getState().closePane(groupId, V4_PRIMARY_PANE_ID);
      continue;
    }
    for (const [paneId, binding] of Object.entries(group.panes)) {
      if (
        binding.sessionId === params.taskId &&
        paneWorkspaceKey(binding.workspaceScope) === targetKey
      ) {
        useWorkbenchGroupStore.getState().closePane(groupId, paneId);
      }
    }
  }
}

export function finalizePermanentTaskDeletion(params: {
  task: Pick<LCodeTaskMeta, "taskId" | "workspacePath" | "workspaceIdentity">;
  organization?: ReturnType<typeof useSidebarOrganization>;
}): void {
  const { task, organization } = params;
  removeTaskFromTaskCaches({
    workspacePath: task.workspacePath,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
  });
  clearV4ComposerDraft(task.workspacePath, task.workspaceIdentity, task.taskId);
  evictPersistedTaskSnapshotCache({
    workspacePath: task.workspacePath,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
  });
  closeWorkbenchPanesForDeletedTask({
    workspacePath: task.workspacePath,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
  });
  if (task.workspaceIdentity) {
    useRemotePinnedTaskStore
      .getState()
      .removeTask(task.workspacePath, task.taskId, task.workspaceIdentity);
    useRemoteTimelineTaskStore
      .getState()
      .removeTask(task.workspacePath, task.taskId, task.workspaceIdentity);
  }
  void organization?.run([{ type: "forget", entries: [taskSidebarRef(task)] }], {
    reconcile: true,
  });
}

type PermanentDeleteTaskTarget =
  | LCodeTaskMeta
  | (Pick<LCodeTaskMeta, "taskId" | "workspacePath"> &
      Partial<Pick<LCodeTaskMeta, "workspaceIdentity" | "title" | "forkedFromTaskId" | "locked">>);

function isTaskMetaBusy(task: PermanentDeleteTaskTarget): boolean {
  return "traceId" in task && (isTaskListRowActive(task) || getTaskListAttention(task) !== null);
}

export function usePermanentTaskDeletion(params: {
  task: PermanentDeleteTaskTarget | null;
  remoteSessionId?: string;
  fallbackTitle?: string | null;
  isRunning?: boolean;
  onBeforeDelete?: () => void;
}) {
  const { task, remoteSessionId, fallbackTitle, isRunning, onBeforeDelete } = params;
  const { intl } = useLCodeIntl();
  const sidebarText = useSidebarText();
  const confirmDialog = useConfirmDialog();
  const organization = useSidebarOrganization();
  const resolved = useWorkspaceServicesResolution(
    task?.workspacePath ?? "",
    remoteSessionId,
    task?.workspaceIdentity,
  );
  const inFlightRef = useRef(false);

  return useCallback(async () => {
    if (!task?.taskId || !task.workspacePath || inFlightRef.current || !resolved.rpcReady) {
      return;
    }
    if (task.locked) {
      toast(sidebarText("deleteTaskLocked"));
      return;
    }
    const busy = Boolean(isRunning) || isTaskMetaBusy(task);
    if (busy) {
      toast(sidebarText("deleteTaskRunning"));
      return;
    }
    const displayTitle =
      task.title?.trim() ||
      fallbackTitle?.trim() ||
      intl.formatMessage({
        id: task.forkedFromTaskId ? "taskList.forkedUntitled" : "taskList.untitled",
      });
    const confirmed = await confirmDialog({
      title: sidebarText("deleteTaskTitle"),
      description: createElement(PermanentTaskDeleteDescription, { title: displayTitle }),
      confirmLabel: sidebarText("deleteTaskConfirm"),
      confirmVariant: "destructive",
    });
    if (!confirmed || inFlightRef.current) return;
    if (Boolean(isRunning) || isTaskMetaBusy(task)) {
      toast(sidebarText("deleteTaskRunning"));
      return;
    }
    inFlightRef.current = true;
    onBeforeDelete?.();
    try {
      await resolved.services.lcodeTaskService.deleteTask({
        taskId: task.taskId,
        workspacePath: task.workspacePath,
        ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
        purgeHistory: true,
        purgeCliSession: true,
      });
      finalizePermanentTaskDeletion({ task, organization });
    } catch (error) {
      const message = getErrorMessage(error);
      if (error instanceof Error && "code" in error && error.code === "TASK_LOCKED") {
        toast(sidebarText("deleteTaskLocked"));
      } else if (/running|stop it before deleting/i.test(message)) {
        toast(sidebarText("deleteTaskRunning"));
      } else {
        logger.error("[usePermanentTaskDeletion] deleteTask failed", error);
        toast(sidebarText("deleteTaskFailed"));
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [
    confirmDialog,
    fallbackTitle,
    intl,
    isRunning,
    onBeforeDelete,
    organization,
    resolved.rpcReady,
    resolved.services,
    sidebarText,
    task,
  ]);
}
