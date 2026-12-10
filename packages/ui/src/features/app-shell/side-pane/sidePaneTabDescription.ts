import { getPlanDirectoryTitle } from "@/features/tool-calls/model/planToolCall.js";
import type { WorkspaceSidePaneTab } from "@/features/app-shell/model/workspaceSidePane.js";

/** 来源只读取现有标签元数据，避免为同名资源另建一份会话状态或发起额外查询。 */
export function getSidePaneTabDescription(tab: WorkspaceSidePaneTab): string {
  if (tab.type === "plan-detail") {
    return [getPlanDirectoryTitle(tab.markdown), tab.planFilePath].filter(Boolean).join(" · ");
  }
  if (tab.type === "code-viewer") return tab.source.path?.trim() ?? "";
  if (tab.type === "browser") return tab.initialUrl?.trim() ?? "";
  if ("parentSessionId" in tab) {
    return ["workspacePath" in tab ? tab.workspacePath : undefined, tab.parentSessionId]
      .filter(Boolean)
      .join(" · ");
  }
  return "";
}
