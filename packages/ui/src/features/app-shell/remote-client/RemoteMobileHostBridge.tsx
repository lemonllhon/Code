import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import type { LCodeSessionStoreState } from "@/features/conversation/store/lcodeSessionStoreTypes.js";
import {
  buildGitRepositoryCacheKey,
  peekCachedGitBranch,
  subscribeGitRepositoryCache,
} from "@/features/git/hooks/gitRepositoryCache.js";
import { useTabStore, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import {
  isSettingsTab,
  isWorkspaceTab,
  type WindowTabState,
} from "@/features/app-shell/store/tabStore.js";
import { getPathLeaf } from "@/shared/lib/path.js";

export type RemoteWorkspaceAgentState = "idle" | "running" | "waiting_approval";

export interface RemoteWorkspaceSummary {
  workspaceName: string | null;
  gitBranch: string | null;
  agentState: RemoteWorkspaceAgentState;
  runningTasks: number;
  pendingApprovals: number;
}

export const REMOTE_WORKSPACE_SUMMARY_EVENT = "lcode:remote-workspace-summary";

interface RemoteMobileHostWindow extends Window {
  __lremoteWorkspaceSummary?: RemoteWorkspaceSummary;
  __lremoteHandleBack?: () => boolean;
}

function areSummariesEqual(
  left: RemoteWorkspaceSummary | null,
  right: RemoteWorkspaceSummary,
): boolean {
  if (!left) return false;
  return (
    left.workspaceName === right.workspaceName &&
    left.gitBranch === right.gitBranch &&
    left.agentState === right.agentState &&
    left.runningTasks === right.runningTasks &&
    left.pendingApprovals === right.pendingApprovals
  );
}

export function deriveRemoteWorkspaceSummary(params: {
  tabs: readonly WindowTabState[];
  activeTabId: string | null;
  activeWorkspacePath: string | null;
  activeWorkspaceIdentity: string | null;
  workspaces: LCodeSessionStoreState["workspaces"];
  lookupGitBranch?: (input: {
    workspacePath: string;
    workspaceKey: string;
    remoteSessionId?: string | null;
  }) => string | null;
}): RemoteWorkspaceSummary {
  const activeTab = params.tabs.find((tab) => tab.id === params.activeTabId) ?? null;
  const workspaceTab =
    activeTab && isWorkspaceTab(activeTab)
      ? activeTab
      : activeTab && isSettingsTab(activeTab) && activeTab.returnWorkspaceTabId
        ? (params.tabs.find(
            (tab) => tab.id === activeTab.returnWorkspaceTabId && isWorkspaceTab(tab),
          ) ?? null)
        : (params.tabs.find(
            (tab) =>
              isWorkspaceTab(tab) &&
              tab.workspacePath === params.activeWorkspacePath &&
              (tab.workspaceIdentity ?? null) === (params.activeWorkspaceIdentity ?? null),
          ) ??
          params.tabs.find(isWorkspaceTab) ??
          null);

  const resolvedPath =
    (workspaceTab && isWorkspaceTab(workspaceTab) ? workspaceTab.workspacePath : null) ??
    params.activeWorkspacePath ??
    null;
  const resolvedIdentity =
    (workspaceTab && isWorkspaceTab(workspaceTab) ? workspaceTab.workspaceIdentity : null) ??
    params.activeWorkspaceIdentity ??
    null;
  const resolvedRemoteSessionId =
    workspaceTab && isWorkspaceTab(workspaceTab) ? (workspaceTab.remoteSessionId ?? null) : null;

  const workspaceName = resolvedPath ? getPathLeaf(resolvedPath) || resolvedPath : null;
  const workspaceKey = resolvedIdentity?.trim() || resolvedPath || "";
  const gitBranch =
    resolvedPath && workspaceKey
      ? (params.lookupGitBranch?.({
          workspacePath: resolvedPath,
          workspaceKey,
          remoteSessionId: resolvedRemoteSessionId,
        }) ?? null)
      : null;

  let runningTasks = 0;
  let pendingApprovals = 0;
  for (const workspace of Object.values(params.workspaces)) {
    if (!workspace) continue;
    for (const runtime of Object.values(workspace.taskRuntimeByTaskId)) {
      if (
        runtime &&
        (runtime.status === "creating" ||
          runtime.status === "restoring" ||
          runtime.status === "streaming")
      ) {
        runningTasks += 1;
      }
    }
    for (const taskUi of Object.values(workspace.taskUiByTaskId)) {
      if (!taskUi) continue;
      const approvalIds = new Set<string>();
      if (taskUi.permissionRequest?.requestId) {
        approvalIds.add(`perm:${taskUi.permissionRequest.requestId}`);
      }
      for (const item of taskUi.pendingPermissionRequests ?? []) {
        if (item?.requestId) approvalIds.add(`perm:${item.requestId}`);
      }
      if (taskUi.elicitationRequest?.requestId) {
        approvalIds.add(`elic:${taskUi.elicitationRequest.requestId}`);
      }
      for (const item of taskUi.pendingElicitationRequests ?? []) {
        if (item?.requestId) approvalIds.add(`elic:${item.requestId}`);
      }
      pendingApprovals += approvalIds.size;
    }
  }

  const agentState: RemoteWorkspaceAgentState =
    pendingApprovals > 0 ? "waiting_approval" : runningTasks > 0 ? "running" : "idle";

  return {
    workspaceName,
    gitBranch,
    agentState,
    runningTasks,
    pendingApprovals,
  };
}

function isElementVisible(element: Element | null): element is HTMLElement {
  if (!element || typeof (element as HTMLElement).click !== "function") {
    return false;
  }
  const htmlEl = element as HTMLElement;
  if (htmlEl.closest('[hidden], [inert], [aria-hidden="true"]')) {
    // 抽屉遮罩本身带有 aria-hidden="true" 用于无障碍隐藏，但仍是可点击关闭层
    if (htmlEl.getAttribute("data-workspace-drawer-backdrop") !== "true") {
      return false;
    }
    if (htmlEl.closest("[hidden], [inert]")) {
      return false;
    }
  }
  if (typeof htmlEl.getClientRects === "function" && htmlEl.getClientRects().length === 0) {
    return false;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const style = window.getComputedStyle(htmlEl);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  return true;
}

export function handleRemoteMobileBack(
  doc: Document,
  options: {
    isSettingsActive: () => boolean;
    returnFromSettings: () => void;
  },
): boolean {
  // 1. 打开的模态弹窗、确认框或下拉菜单：优先派发 Escape 或点击关闭控件
  const overlays = Array.from(
    doc.querySelectorAll(
      '[role="alertdialog"][data-state="open"], [role="dialog"][data-state="open"]:not([data-workspace-panel-drawer]), [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    ),
  ).filter(isElementVisible);
  const topOverlay = overlays.at(-1);
  if (topOverlay) {
    const target = (doc.activeElement as HTMLElement | null) ?? topOverlay;
    const KeyboardEventCtor =
      doc.defaultView?.KeyboardEvent ??
      (typeof KeyboardEvent !== "undefined" ? KeyboardEvent : undefined);
    if (KeyboardEventCtor) {
      target.dispatchEvent(
        new KeyboardEventCtor("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      target.dispatchEvent(
        new KeyboardEventCtor("keyup", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    if (topOverlay.getAttribute("data-state") === "open") {
      const closeButton = topOverlay.querySelector(
        '[data-slot="dialog-close"]:not(:disabled), button[data-radix-collection-item]:not(:disabled)',
      );
      if (
        closeButton &&
        closeButton.getAttribute("data-slot") === "dialog-close" &&
        isElementVisible(closeButton)
      ) {
        closeButton.click();
      }
    }
    return true;
  }

  // 2. 移动端左右抽屉（侧边栏 / 右侧 Git·预览·终端面板）遮罩
  const drawerBackdrop = doc.querySelector('[data-workspace-drawer-backdrop="true"]');
  if (isElementVisible(drawerBackdrop)) {
    drawerBackdrop.click();
    return true;
  }

  // 3. 设置页覆盖层
  const settingsPage = doc.querySelector('[data-testid="settings-page"]');
  if (options.isSettingsActive() || isElementVisible(settingsPage)) {
    options.returnFromSettings();
    return true;
  }

  // 4. 自动化或插件市场等二级主视图：点击顶栏返回按钮回到主会话视图
  const automationsOpen = isElementVisible(doc.getElementById("automations-main-toast-anchor"));
  const shellOpen = isElementVisible(doc.querySelector('[data-workspace-shell="true"]'));
  const chatFrameOpen = isElementVisible(
    doc.querySelector('[data-workspace-conversation-frame="true"]'),
  );
  if (automationsOpen || (shellOpen && !chatFrameOpen)) {
    const navBack = doc.querySelector('[data-testid="desktop-top-nav-back"]:not(:disabled)');
    if (isElementVisible(navBack)) {
      navBack.click();
      return true;
    }
  }

  return false;
}

export function RemoteMobileHostBridge({ enabled }: { enabled: boolean }) {
  const tabStoreApi = useTabStoreApi();
  const tabSnapshot = useTabStore(
    useShallow((state) => ({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
      activeWorkspacePath: state.activeWorkspacePath,
      activeWorkspaceIdentity: state.activeWorkspaceIdentity,
    })),
  );
  const workspaces = useLCodeSessionStore((state) => state.workspaces);
  const [gitCacheRevision, setGitCacheRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    return subscribeGitRepositoryCache(() => {
      setGitCacheRevision((rev) => rev + 1);
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const hostWindow = window as RemoteMobileHostWindow;
    const nextSummary = deriveRemoteWorkspaceSummary({
      ...tabSnapshot,
      workspaces,
      lookupGitBranch: ({ workspacePath, workspaceKey, remoteSessionId }) =>
        peekCachedGitBranch(
          buildGitRepositoryCacheKey({
            workspacePath,
            workspaceKey,
            remoteSessionId,
          }),
        ),
    });
    if (!areSummariesEqual(hostWindow.__lremoteWorkspaceSummary ?? null, nextSummary)) {
      hostWindow.__lremoteWorkspaceSummary = nextSummary;
      window.dispatchEvent(
        new CustomEvent<RemoteWorkspaceSummary>(REMOTE_WORKSPACE_SUMMARY_EVENT, {
          detail: nextSummary,
        }),
      );
    }
  }, [enabled, gitCacheRevision, tabSnapshot, workspaces]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof document === "undefined") return;
    const hostWindow = window as RemoteMobileHostWindow;
    const backHandler = () =>
      handleRemoteMobileBack(document, {
        isSettingsActive: () => {
          const state = tabStoreApi.getState();
          const active = state.tabs.find((tab) => tab.id === state.activeTabId);
          return Boolean(active && isSettingsTab(active));
        },
        returnFromSettings: () => {
          tabStoreApi.getState().returnFromSettings();
        },
      });
    hostWindow.__lremoteHandleBack = backHandler;
    return () => {
      if (hostWindow.__lremoteHandleBack === backHandler) {
        delete hostWindow.__lremoteHandleBack;
      }
      delete hostWindow.__lremoteWorkspaceSummary;
    };
  }, [enabled, tabStoreApi]);

  return null;
}
