import { useMemo } from "react";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { resolveWorkspaceRemoteSessionId } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { createSidebarRootIndex, projectRef } from "@/features/sidebar/tree/sidebarReferences.js";
import {
  isWorkspaceMenuTabVisibleInEmptyState,
  type WorkspaceProjectMenuTab,
} from "@/features/sidebar/workspaceProjectMenu.js";

function getRemoteWorkspaceSearchText(workspaceTab: WorkspaceProjectMenuTab) {
  if (!workspaceTab.remoteTarget) return workspaceTab.workspaceIdentity ?? "";
  return [
    formatRemoteWorkspaceTargetSubtitle(workspaceTab.remoteTarget),
    workspaceTab.workspaceIdentity,
  ]
    .filter(Boolean)
    .join(" ");
}

/** 过滤新建会话空态下拉菜单中的可见项目，结合 session store 解析实时远程连接态。 */
export function useVisibleWorkspaceMenuTabs({
  workspaceTabs,
  getListTitle,
  searchQuery,
}: {
  workspaceTabs: ReadonlyArray<WorkspaceProjectMenuTab>;
  getListTitle: (workspacePath: string) => string;
  searchQuery: string;
}) {
  const rootOrders = useSidebarOrganization()?.snapshot.rootOrders;
  const orderedTabs = useMemo(() => {
    // 注册表顺序可能与侧栏拖拽后的顺序不同。按同一项目引用排序，未排序的候选保留原序。
    if (!rootOrders?.some((entry) => entry.kind === "project")) return workspaceTabs;
    const rootIndex = createSidebarRootIndex(rootOrders);
    return [...workspaceTabs].sort((a, b) => rootIndex(projectRef(a)) - rootIndex(projectRef(b)));
  }, [workspaceTabs, rootOrders]);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  const sessionIdByWorkspacePath = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspacePath,
  );
  return useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const remoteSessionState = {
      sessionsById,
      sessionIdByWorkspaceIdentity,
      sessionIdByWorkspacePath,
    };
    // 截取前五项会让后续项目和搜索结果无法选择。只限制菜单滚动区的高度。
    return orderedTabs
      .filter((workspaceTab) =>
        isWorkspaceMenuTabVisibleInEmptyState(
          workspaceTab,
          workspaceTab.remoteSessionId ||
            resolveWorkspaceRemoteSessionId(workspaceTab, remoteSessionState),
        ),
      )
      .filter((workspaceTab) => {
        if (!normalizedQuery) return true;
        return [
          getListTitle(workspaceTab.workspacePath),
          workspaceTab.label,
          workspaceTab.workspacePath,
          getRemoteWorkspaceSearchText(workspaceTab),
        ]
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery);
      });
  }, [
    orderedTabs,
    getListTitle,
    searchQuery,
    sessionsById,
    sessionIdByWorkspaceIdentity,
    sessionIdByWorkspacePath,
  ]);
}
