import { useCallback } from "react";
import type { WorktreeBinding } from "@lcode/services";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { finalizePermanentTaskDeletion } from "@/features/sidebar/hooks/usePermanentTaskDeletion.js";
import { removeTaskFromTaskCaches } from "@/features/sidebar/model/taskListMetaSync.js";
import { closeCrossWorkspacePanesForWorkspaceKey } from "@/features/app-shell/model/workspaceRuntimeRelease.js";
import { isWorktreeSidebarWorkspace } from "@/features/worktree/model/worktreeSidebar.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { evictWorkspaceConnection } from "@/features/conversation/transport/workspaceConnectionRegistry.js";

export function useWorktreeDeletionProjection() {
  const tabs = useTabStoreApi();
  return useCallback(
    (binding: WorktreeBinding) => {
      // 外部树只能按 Host 返回的精确清单清理聊天，旧版仅移除登记时不能按 taskId 推断。
      const sessionIds =
        binding.deletion?.sessionIds ??
        (!binding.external && binding.taskId ? [binding.taskId] : []);
      // 管理页接收 owner 的精确删除事实后才清理索引，不影响同路径的另一远端身份。
      for (const scope of [
        {
          workspacePath: binding.originalWorkspacePath,
          workspaceIdentity: binding.originalWorkspaceIdentity,
        },
        { workspacePath: binding.workspacePath, workspaceIdentity: binding.workspaceIdentity },
      ]) {
        for (const taskId of sessionIds) {
          // 外部树仍保留目录，只按会话关闭面板并清掉草稿、快照和列表缓存。
          if (binding.external) finalizePermanentTaskDeletion({ task: { ...scope, taskId } });
          else removeTaskFromTaskCaches({ ...scope, taskId });
        }
        useLCodeSessionStore
          .getState()
          .bumpTaskListVersion(scope.workspacePath, scope.workspaceIdentity);
      }
      // 外部路径可被别的工作树重新使用。保留窗口、连接和同目录下的其他会话。
      if (binding.external) return;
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
