import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { isProjectCombinationId, sidebarEntryKey, type LCodeTaskMeta } from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import type { SidebarWorktreesResult } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import type { SidebarExecutionSetsResult } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { WorkspaceSidebarItem } from "@/features/sidebar/WorkspaceSidebarItem.js";
import { isWorktreeSidebarTask } from "@/features/worktree/model/worktreeSidebar.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { orderSidebarChildTasks } from "@/features/sidebar/model/sidebarChildOrder.js";
import { SidebarEntryInteraction } from "./SidebarEntryInteraction.js";
import { scopeKey, projectRef, isTaskInSidebarProject } from "./sidebarReferences.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import type { UnifiedSidebarTreeProps } from "./UnifiedSidebarTree.js";
import { useSidebarText } from "./sidebarText.js";
import { isRemoteWorkspaceTarget } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { projectRemovalBlockedReason } from "./projectRemovalPolicy.js";

export function SidebarProjectEntry({
  tab,
  tasks,
  props,
  trees,
  sets,
  bindings,
  placement,
  open,
  toggle,
  limit,
  setLimits,
  dates,
  sortBy,
  activateTab,
  closeTab,
}: {
  tab: WorkspaceTabState;
  tasks: LCodeTaskMeta[];
  props: UnifiedSidebarTreeProps;
  trees: SidebarWorktreesResult;
  sets: SidebarExecutionSetsResult;
  bindings: WorktreeBinding[];
  placement: Set<string>;
  open: boolean;
  toggle(): void;
  limit: number;
  setLimits: Dispatch<SetStateAction<Record<string, number>>>;
  dates: boolean;
  sortBy: "created" | "updated";
  activateTab: ComponentProps<typeof WorkspaceSidebarItem>["activateTab"];
  closeTab: ComponentProps<typeof WorkspaceSidebarItem>["closeTab"];
}) {
  const organization = useSidebarOrganization()!;
  const text = useSidebarText();
  const ref = projectRef(tab),
    key = sidebarEntryKey(ref),
    scope = scopeKey(tab);
  const combinationId = isProjectCombinationId(tab.localProjectId) ? tab.localProjectId : undefined;
  const activeTab = useOptionalTabStore((state) =>
    state.tabs.find((item) => item.id === state.activeTabId),
  );
  const activeCombinationId =
    activeTab?.kind === "workspace" && isProjectCombinationId(activeTab.localProjectId)
      ? activeTab.localProjectId
      : undefined;
  const hasIndependentChats = organization.snapshot.sections.some((section) =>
    section.entries.some((entry) => entry.kind === "task" && scopeKey(entry.workspace) === scope),
  );
  const hasSets = sets.entries.some(
    (entry) =>
      scopeKey(entry.origin) === scope &&
      entry.snapshot.status !== "archived" &&
      (combinationId
        ? entry.snapshot.projectContext.projectId === combinationId
        : !isProjectCombinationId(entry.snapshot.projectContext.projectId)),
  );
  const children = orderSidebarChildTasks(
    tasks.filter(
      (task) =>
        isTaskInSidebarProject(task, tab) &&
        !isWorktreeSidebarTask(task, bindings) &&
        !placement.has(sidebarEntryKey(taskSidebarRef(task))),
    ),
    organization.snapshot.rootOrders,
  );
  const manual = children.some((task) =>
    organization.snapshot.rootOrders.some(
      (ref) => sidebarEntryKey(ref) === sidebarEntryKey(taskSidebarRef(task)),
    ),
  );
  const blockedReason = projectRemovalBlockedReason({
    hasExecutionSets: hasSets,
    hasIndependentChats,
    hasWorktrees: trees.entries.some((entry) => scopeKey(entry.origin) === scope),
    isRemote: isRemoteWorkspaceTarget(tab),
    sourceConnected: trees.lookup.has(scope),
    // 只考虑本来源及首次初始化，不让另一个来源的在途读取锁住当前菜单。
    sourceLoading:
      trees.loadingScopeKeys.includes(scope) ||
      sets.loading.includes(scope) ||
      (trees.loading && trees.loadingScopeKeys.length === 0),
    sourceUnavailable: trees.unavailableScopeKeys.includes(scope) || Boolean(sets.failures[scope]),
  });
  return (
    <SidebarEntryInteraction entry={ref}>
      <ul>
        <WorkspaceSidebarItem
          tab={tab}
          isActiveWorkspace={
            scope === (props.workspaceIdentity || props.workspacePath) &&
            combinationId === activeCombinationId
          }
          isExpanded={open}
          activateTab={activateTab}
          closeTab={closeTab}
          toggleWorkspaceExpanded={toggle}
          onStartDraftInWorkspace={props.onStartDraftInWorkspace}
          onSelectTask={(path, taskId, identity) =>
            props.onSelectTask(path, taskId, identity, undefined, undefined, combinationId)
          }
          onRemoveLocalProject={props.onRemoveLocalProject}
          onRemoveRemoteProject={props.onRemoveRemoteProject}
          onStartCollaboration={
            sets.supported.includes(scope)
              ? () =>
                  props.onCreateTask({
                    targetWorkspace: tab,
                    createSource: "project",
                    newWorktree: true,
                  })
              : undefined
          }
          taskItems={children.slice(0, limit)}
          taskListLoading={false}
          taskListHasMore={children.length > limit}
          taskListHasUnread={children.some((task) => typeof task.unreadAt === "number")}
          onShowMoreTasks={() => setLimits((current) => ({ ...current, [key]: limit + 20 }))}
          reconnectingRemoteWorkspaceKeys={props.reconnectingRemoteWorkspaceKeys}
          remoteWorkspaceErrorByWorkspaceKey={props.remoteWorkspaceErrorByWorkspaceKey}
          reconnectingRemoteWorkspaceLogsByWorkspaceKey={
            props.reconnectingRemoteWorkspaceLogsByWorkspaceKey
          }
          onReconnectRemoteWorkspace={props.onReconnectRemoteWorkspace}
          sourceReadError={trees.failures[scope] || sets.failures[scope]}
          sourceRefreshing={trees.loadingScopeKeys.includes(scope) || sets.loading.includes(scope)}
          onRefreshSource={() => {
            void trees.refresh(scope);
            void sets.refresh(scope);
          }}
          onOpenFileTree={props.onOpenFileTree}
          groupByDate={dates && !manual}
          taskSortBy={manual ? "manual" : sortBy}
          sidebarNaturalParent={ref}
          preserveOrigin={Boolean(blockedReason)}
          removalBlockedReason={blockedReason ? text(blockedReason) : undefined}
        />
      </ul>
    </SidebarEntryInteraction>
  );
}
