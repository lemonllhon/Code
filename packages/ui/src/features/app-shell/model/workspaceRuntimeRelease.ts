import type { ILCodeAgentService, ILCodeTaskService } from "@lcode/services";
import {
  isWorkspaceTab,
  type TabStore,
  type WorkspaceTabState,
} from "@/features/app-shell/store/tabStore.js";
import { logger } from "@/shared/lib/logger.js";
import {
  paneWorkspaceKey,
  usePaneLayoutStore,
} from "@/features/conversation/workbench/paneLayoutStore.js";
import { useWorkbenchGroupStore } from "@/features/conversation/workbench/workbenchGroupStore.js";
import {
  evictWorkspaceConnection,
  expediteIdleWorkspaceReclaim,
} from "@/features/conversation/transport/workspaceConnectionRegistry.js";

/**
 * 关闭分屏与工作台分组中绑定到目标 workspaceKey 的跨工作区窗格。
 * 原因：分屏副窗格与工作台分组跨 workspace tab 常驻；仅关闭 tabStore 标签页会让被移除/删除项目的副窗格继续持有连接租约。
 * 修复依据：通过各自单一状态 owner（usePaneLayoutStore / useWorkbenchGroupStore）折叠归属该 workspaceKey 的窗格。
 */
export function closeCrossWorkspacePanesForWorkspaceKey(workspaceKey: string): void {
  for (const [paneId, binding] of Object.entries(usePaneLayoutStore.getState().panes)) {
    if (paneWorkspaceKey(binding.workspaceScope) === workspaceKey) {
      usePaneLayoutStore.getState().closePane(paneId);
    }
  }
  for (const [groupId, group] of Object.entries(useWorkbenchGroupStore.getState().groups)) {
    for (const [paneId, binding] of Object.entries(group.panes)) {
      if (paneWorkspaceKey(binding.workspaceScope) === workspaceKey) {
        useWorkbenchGroupStore.getState().closePane(groupId, paneId);
      }
    }
  }
}

export async function releaseWorkspaceRuntimeAfterProjectRemoval({
  tab,
  lcodeTaskService,
}: {
  tab: Pick<WorkspaceTabState, "workspacePath" | "workspaceIdentity">;
  lcodeTaskService: Partial<Pick<ILCodeTaskService, "releaseWorkspacePreparation">>;
}): Promise<void> {
  const workspaceIdentity = tab.workspaceIdentity?.trim() || undefined;
  const workspaceKey = workspaceIdentity ?? tab.workspacePath;
  closeCrossWorkspacePanesForWorkspaceKey(workspaceKey);
  evictWorkspaceConnection({
    workspacePath: tab.workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  if (typeof lcodeTaskService.releaseWorkspacePreparation !== "function") return;
  try {
    await lcodeTaskService.releaseWorkspacePreparation({
      workspacePath: tab.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    });
  } catch (error) {
    // Windows 会把 Agent/终端子进程 cwd 视为目录占用；移除项目必须主动释放 runtime。
    // 释放失败不能回滚 UI 移除，只记录 workspace key 方便定位残留进程。
    logger.error("[WorkspaceSidebarItem] 移除 workspace 后释放 runtime 失败", {
      workspaceKey,
      error,
    });
  }
}

/**
 * 项目「从侧边栏移除」或「归档项目」提交后的本地标签页、分屏与空闲 Agent 回收。
 * 原因：原导航动作只写入 sidebarHiddenAt/archivedAt，不关闭本机打开标签与分屏，也不冲刷 10 分钟连接保温，
 * 导致已移除/归档的本机项目继续在后台持有 Agent 进程、终端 PTY 与文件监听。
 * 修复依据：同目录无活动兄弟项目时，远端项目保留标签与连接（避免触发远端断连及凭据清理），
 * 本机项目关闭窗口标签（保留内存展开偏好以便同会话恢复）并加速执行 releaseIdleWorkspace 空闲门禁回收。
 */
export function reclaimWorkspaceAfterNavigationHideOrArchive({
  scope,
  projectId,
  hasActiveSiblingOnSameSource,
  tabs,
  lcodeAgentService,
}: {
  scope: { workspacePath: string; workspaceIdentity?: string };
  projectId?: string;
  hasActiveSiblingOnSameSource: boolean;
  tabs: TabStore | null;
  lcodeAgentService?: Partial<Pick<ILCodeAgentService, "releaseIdleWorkspace">>;
}): void {
  const workspaceIdentity = scope.workspaceIdentity?.trim() || undefined;
  const workspaceKey = workspaceIdentity ?? scope.workspacePath;
  const isRemote = Boolean(workspaceIdentity);

  if (hasActiveSiblingOnSameSource) {
    if (!isRemote && projectId && tabs) {
      for (const tab of tabs.getState().tabs) {
        if (
          isWorkspaceTab(tab) &&
          !tab.workspaceIdentity?.trim() &&
          tab.workspacePath === scope.workspacePath &&
          tab.localProjectId === projectId
        ) {
          tabs.getState().closeTab(tab.id);
        }
      }
    }
    return;
  }

  closeCrossWorkspacePanesForWorkspaceKey(workspaceKey);

  if (isRemote) {
    if (!tabs) return;
    const state = tabs.getState();
    const active = state.tabs.find((tab) => tab.id === state.activeTabId);
    if (
      active &&
      isWorkspaceTab(active) &&
      (active.workspaceIdentity?.trim() || active.workspacePath) === workspaceKey
    ) {
      const replacement = state.tabs.find(
        (tab) =>
          isWorkspaceTab(tab) &&
          (tab.workspaceIdentity?.trim() || tab.workspacePath) !== workspaceKey,
      );
      if (replacement) state.activateTab(replacement.id);
    }
    return;
  }

  if (tabs) {
    const wasExpanded = tabs.getState().expandedWorkspacePaths.has(scope.workspacePath);
    for (const tab of tabs.getState().tabs) {
      if (
        isWorkspaceTab(tab) &&
        !tab.workspaceIdentity?.trim() &&
        tab.workspacePath === scope.workspacePath &&
        tab.workspacePurpose !== "conversation"
      ) {
        tabs.getState().closeTab(tab.id);
      }
    }
    if (wasExpanded && !tabs.getState().expandedWorkspacePaths.has(scope.workspacePath)) {
      const expandedWorkspacePaths = new Set(tabs.getState().expandedWorkspacePaths);
      expandedWorkspacePaths.add(scope.workspacePath);
      tabs.setState({ expandedWorkspacePaths });
    }
  }

  const expedited = expediteIdleWorkspaceReclaim({ workspacePath: scope.workspacePath });
  if (!expedited && typeof lcodeAgentService?.releaseIdleWorkspace === "function") {
    void lcodeAgentService
      .releaseIdleWorkspace({ workspacePath: scope.workspacePath })
      .catch((error: unknown) => {
        logger.warn("[useProjectNavigationActions] 移除/归档后触发空闲回收失败", {
          workspaceKey,
          error,
        });
      });
  }
}
