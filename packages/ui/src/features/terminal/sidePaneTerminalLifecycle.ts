import { useEffect, useRef } from "react";
import { clearConversationSelectionReferenceScope } from "@/features/conversation/model/conversationSelectionReference.js";
import { subscribeTaskLifecycle } from "@/features/sidebar/model/taskLifecycleEvents.js";
import {
  getSidePaneCollapsedPreference,
  readTaskSidePaneMemoryState,
  saveTaskSidePaneCollapsedPreference,
} from "@/features/app-shell/model/taskSidePaneMemory.js";
import {
  closeSidePaneTab,
  closeSidePaneTabForParent,
  type WorkspaceSidePaneState,
  type WorkspaceSidePaneTab,
} from "@/features/app-shell/model/workspaceSidePane.js";
import { logger } from "@/shared/lib/logger.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { sidePaneTerminalSessionRegistry } from "./sidePaneTerminalSessionRegistry.js";

type DraftSidePanePromotionListener = (promotedTaskId: string) => void;
const draftPromotionListeners = new Map<string, Set<DraftSidePanePromotionListener>>();

function subscribeDraftSidePanePromotion(
  workspaceKey: string,
  listener: DraftSidePanePromotionListener,
): () => void {
  const existing = draftPromotionListeners.get(workspaceKey) ?? new Set();
  existing.add(listener);
  draftPromotionListeners.set(workspaceKey, existing);
  return () => {
    existing.delete(listener);
    if (existing.size === 0) draftPromotionListeners.delete(workspaceKey);
  };
}

/** 草稿首条消息创建正式会话时通知侧栏将草稿期打开的 tab 归属无缝迁移到新 taskId。 */
export function requestDraftSidePanePromotion(workspaceKey: string, promotedTaskId: string): void {
  const listeners = draftPromotionListeners.get(workspaceKey);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(promotedTaskId);
  }
}

export function promoteDraftSidePaneOwnership(
  state: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    draftOwnerId: string | null;
    promotedTaskId: string;
  },
): WorkspaceSidePaneState | null {
  if (!state || !options.promotedTaskId) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    const matchesWorkspace = tab.workspaceKey == null || tab.workspaceKey === options.workspaceKey;
    const isDraftOwned =
      tab.ownerTaskId === null ||
      (options.draftOwnerId !== null && tab.ownerTaskId === options.draftOwnerId);
    if (!matchesWorkspace || !isDraftOwned) return tab;
    changed = true;
    return {
      ...tab,
      ownerTaskId: options.promotedTaskId,
    } as WorkspaceSidePaneTab;
  });
  return changed ? { ...state, tabs } : state;
}

export function releaseDraftOwnedTerminalSidePaneTabs(
  state: WorkspaceSidePaneState | null,
  options: {
    workspaceKey: string;
    draftOwnerId: string | null;
    activeTaskId: string | null;
  },
): { state: WorkspaceSidePaneState | null; releasedTabIds: string[] } {
  if (!state) return { state, releasedTabIds: [] };
  const closingTabs = state.tabs.filter(
    (tab) =>
      tab.type === "terminal" &&
      (tab.workspaceKey == null || tab.workspaceKey === options.workspaceKey) &&
      (tab.ownerTaskId === null ||
        (options.draftOwnerId !== null && tab.ownerTaskId === options.draftOwnerId)),
  );
  if (closingTabs.length === 0) return { state, releasedTabIds: [] };
  const releasedTabIds: string[] = [];
  let next: WorkspaceSidePaneState | null = state;
  for (const tab of closingTabs) {
    sidePaneTerminalSessionRegistry.release(tab.id);
    releasedTabIds.push(tab.id);
    next = closeSidePaneTabForParent(next, tab.id, options.activeTaskId);
  }
  return { state: next, releasedTabIds };
}

export function cleanupTaskEndedSidePaneTabs(options: {
  state: WorkspaceSidePaneState | null;
  taskId: string;
  activeTaskId: string | null;
  isCurrentWorkspace: boolean;
  closeSelectionRuntime: (
    tab: Extract<WorkspaceSidePaneTab, { type: "selection-side-chat" }>,
  ) => void;
}): { state: WorkspaceSidePaneState | null; closedCount: number } {
  const { state, taskId, activeTaskId, isCurrentWorkspace, closeSelectionRuntime } = options;
  if (!state) return { state, closedCount: 0 };
  const closingTabs = state.tabs.filter(
    (tab) =>
      (tab.type === "selection-side-chat" && tab.parentSessionId === taskId) ||
      (tab.type === "terminal" && tab.ownerTaskId === taskId),
  );
  if (closingTabs.length === 0) return { state, closedCount: 0 };

  let next: WorkspaceSidePaneState | null = state;
  for (const tab of closingTabs) {
    if (tab.type === "selection-side-chat") {
      closeSelectionRuntime(tab);
    } else if (tab.type === "terminal") {
      // 原因：会话归档或删除后，按 ownerTaskId 隔离的右侧栏终端 tab 不再有任何入口可见，但 registry 仍持有常驻 xterm 与 PTY。
      // 修复依据：任务结束（归档/删除）时同步释放该会话名下的右侧栏终端句柄并移除 tab。
      sidePaneTerminalSessionRegistry.release(tab.id);
    }
    next = isCurrentWorkspace
      ? closeSidePaneTabForParent(next, tab.id, activeTaskId)
      : closeSidePaneTab(next, tab.id);
  }
  return { state: next, closedCount: closingTabs.length };
}

