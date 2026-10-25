import { useMemo } from "react";
import { useGlobalTaskList } from "./useGlobalTaskList.js";
import {
  quickConversationTaskStatus,
  selectQuickConversationTasks,
  type QuickConversationScope,
} from "@/quick-conversation/quickConversationTasks.js";

/** 两种宠物呈现只派生同一 Controller 的当前作用域事实，不维护另一份任务状态。 */
export function usePetActivity(scope: QuickConversationScope) {
  const workspaceTabs = useMemo(
    () => [scope],
    [scope.workspacePath, scope.workspaceIdentity, scope.remoteSessionId],
  );
  const { items, error } = useGlobalTaskList({
    kind: "active",
    workspaceTabs,
    sortBy: "updated",
    searchQuery: "",
    expanded: false,
    collapsedLimit: 24,
  });
  const tasks = selectQuickConversationTasks(items, scope);
  return error ? "offline" : tasks[0] ? quickConversationTaskStatus(tasks[0]) : "idle";
}
