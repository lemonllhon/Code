import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LCODE_AGENT_PROVIDER } from "@lcode/shared";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/shared/lib/logger.js";
import { loadPluginCreatorPrefill } from "@/features/settings/plugins-mcp/pluginCreatorPrefill.js";
import { isWorkspaceReadOnly, isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { useTabStore, useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { usePaneLayoutStore } from "@/features/conversation/workbench/paneLayoutStore.js";
import { resolveWorkbenchNewTaskTarget } from "@/features/conversation/workbench/workbenchNewTaskTarget.js";
import { useWorkbenchGroupStore } from "@/features/conversation/workbench/workbenchGroupStore.js";

export function usePluginCreator(
  onCreateTask: ((request?: CreateTaskRequest) => void) | undefined,
) {
  const { intl } = useLCodeIntl();
  const tabStore = useTabStoreApi();
  const tabs = useTabStore((state) => state.tabs);
  const activeWorkspacePath = useTabStore((state) => state.activeWorkspacePath);
  const activeWorkspaceIdentity = useTabStore((state) => state.activeWorkspaceIdentity);
  const paneLayout = usePaneLayoutStore((state) => state);
  const group = useWorkbenchGroupStore((state) =>
    state.activeGroupId ? (state.groups[state.activeGroupId] ?? null) : null,
  );
  const target = resolveWorkbenchNewTaskTarget({
    activeWorkspacePath,
    activeWorkspaceIdentity,
    activeGroup: group,
    paneLayout: paneLayout,
  });
  const targetKey = target?.workspaceIdentity?.trim() || target?.workspacePath || "";
  // 修复依据：远端工作区必须把当前 tab 的 remoteSessionId 与 remoteTarget 透传给服务解析，
  // 否则仅靠路径/identity 遇到同名或未回查到的 session 时可能无法匹配到远端 skillsService。
  const matchingTab = useMemo(
    () =>
      tabs.find(
        (tab) =>
          isWorkspaceTab(tab) && (tab.workspaceIdentity?.trim() || tab.workspacePath) === targetKey,
      ),
    [tabs, targetKey],
  );
  const resolution = useWorkspaceServicesResolution(
    target?.workspacePath,
    matchingTab && isWorkspaceTab(matchingTab) ? matchingTab.remoteSessionId : undefined,
    target?.workspaceIdentity,
    matchingTab && isWorkspaceTab(matchingTab) ? matchingTab.remoteTarget : undefined,
  );
  const scope = useMemo(
    () => ({ active: true }),
    [targetKey, resolution.services, resolution.remoteSessionId, resolution.rpcReady, onCreateTask],
  );
  useEffect(() => {
    scope.active = true;
    return () => {
      scope.active = false;
    };
  }, [scope]);
  const pending = useRef<object | null>(null);
  const [busyScope, setBusyScope] = useState<object | null>(null);
  const create = useCallback(async () => {
    if (pending.current === scope || !target || !onCreateTask) return;
    if (!resolution.rpcReady) {
      toast(intl.formatMessage({ id: "pluginCreator.unavailable" }), { variant: "warning" });
      return;
    }
    const isCurrent = () => {
      const state = tabStore.getState();
      const groups = useWorkbenchGroupStore.getState();
      const current = resolveWorkbenchNewTaskTarget({
        activeWorkspacePath: state.activeWorkspacePath,
        activeWorkspaceIdentity: state.activeWorkspaceIdentity,
        activeGroup: groups.activeGroupId ? (groups.groups[groups.activeGroupId] ?? null) : null,
        paneLayout: usePaneLayoutStore.getState(),
      });
      return (
        scope.active &&
        (current?.workspaceIdentity?.trim() || current?.workspacePath || "") === targetKey &&
        !isWorkspaceReadOnly(state, target.workspacePath, target.workspaceIdentity)
      );
    };
    pending.current = scope;
    setBusyScope(scope);
    try {
      const prefill = await loadPluginCreatorPrefill(
        () =>
          resolution.services.skillsService.list({
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
            provider: LCODE_AGENT_PROVIDER,
          }),
        isCurrent,
      );
      if (prefill) {
        logger.info("[PluginCreator] 已解析创建技能", { workspaceKey: targetKey });
        onCreateTask({ ...prefill, expectedWorkspaceKey: targetKey });
      }
    } catch (error) {
      if (isCurrent()) {
        logger.warn("[PluginCreator] 创建技能不可用", {
          error: error instanceof Error ? error.message : String(error),
          workspaceKey: targetKey,
        });
        toast(intl.formatMessage({ id: "pluginCreator.unavailable" }), { variant: "warning" });
      }
    } finally {
      if (pending.current === scope) pending.current = null;
      if (scope.active) setBusyScope(null);
    }
  }, [intl, onCreateTask, resolution, scope, tabStore, target, targetKey]);
  return { create, busy: busyScope === scope, available: Boolean(target && onCreateTask) };
}
