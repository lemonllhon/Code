export type SubagentsCategoryTab = "builtIn" | "custom" | "plugin" | "workflow";

export interface SubagentsCategoryTabItem {
  id: SubagentsCategoryTab;
  count: number;
}

/** 根据当前作用域与可用分组计算选项卡列表，以及尚未手动切换时的默认激活选项卡。 */
export function resolveSubagentsCategoryTabs(params: {
  activeScope: "user" | "workspace";
  builtInCount: number;
  customCount: number;
  pluginCount: number;
  workflowRoleCount: number;
  selectedTab: SubagentsCategoryTab | null;
}): {
  tabs: SubagentsCategoryTabItem[];
  activeTab: SubagentsCategoryTab;
} {
  const tabs: SubagentsCategoryTabItem[] =
    params.activeScope === "user"
      ? [
          { id: "builtIn", count: params.builtInCount },
          { id: "custom", count: params.customCount },
          ...(params.pluginCount > 0 ? [{ id: "plugin" as const, count: params.pluginCount }] : []),
          { id: "workflow", count: params.workflowRoleCount },
        ]
      : [
          { id: "custom", count: params.customCount },
          ...(params.pluginCount > 0 ? [{ id: "plugin" as const, count: params.pluginCount }] : []),
        ];

  const validIds = new Set(tabs.map((tab) => tab.id));
  if (params.selectedTab && validIds.has(params.selectedTab)) {
    return { tabs, activeTab: params.selectedTab };
  }

  // 用户作用域下尚无自定义角色时默认落在「内置角色」，避免首屏看到空的「已安装 0」误以为没有任何子智能体。
  const defaultTab: SubagentsCategoryTab =
    params.activeScope === "user" ? (params.customCount > 0 ? "custom" : "builtIn") : "custom";
  return { tabs, activeTab: validIds.has(defaultTab) ? defaultTab : (tabs[0]?.id ?? "custom") };
}
