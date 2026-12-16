import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/shared/hooks/useWorkspaceServices.js";
import { isPluginScopeWorkspaceConnected } from "../plugins-mcp/PluginScopeMenu.js";
import {
  SUBAGENTS_STATE_BROADCAST_CHANNEL,
  getSubagentsHostAuthority,
} from "../plugins-mcp/store/subagentsContextStore.js";
import { useState, useEffect, useMemo } from "react";

export type PlanSection = "subagents" | "modelPlans";
export type SubagentsTopTab = "projects" | "roles" | "teams";

// 只在相邻两个设置分区之间保留浏览位置（来源项目、来源选项卡），方案内容由各页面挂载时重新读取。
export function usePlanNavigation(
  section: PlanSection,
  navigate: (section: PlanSection) => void,
  initialScopeKey = "user",
) {
  const [scopeKey, setScopeKey] = useState(initialScopeKey || "user");
  // 工作区仅用于预选项目，首屏固定为角色管理，方案页返回时复用已选页签。
  const [subagentsTab, setSubagentsTab] = useState<SubagentsTopTab>("roles");
  const [hasOrigin, setHasOrigin] = useState(section === "subagents");
  return {
    scopeKey,
    setScopeKey,
    subagentsTab,
    setSubagentsTab,
    hasOrigin,
    managePlans: () => {
      setHasOrigin(true);
      navigate("modelPlans");
    },
    openSubagents: () => navigate("subagents"),
  };
}

export type PlanNavigation = ReturnType<typeof usePlanNavigation>;

export function useHostPlanNavigation(
  section: PlanSection,
  navigate: (section: PlanSection) => void,
  initialScopeKey: string,
) {
  const navigation = usePlanNavigation(section, navigate, initialScopeKey);
  const { subagentsTab, scopeKey } = navigation;
  const tabs = useTabStore((state) => state.tabs);
  const remotes = useMemo(
    () =>
      tabs
        .filter(isWorkspaceTab)
        .filter(
          (tab) =>
            tab.workspaceIdentity &&
            isRemoteWorkspaceIdentity(tab.workspaceIdentity.trim()) &&
            tab.remoteSessionId &&
            isPluginScopeWorkspaceConnected(tab),
        ),
    [tabs],
  );
  const targetKey = section === "modelPlans" || subagentsTab === "projects" ? scopeKey : "user";
  const identity = isRemoteWorkspaceIdentity(targetKey) ? targetKey : undefined;
  const remote = identity
    ? remotes.find((tab) => tab.workspaceIdentity?.trim() === identity)
    : undefined;
  const base = useBaseWorkspaceServices();
  const resolution = useWorkspaceServicesResolution(
    remote?.workspacePath,
    remote?.remoteSessionId,
    identity,
    remote?.remoteTarget,
  );
  const services = identity ? resolution.services : base;
  const unavailable =
    !!identity &&
    (!remote || !resolution.rpcReady || resolution.remoteSessionId !== remote.remoteSessionId);
  const [refreshVersion, refresh] = useState(0);
  useEffect(() => {
    if (unavailable) return;
    const authority = getSubagentsHostAuthority(identity);
    const subscription = services.broadcastService?.onMessage((message) => {
      if (message.channel !== SUBAGENTS_STATE_BROADCAST_CHANNEL) return;
      const payload = message.payload as { hostAuthority?: unknown } | undefined;
      if (payload?.hostAuthority === authority) refresh((value) => value + 1);
    });
    return () => subscription?.dispose();
  }, [identity, services, unavailable]);
  return {
    services,
    remotes,
    remote,
    identity,
    unavailable,
    refreshVersion,
    ...navigation,
  };
}
export type HostPlanNavigation = ReturnType<typeof useHostPlanNavigation>;
