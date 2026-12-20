import {
  isAutomationsNavEntry,
  isPluginStoreNavEntry,
  isTeamChatNavEntry,
  type WorkspaceNavEntry,
} from "@/features/sidebar/model/taskNavigationHistory.js";
import type { AutomationsNavigationTarget } from "./useWorkspaceTaskNavigation.js";

export function tryDispatchNonTaskNavEntry(
  entry: WorkspaceNavEntry,
  handlers: {
    activateTabByPath: (
      workspacePath: string,
      options?: { workspaceIdentity?: string; localProjectId?: string },
    ) => boolean;
    onNavigateToAutomations?: (target: AutomationsNavigationTarget) => void;
    onNavigateToPluginStore?: (target: Omit<AutomationsNavigationTarget, "automationId">) => void;
    onNavigateToTeamChat?: (roomId?: string) => void;
  },
): boolean {
  if (isAutomationsNavEntry(entry)) {
    handlers.activateTabByPath(
      entry.workspacePath,
      entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : undefined,
    );
    handlers.onNavigateToAutomations?.({
      workspacePath: entry.workspacePath,
      ...(entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : {}),
      ...(entry.automationId ? { automationId: entry.automationId } : {}),
      ...(entry.automationTab ? { automationTab: entry.automationTab } : {}),
    });
    return true;
  }
  if (isPluginStoreNavEntry(entry)) {
    handlers.activateTabByPath(
      entry.workspacePath,
      entry.workspaceIdentity ? { workspaceIdentity: entry.workspaceIdentity } : undefined,
    );
    handlers.onNavigateToPluginStore?.(entry);
    return true;
  }
  if (isTeamChatNavEntry(entry)) {
    handlers.onNavigateToTeamChat?.(entry.roomId);
    return true;
  }
  return false;
}
