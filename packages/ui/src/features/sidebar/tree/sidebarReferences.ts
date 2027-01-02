import {
  isProjectCombinationId,
  sidebarEntryKey,
  type LCodeTaskMeta,
  type SidebarEntryRef,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { SidebarWorktreeEntry } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import type { SidebarExecutionSetEntry } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";

type ProjectRef = Extract<SidebarEntryRef, { kind: "project" }>;
export type SidebarProjectOwner = Omit<ProjectRef, "kind">;

export function createSidebarRootIndex(rootOrders: readonly SidebarEntryRef[]) {
  const indexes = new Map(rootOrders.map((ref, index) => [sidebarEntryKey(ref), index]));
  return (ref: SidebarEntryRef) => indexes.get(sidebarEntryKey(ref)) ?? Number.MAX_SAFE_INTEGER;
}

function combinationOwner(scope: SidebarProjectOwner, projectId?: string): SidebarProjectOwner {
  return {
    workspacePath: scope.workspacePath,
    workspaceIdentity: scope.workspaceIdentity,
    // 工作树和工作集的旧记录也允许合成项目 ID，只有已保存的组合 ID 能确定逻辑项目。
    localProjectId: isProjectCombinationId(projectId) ? projectId : undefined,
  };
}

export const taskProjectOwner = (task: LCodeTaskMeta) =>
  combinationOwner(
    task.executionSetRef?.origin ?? task,
    task.projectCombinationId ?? task.executionSetRef?.projectId,
  );

export const treeProjectOwner = (entry: SidebarWorktreeEntry) =>
  combinationOwner(entry.origin, entry.binding.projectId);

export const executionSetProjectOwner = (
  entry: Extract<SidebarEntryRef, { kind: "executionSet" }>,
) => combinationOwner(entry.origin, entry.projectId);

export const scopeKey = (scope: { workspacePath: string; workspaceIdentity?: string }) =>
  scope.workspaceIdentity?.trim() || scope.workspacePath;
export const isTaskInSidebarProject = (task: LCodeTaskMeta, tab: WorkspaceTabState) =>
  scopeKey(task) === scopeKey(tab) &&
  task.projectCombinationId ===
    (isProjectCombinationId(tab.localProjectId) ? tab.localProjectId : undefined);
export const projectRef = (tab: SidebarProjectOwner): ProjectRef => ({
  kind: "project",
  workspacePath: tab.workspacePath,
  ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
  ...(tab.localProjectId ? { localProjectId: tab.localProjectId } : {}),
});
export const treeRef = (entry: SidebarWorktreeEntry): SidebarEntryRef => ({
  kind: "worktree",
  origin: {
    workspacePath: entry.origin.workspacePath,
    ...(entry.origin.workspaceIdentity
      ? { workspaceIdentity: entry.origin.workspaceIdentity }
      : {}),
  },
  bindingId: entry.binding.id,
});
export const executionSetRef = (
  entry: SidebarExecutionSetEntry,
): Extract<SidebarEntryRef, { kind: "executionSet" }> => ({
  kind: "executionSet",
  origin: entry.snapshot.origin,
  executionSetId: entry.snapshot.id,
  projectId: entry.snapshot.projectContext.projectId,
});
