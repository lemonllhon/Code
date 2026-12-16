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

export type SubagentsTopTab = "roles" | "teams" | "projects" | "plans";

export function usePlanNavigation(initialScopeKey = "user", initialTab: SubagentsTopTab = "roles") {
  const [scopeKey, setScopeKey] = useState(initialScopeKey);
  const [subagentsTab, setSubagentsTab] = useState(initialTab);
  const [hasOrigin, setHasOrigin] = useState(false);
  const [projectGroup, setProjectGroup] = useState<"teams" | "exclusive" | "individual">("teams");
  return {
    scopeKey,
    setScopeKey,
    subagentsTab,
    setSubagentsTab,
    projectGroup,
    setProjectGroup,
    hasOrigin,
    managePlans: () => {
      setHasOrigin(true);
      setSubagentsTab("plans");
    },
    openSubagents: () => setSubagentsTab("projects"),
    switchTab: (tab: SubagentsTopTab) => {
      setHasOrigin(false);
      setSubagentsTab(tab);
    },
  };
}
export type PlanNavigation = ReturnType<typeof usePlanNavigation>;

export function useHostPlanNavigation(initialScopeKey: string) {
  const navigation = usePlanNavigation(initialScopeKey);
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
  const targetKey = subagentsTab === "plans" || subagentsTab === "projects" ? scopeKey : "user";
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
