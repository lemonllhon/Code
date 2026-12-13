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

// 根因：打开/关闭设置标签页会让 tabId 在 `tab.id <-> null` 间往返，触发 effect 重跑并每次并发重发全部成员目录激活 RPC。
// 修复依据：按当前 Host 服务实例记忆已通知的本地目录，关闭设置或切回已激活标签不重放，Host 重连换实例后自动随 WeakMap 重新激活。
const notifiedPathsByService = new WeakMap<ActivationService, Set<string>>();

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
    let notified = notifiedPathsByService.get(service);
    if (!notified) {
      notified = new Set();
      notifiedPathsByService.set(service, notified);
    }
    for (const path of paths) {
      if (notified.has(path)) continue;
      notified.add(path);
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
  const { workspaceShellPath } = source;
  // 重连只替换下一次使用的本机服务，不重放上一次激活。
  const getService = useEffectEvent((id: string) => (id === tabId ? settingService : undefined));
  useEffect(() => {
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
  }, [store, tabId, workspaceShellPath, paths]);
}
