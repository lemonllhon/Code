import { useMemo } from "react";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { resolveWorkspaceRemoteSessionId } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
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
    return workspaceTabs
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
      })
      .slice(0, 5);
  }, [
    workspaceTabs,
    getListTitle,
    searchQuery,
    sessionsById,
    sessionIdByWorkspaceIdentity,
    sessionIdByWorkspacePath,
  ]);
}
