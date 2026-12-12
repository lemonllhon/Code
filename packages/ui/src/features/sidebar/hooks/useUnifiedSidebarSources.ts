import { sidebarEntryKey, type ProjectDefinition } from "@lcode/shared";
import { useEffect, useMemo } from "react";
import { useSidebarOrganization } from "./useSidebarOrganization.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useSidebarWorktrees } from "./useSidebarWorktrees.js";
import { useSidebarExecutionSets } from "./useSidebarExecutionSets.js";
import { resolveSessionConfigurationProjects } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { useSidebarLegacyMigration } from "./useSidebarLegacyMigration.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab, type WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { buildWorkspaceProjectMenuTabs } from "@/features/sidebar/workspaceProjectMenu.js";
import { isWorktreeSidebarWorkspace } from "@/features/worktree/model/worktreeSidebar.js";
import {
  executionSetRef,
  projectRef,
  scopeKey,
  treeRef,
} from "@/features/sidebar/tree/sidebarReferences.js";
import { createSidebarProjectVisibility } from "@/features/sidebar/tree/sidebarProjectVisibility.js";
import { isSameWorkspaceTab } from "@/features/app-shell/store/tabWorkspaceIdentity.js";
export function useUnifiedSidebarSources() {
  const organization = useSidebarOrganization()!;
  const base = useBaseWorkspaceServices();
  const { settings } = useSettings(base);
  const tabs = useTabStore((state) => state.tabs);
  const activateTab = useTabStore((state) => state.activateTab);
  const closeTab = useTabStore((state) => state.closeTab);
  const workspaceTabs = useMemo(() => tabs.filter(isWorkspaceTab), [tabs]);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  const registeredTabs = useMemo(() => {
    const projects = resolveSessionConfigurationProjects({
      settings,
      workspaceTabs,
      worktreeEntries: [],
      sessionsById,
      sessionIdByWorkspaceIdentity,
      includeArchived: true,
    });
    return buildWorkspaceProjectMenuTabs({
      localProjects: settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
      workspaceTabs: projects,
      includeArchived: true,
    }).map((project): WorkspaceTabState => {
      const opened = workspaceTabs.find((tab) =>
        isSameWorkspaceTab(tab, project.workspacePath, project),
      );
      const tab = { ...opened, ...project, kind: "workspace" as const, id: "" };
      return { ...tab, id: opened?.id ?? `sidebar:${sidebarEntryKey(projectRef(tab))}` };
    });
  }, [settings, workspaceTabs, sessionsById, sessionIdByWorkspaceIdentity]);
  const queryTabs = useMemo(
    () => [
      ...new Map([...registeredTabs, ...workspaceTabs].map((tab) => [scopeKey(tab), tab])).values(),
    ],
    [registeredTabs, workspaceTabs],
  );
  const allTrees = useSidebarWorktrees(queryTabs);
  const archivedProjects = useMemo<ProjectDefinition[]>(
    () =>
      (settings?.projectDefinitions?.projects ?? settings?.localProjects ?? []).filter(
        (project) => project.archivedAt && !project.sidebarHiddenAt,
      ),
    [settings],
  );
  const visibility = useMemo(
    () =>
      createSidebarProjectVisibility(
        settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
        allTrees.entries,
      ),
    [settings, allTrees.entries],
  );
  // 中文依据：catalog effect 会发布投影；过滤数组必须随事实变化才换引用，避免发布→重渲染循环。
  const activeTreeEntries = useMemo(
    () => allTrees.entries.filter((entry) => visibility.isEntryActive(treeRef(entry))),
    [allTrees.entries, visibility],
  );
  const trees = {
    ...allTrees,
    entries: activeTreeEntries,
  };
  const bindings = useMemo(
    () => allTrees.entries.map((entry) => entry.binding),
    [allTrees.entries],
  );
  const projects = useMemo(
    () =>
      registeredTabs.filter(
        (tab) =>
          tab.workspacePurpose !== "conversation" && !isWorktreeSidebarWorkspace(tab, bindings),
      ),
    [registeredTabs, bindings],
  );
  useSidebarLegacyMigration(queryTabs, bindings, trees.loading);
  const archiveSets = useSidebarExecutionSets(projects, trees.lookup);
  useEffect(() => {
    if (!organization.writable) return;
    const confirmed = [...trees.deletedReferences, ...archiveSets.deletedReferences].filter(
      (ref) =>
        organization.sectionFor(ref) ||
        organization.snapshot.rootOrders.some(
          (item) => sidebarEntryKey(item) === sidebarEntryKey(ref),
        ),
    );
    if (confirmed.length)
      void organization.run([{ type: "forget", entries: confirmed }], { reconcile: true });
  }, [trees.deletedReferences, archiveSets.deletedReferences, organization]);
  const activeSetEntries = useMemo(
    () => archiveSets.entries.filter((entry) => visibility.isEntryActive(executionSetRef(entry))),
    [archiveSets.entries, visibility],
  );
  const sets = {
    ...archiveSets,
    entries: activeSetEntries,
  };
  // 中文依据：归档保留来源和完整查询能力，只过滤活动投影；不能关闭 tab 后让 recent/session 再造入口。
  const activeQueryTabs = useMemo(
    () =>
      queryTabs.filter(
        (tab) =>
          visibility.isScopeActive(tab) &&
          !isWorktreeSidebarWorkspace(tab, visibility.inactiveBindings),
      ),
    [queryTabs, visibility],
  );
  const activeProjects = useMemo(
    () => projects.filter((tab) => visibility.isEntryActive(projectRef(tab))),
    [projects, visibility],
  );
  return {
    projects: activeProjects,
    projectDefinitions: settings?.projectDefinitions?.projects ?? settings?.localProjects,
    archivedProjects,
    visibility,
    trees,
    sets,
    archiveSets,
    bindings,
    queryTabs: activeQueryTabs,
    archiveQueryTabs: queryTabs,
    activateTab,
    closeTab,
  };
}
