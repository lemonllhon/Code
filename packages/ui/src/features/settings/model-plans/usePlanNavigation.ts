import { useState } from "react";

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
