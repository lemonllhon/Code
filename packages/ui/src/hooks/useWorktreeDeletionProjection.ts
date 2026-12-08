import { useCallback } from "react";
import type { WorktreeBinding } from "@lcode/services";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/store/lcodeSessionStore.js";
import { removeTaskFromTaskCaches } from "@/lib/taskListMetaSync.js";
import { closeCrossWorkspacePanesForWorkspaceKey } from "@/lib/workspaceRuntimeRelease.js";
import { isWorktreeSidebarWorkspace } from "@/lib/worktreeSidebar.js";
import { useWorktreeLifecycleStore } from "@/store/worktreeLifecycleStore.js";
import { evictWorkspaceConnection } from "@/v4/workspaceConnectionRegistry.js";

export function useWorktreeDeletionProjection() {
  const tabs = useTabStoreApi();
  return useCallback(
    (binding: WorktreeBinding) => {
      // 管理页接收 owner 的精确删除事实后才清理索引，不影响同路径的另一远端身份。
      for (const scope of [
        {
          workspacePath: binding.originalWorkspacePath,
          workspaceIdentity: binding.originalWorkspaceIdentity,
        },
        { workspacePath: binding.workspacePath, workspaceIdentity: binding.workspaceIdentity },
      ]) {
        for (const taskId of binding.deletion?.sessionIds ??
          (binding.taskId ? [binding.taskId] : []))
          removeTaskFromTaskCaches({ ...scope, taskId });
        useLCodeSessionStore
          .getState()
          .bumpTaskListVersion(scope.workspacePath, scope.workspaceIdentity);
      }
      for (const tab of tabs.getState().tabs)
        if (tab.kind === "workspace" && isWorktreeSidebarWorkspace(tab, [binding]))
          tabs.getState().closeTab(tab.id);
      for (const checkoutPath of new Set(
        [binding.checkoutPath, binding.workspacePath].filter(
          (candidate): candidate is string =>
            Boolean(candidate) && candidate !== binding.originalWorkspacePath,
        ),
      )) {
        const checkoutKey = binding.workspaceIdentity?.trim() || checkoutPath;
        closeCrossWorkspacePanesForWorkspaceKey(checkoutKey);
        evictWorkspaceConnection({
          workspacePath: checkoutPath,
          ...(binding.workspaceIdentity ? { workspaceIdentity: binding.workspaceIdentity } : {}),
        });
        useWorktreeLifecycleStore
          .getState()
          .retireExecutionScope(checkoutPath, binding.workspaceIdentity);
      }
    },
    [tabs],
  );
}
