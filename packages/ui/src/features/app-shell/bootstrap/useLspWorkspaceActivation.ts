import { useEffect, useEffectEvent } from "react";
import type { ISettingService } from "@lcode/services";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useTabStore, useTabStoreApi } from "../store/TabStoreProvider.js";
import type { TabStore, TabStoreState } from "../store/tabStore.js";

interface ActivationSource {
  isDesktop?: boolean;
  isSettingsTabActive: boolean;
  workspaceShellPath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

function localTabId(state: TabStoreState, path: string) {
  if (!path.trim() || state.activeWorkspacePath !== path || state.activeWorkspaceIdentity?.trim()) {
    return null;
  }
  // 设置覆盖时仍保留上次路径；同主目录组合也不能按路径回退到另一个标签。
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (
    tab?.kind !== "workspace" ||
    tab.workspacePath !== path ||
    tab.workspacePurpose === "conversation" ||
    tab.availability === "unavailable-local-directory" ||
    tab.workspaceIdentity?.trim() ||
    tab.remoteSessionId ||
    tab.remoteTarget ||
    tab.remoteHistoryId
  )
    return null;
  return tab.id;
}

export function resolveLspActivationTabId(state: TabStoreState, source: ActivationSource) {
  if (
    !source.isDesktop ||
    source.isSettingsTabActive ||
    source.workspaceIdentity?.trim() ||
    source.workspaceRemoteSessionId
  ) {
    return null;
  }
  return localTabId(state, source.workspaceShellPath);
}

type ActivationService = Pick<ISettingService, "notifyLspWorkspaceActivated">;

// 根因：按服务实例永久缓存已通知路径虽拦截了开关设置页的重复 RPC，但也导致切换工作区 A -> B -> A 后无法触发 Host 复核 Cargo.lock 变更。
// 修复依据：仅记忆同一 Host 服务实例上最近一次激活的前台标签与成员路径签名；开关设置页回到同一标签时去重，切换至其他标签后再切回时重新通知 Host。
const lastActivatedByService = new WeakMap<
  ActivationService,
  { tabId: string; pathsKey: string }
>();

export function watchLspWorkspaceActivation(
  store: TabStore,
  tabId: string,
  workspacePath: string,
  getService: (id: string) => ActivationService | undefined,
  doc: Pick<Document, "hidden" | "hasFocus" | "addEventListener" | "removeEventListener">,
  win: Pick<Window, "addEventListener" | "removeEventListener">,
  paths: readonly string[] = [workspacePath],
) {
  function dispose() {
    doc.removeEventListener("visibilitychange", activate);
    win.removeEventListener("focus", activate);
  }
  function activate() {
    if (doc.hidden || !doc.hasFocus()) return;
    dispose();
    if (localTabId(store.getState(), workspacePath) !== tabId) return;
    const service = getService(tabId);
    if (!service) return;
    const pathsKey = JSON.stringify(paths);
    const last = lastActivatedByService.get(service);
    if (last?.tabId === tabId && last.pathsKey === pathsKey) return;
    lastActivatedByService.set(service, { tabId, pathsKey });
    for (const path of paths) {
      try {
        void service.notifyLspWorkspaceActivated?.({ workspacePath: path }).catch(() => {});
      } catch {
        // 旧 Host 的动态 RPC 代理可能在取方法或调用时才报错。使用信号不阻塞激活，也不重试。
      }
    }
  }
  // showInactive 窗口可见但未获得焦点，仅在等待首次前台期间监听。
  doc.addEventListener("visibilitychange", activate);
  win.addEventListener("focus", activate);
  activate();
  return dispose;
}

export function useLspWorkspaceActivation(source: ActivationSource) {
  const store = useTabStoreApi();
  const tabId = useTabStore((state) => resolveLspActivationTabId(state, source));
  const tab = useTabStore((state) => state.tabs.find((item) => item.id === tabId));
  const members = useLspProjectMembers(tab?.kind === "workspace" ? tab : undefined);
  const paths = JSON.stringify(
    members.filter((member) => !member.remote).map((member) => member.workspacePath),
  );
  const { settingService } = useBaseWorkspaceServices();
  const { workspaceShellPath, isSettingsTabActive } = source;
  // 重连只替换下一次使用的本机服务，不重放上一次激活。
  const getService = useEffectEvent((id: string) => (id === tabId ? settingService : undefined));
  useEffect(() => {
    // 切换至非设置页的其他标签（如远程工作区或对话标签）时重置连续去重记录，确保切回原本地项目能重新触发依赖复核。
    if (!tabId && !isSettingsTabActive) {
      lastActivatedByService.delete(settingService);
      return;
    }
    if (!tabId || paths === "[]") return;
    return watchLspWorkspaceActivation(
      store,
      tabId,
      workspaceShellPath,
      getService,
      document,
      window,
      JSON.parse(paths),
    );
  }, [store, tabId, workspaceShellPath, paths, isSettingsTabActive, settingService]);
}