export function useSidePaneTerminalLifecycle(options: {
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  activeWorkspaceKey: string;
  activeTaskId: string | null;
  sidePaneOwnerId: string | null;
  readSidePaneStateForWorkspace: (key: string) => WorkspaceSidePaneState | null;
  commitSidePaneStateForWorkspace: (
    key: string,
    updater: (current: WorkspaceSidePaneState | null) => WorkspaceSidePaneState | null,
  ) => WorkspaceSidePaneState | null;
  syncSidePaneCollapsedWithTabs: (next: WorkspaceSidePaneState | null) => void;
  closeSelectionSideChatRuntime: (
    tab: Extract<WorkspaceSidePaneTab, { type: "selection-side-chat" }>,
  ) => void;
}): void {
  const {
    workspaceAbsPath,
    workspaceIdentity,
    activeWorkspaceKey,
    activeTaskId,
    sidePaneOwnerId,
    readSidePaneStateForWorkspace,
    commitSidePaneStateForWorkspace,
    syncSidePaneCollapsedWithTabs,
    closeSelectionSideChatRuntime,
  } = options;

  const draftFocusVersion = useLCodeSessionStore(
    (state) => state.getWorkspaceState(workspaceAbsPath, workspaceIdentity).draftFocusVersion,
  );
  const draftOwnerRef = useRef<string | null>(activeTaskId === null ? sidePaneOwnerId : null);
  if (activeTaskId === null) {
    draftOwnerRef.current = sidePaneOwnerId;
  }

  useEffect(() => {
    return subscribeDraftSidePanePromotion(activeWorkspaceKey, (promotedTaskId) => {
      const draftOwnerId = draftOwnerRef.current;
      const memory = readTaskSidePaneMemoryState(activeWorkspaceKey);
      const draftCollapsedPref = getSidePaneCollapsedPreference(memory, draftOwnerId);
      // 原因：protocol-v4 草稿态下 draftSessionId 为 null，草稿期新建的侧栏终端打标 ownerTaskId=null，转正后会话隔离过滤会导致 tab 失联隐藏且 PTY 常驻。
      // 修复依据：草稿首条消息晋升正式会话时将草稿名下的侧栏 tab 与折叠偏好一并迁移至 promotedTaskId。
      commitSidePaneStateForWorkspace(activeWorkspaceKey, (current) =>
        promoteDraftSidePaneOwnership(current, {
          workspaceKey: activeWorkspaceKey,
          draftOwnerId,
          promotedTaskId,
        }),
      );
      if (draftCollapsedPref !== undefined) {
        saveTaskSidePaneCollapsedPreference(activeWorkspaceKey, promotedTaskId, draftCollapsedPref);
      }
      draftOwnerRef.current = null;
    });
  }, [activeWorkspaceKey, commitSidePaneStateForWorkspace]);

  const lastDraftFocusRef = useRef({ workspaceKey: activeWorkspaceKey, draftFocusVersion });
  useEffect(() => {
    const previous = lastDraftFocusRef.current;
    if (previous.workspaceKey !== activeWorkspaceKey) {
      lastDraftFocusRef.current = { workspaceKey: activeWorkspaceKey, draftFocusVersion };
      return;
    }
    if (previous.draftFocusVersion === draftFocusVersion) return;
    lastDraftFocusRef.current = { workspaceKey: activeWorkspaceKey, draftFocusVersion };
    if (draftFocusVersion === 0) return;

    // 原因：未晋升草稿中打开右侧栏终端后再次点击“新建任务”，旧草稿被替换但 ownerTaskId=null 的终端 PTY 仍留在 registry。
    // 修复依据：startDraft 递增 draftFocusVersion 时回收当前工作区未晋升草稿遗留的侧栏终端。
    let releasedCount = 0;
    const next = commitSidePaneStateForWorkspace(activeWorkspaceKey, (current) => {
      const result = releaseDraftOwnedTerminalSidePaneTabs(current, {
        workspaceKey: activeWorkspaceKey,
        draftOwnerId: draftOwnerRef.current,
        activeTaskId: null,
      });
      releasedCount = result.releasedTabIds.length;
      return result.state;
    });
    if (releasedCount > 0) {
      syncSidePaneCollapsedWithTabs(next);
      logger.info("[App] 新建草稿时回收未晋升草稿的右侧栏终端", {
        releasedCount,
        workspaceKey: activeWorkspaceKey,
      });
    }
  }, [
    activeWorkspaceKey,
    commitSidePaneStateForWorkspace,
    draftFocusVersion,
    syncSidePaneCollapsedWithTabs,
  ]);

  useEffect(() => {
    return subscribeTaskLifecycle((event) => {
      clearConversationSelectionReferenceScope(event.taskId, event.workspaceKey);
      const currentState = readSidePaneStateForWorkspace(event.workspaceKey);
      if (!currentState) return;
      const isCurrentWorkspace = event.workspaceKey === activeWorkspaceKey;
      let closedCount = 0;
      const next = commitSidePaneStateForWorkspace(event.workspaceKey, (current) => {
        const result = cleanupTaskEndedSidePaneTabs({
          state: current,
          taskId: event.taskId,
          activeTaskId,
          isCurrentWorkspace,
          closeSelectionRuntime: closeSelectionSideChatRuntime,
        });
        closedCount = result.closedCount;
        return result.state;
      });
      if (closedCount === 0) return;
      if (isCurrentWorkspace) {
        syncSidePaneCollapsedWithTabs(next);
      }
      logger.info("[App] 任务归档或删除，清理关联副屏会话与右侧栏终端", {
        closedCount,
        event: event.type,
        taskId: event.taskId,
        workspaceKey: event.workspaceKey,
      });
    });
  }, [
    activeTaskId,
    activeWorkspaceKey,
    closeSelectionSideChatRuntime,
    commitSidePaneStateForWorkspace,
    readSidePaneStateForWorkspace,
    syncSidePaneCollapsedWithTabs,
  ]);
}
