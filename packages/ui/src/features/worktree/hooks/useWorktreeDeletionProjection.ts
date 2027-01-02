import { useCallback } from "react";
import type { WorktreeBinding } from "@lcode/services";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { removeTaskFromTaskCaches } from "@/features/sidebar/model/taskListMetaSync.js";
import { closeCrossWorkspacePanesForWorkspaceKey } from "@/features/app-shell/model/workspaceRuntimeRelease.js";
import { isWorktreeSidebarWorkspace } from "@/features/worktree/model/worktreeSidebar.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { evictWorkspaceConnection } from "@/features/conversation/transport/workspaceConnectionRegistry.js";

export function useWorktreeDeletionProjection() {
  const tabs = useTabStoreApi();
  return useCallback(
    (binding: WorktreeBinding) => {
      // 外部树的 deleted 只表示移除登记，历史会话、标签页和执行目录均未被删除。
      if (binding.external) return;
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
