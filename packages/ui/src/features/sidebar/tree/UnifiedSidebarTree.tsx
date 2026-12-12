import { useSidebarOrganizationCatalog } from "@/features/sidebar/hooks/useSidebarOrganizationCatalog.js";
import { useSidebarTreePreferences } from "@/features/sidebar/hooks/useSidebarTreePreferences.js";
import { useSidebarSelectionVisibility } from "@/features/sidebar/hooks/useSidebarBatchSelection.js";
import { useUnifiedSidebarSources } from "@/features/sidebar/hooks/useUnifiedSidebarSources.js";
import { useUnifiedSidebarProjection } from "./useUnifiedSidebarProjection.js";
import { scopeKey, projectRef, treeRef, executionSetRef } from "./sidebarReferences.js";
import { executionSetDraftRequest, worktreeDraftRequest } from "./sidebarDraftRequests.js";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowLeft } from "lucide-react";
import { SidebarBatchActions } from "./SidebarBatchActions.js";
import { SidebarArchivePanel } from "./SidebarArchivePanel.js";
import { SidebarLspProvider } from "./SidebarLspStatus.js";
import { sidebarTaskSourceLabels } from "./sidebarFocusProjection.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { sidebarEntryKey, type LCodeTaskMeta, type SidebarEntryRef } from "@lcode/shared";
import { useSidebarOrganization } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { WorkspaceTimelineTasksSection } from "@/features/sidebar/tasks/WorkspaceTimelineTasksSection.js";
import { WorkspacePinnedTasksSection } from "@/features/sidebar/tasks/WorkspacePinnedTasksSection.js";
import { SidebarOrganizeMenu } from "./SidebarOrganizeMenu.js";
import { SidebarSortContextMenu } from "./SidebarSortContextMenu.js";
import { SidebarOrganizationDialog } from "./SidebarOrganizationDialog.js";
import { SidebarProjectEditor } from "./SidebarProjectEditor.js";
import { ProjectScopeDialog } from "./ProjectScopeDialog.js";
import { SidebarSectionHeader } from "./SidebarSectionHeader.js";
import { useSidebarText } from "./sidebarText.js";
import { Button } from "@/components/ui/button.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { useOpenWorktreeSettings } from "@/features/settings/worktree-git/hooks/useOpenWorktreeSettings.js";
import type {
  CreateTaskRequest,
  SelectSidebarTask,
  WorkspaceShellLayoutProps,
} from "@/features/app-shell/layout/types.js";
import type { RemoteConnectionLogEntry } from "@/features/remote-connection/hooks/useRemoteConnectionLogs.js";
import type { WorktreeFileTarget } from "./WorktreeSidebarRow.js";
import type { DesktopWorkspaceReconnect } from "@/features/remote-connection/hooks/windowWorkspaceReconnect.js";
export interface UnifiedSidebarTreeProps {
  workspacePath: string;
  workspaceIdentity?: string;
  activeTaskId: string | null;
  onSelectTask: SelectSidebarTask;
  onStartDraftInWorkspace: WorkspaceShellLayoutProps["handleStartDraftInWorkspace"];
  onCreateTask(request?: CreateTaskRequest): void;
  onCreateConversationTask(): void;
  onOpenFolderFromWorkspaceMenu(): void;
  onOpenRemoteWorkspace?: () => void;
  onRemoveLocalProject?: (
    request: import("@lcode/shared").LocalProjectRemoveRequest,
  ) => Promise<void>;
  onRemoveRemoteProject?: (workspaceKey: string) => Promise<void>;
  onReconnectRemoteWorkspace: DesktopWorkspaceReconnect;
  onCancelRemoteProject?(sessionId: string): Promise<void>;
  reconnectingRemoteWorkspaceKeys: string[];
  remoteWorkspaceErrorByWorkspaceKey: Record<string, string>;
  reconnectingRemoteWorkspaceLogsByWorkspaceKey: Record<string, RemoteConnectionLogEntry[]>;
  onOpenFileTree(target: WorktreeFileTarget): void;
}
export function UnifiedSidebarTree(props: UnifiedSidebarTreeProps) {
  const text = useSidebarText();
  const organization = useSidebarOrganization()!;
  const sources = useUnifiedSidebarSources();
  const { projects, visibility, trees, sets, bindings, queryTabs } = sources;
  const {
    isOpen,
    toggle: togglePreference,
    setExpanded,
    setExpandedFor,
    sortBy,
    setSortBy,
    dates,
    setDates,
    focus,
    setFocus,
  } = useSidebarTreePreferences();
  const [allTasks, setAllTasks] = useState<LCodeTaskMeta[]>([]);
  const [hasPinnedTasks, setHasPinnedTasks] = useState(false);
  const [limits, setLimits] = useState<Record<string, number>>({});
  const toggle = (id: string) => {
    if (isOpen(id))
      setLimits((current) => {
        const keys = new Set([id]);
        const section = organization.snapshot.sections.find((section) => section.id === id);
        section?.entries.forEach((entry) => keys.add(sidebarEntryKey(entry)));
        if (id === "projects")
          projects
            .filter((tab) => !organization.sectionFor(projectRef(tab)))
            .forEach((tab) => keys.add(sidebarEntryKey(projectRef(tab))));
        if (id === "worktrees")
          [...trees.entries.map(treeRef), ...sets.entries.map(executionSetRef)]
            .filter((ref) => !organization.sectionFor(ref))
            .forEach((ref) => keys.add(sidebarEntryKey(ref)));
        return Object.fromEntries(Object.entries(current).filter(([key]) => !keys.has(key)));
      });
    togglePreference(id);
  };
  const [archiveOpen, setArchiveOpen] = useState(false);
  const sidebarRoot = useRef<HTMLDivElement>(null);
  const pendingSection = useRef<string | null>(null);
  const { batch } = organization;
  useSidebarSelectionVisibility(sidebarRoot, organization);
  useLayoutEffect(() => {
    const id = pendingSection.current;
    const header =
      id && sidebarRoot.current?.querySelector(`[data-sidebar-section="${CSS.escape(id)}"]`);
    if (!header) return;
    header.scrollIntoView({ block: "nearest" });
    pendingSection.current = null;
  });
  const revealSection = (id: string) => {
    pendingSection.current = id;
    setArchiveOpen(false);
    setExpanded((current) => ({ ...current, [id]: true }));
  };
  const openWorktreeSettings = useOpenWorktreeSettings();
  const activeTasks = useMemo(
    () => allTasks.filter(visibility.isTaskActive),
    [allTasks, visibility],
  );
  const catalog = useSidebarOrganizationCatalog(projects, trees, activeTasks, sets);
  const sourceLabels = useMemo(() => sidebarTaskSourceLabels(catalog), [catalog]);
  const placement = useMemo(
    () =>
      new Set(
        organization.snapshot.sections.flatMap((section) => section.entries.map(sidebarEntryKey)),
      ),
    [organization.snapshot],
  );
  const selectedTask = useCallback(
    (path: string, taskId: string, identity?: string, unreadAt?: number, projectId?: string) =>
      props.onSelectTask(path, taskId, identity, undefined, unreadAt, projectId),
    [props.onSelectTask],
  );
  const createFor = (ref: SidebarEntryRef) => {
    if (ref.kind === "executionSet") {
      const entry = sets.entries.find(
        (entry) =>
          entry.snapshot.id === ref.executionSetId &&
          scopeKey(entry.origin) === scopeKey(ref.origin),
      );
      if (entry?.snapshot.status === "ready" && sets.supported.includes(scopeKey(entry.origin)))
        props.onCreateTask(executionSetDraftRequest(entry));
    }
    if (ref.kind === "project") {
      const key = sidebarEntryKey(ref);
      const project = projects.find((tab) => sidebarEntryKey(projectRef(tab)) === key);
      if (
        project &&
        trees.lookup.has(scopeKey(project)) &&
        project.availability !== "unavailable-local-directory"
      )
        props.onStartDraftInWorkspace(
          project.workspacePath,
          project.workspaceIdentity,
          "project",
          undefined,
          project.localProjectId,
        );
    }
    if (ref.kind === "worktree") {
      const entry = trees.entries.find(
        (item) => sidebarEntryKey(treeRef(item)) === sidebarEntryKey(ref),
      );
      if (
        entry?.binding.status === "ready" &&
        trees.lookup.has(scopeKey(entry.origin)) &&
        !trees.unavailableScopeKeys.includes(scopeKey(entry.origin))
      )
        props.onCreateTask(worktreeDraftRequest(entry));
    }
  };
  const buildGroups = useUnifiedSidebarProjection({
    visibility,
    props,
    projects,
    trees,
    sets,
    bindings,
    catalog,
    placement,
    isOpen,
    toggle,
    setExpanded,
    limits,
    setLimits,
    dates,
    sortBy,
    focus,
    setFocus,
    hasPinnedTasks,
    selectedTask,
    activateTab: sources.activateTab,
    closeTab: sources.closeTab,
  });
  const expansion = (value: boolean | null) => {
    const keys = [
      ...organization.snapshot.sections.map((section) => section.id),
      ...(focus === "all" || focus === "projects"
        ? ["projects", ...projects.map((tab) => sidebarEntryKey(projectRef(tab)))]
        : []),
      ...(focus === "all" || focus === "worktrees"
        ? [
            "worktrees",
            ...trees.entries.map((entry) => sidebarEntryKey(treeRef(entry))),
            ...sets.entries.map((entry) => sidebarEntryKey(executionSetRef(entry))),
          ]
        : []),
      ...(focus === "all" || focus === "chats" ? ["chats", "pinned"] : []),
    ];
    // 批量操作只改当前视图的展开偏好，切回其它类型时应保留原先的展开位置。
    setExpandedFor(keys, value);
    if (value !== true) {
      const changed = new Set(keys);
      setLimits((current) =>
        Object.fromEntries(Object.entries(current).filter(([key]) => !changed.has(key))),
      );
    }
  };
  return (
    <div
      ref={sidebarRoot}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="unified-sidebar-tree"
    >
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1">
        {archiveOpen ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={text("backToWorkspace")}
            onClick={() => setArchiveOpen(false)}
          >
            <ArrowLeft className="size-3.5" />
          </Button>
        ) : null}
        <span className="min-w-0 flex-1 truncate pl-1 text-ui-sm font-medium text-foreground-subtlest">
          {text(archiveOpen ? "archived" : focus === "all" ? "workspace" : focus)}
        </span>
        <SidebarOrganizeMenu
          onActivate={() => setArchiveOpen(false)}
          sortBy={sortBy}
          setSortBy={setSortBy}
          dates={dates}
          setDates={setDates}
          expand={expansion}
          focus={focus}
          setFocus={(value) => {
            // 中文依据：archiveOpen 会遮住 focus 投影；同一已选项也必须立即退出归档区。
            setArchiveOpen(false);
            setFocus(value);
          }}
        />
        <Button
          data-testid="sidebar-archive-toggle"
          size="sm"
          variant="ghost"
          aria-pressed={archiveOpen}
          aria-controls="sidebar-archive-panel"
          className="shrink-0 gap-1 text-foreground-subtle aria-pressed:bg-selected aria-pressed:text-foreground"
          onClick={() => {
            if (!archiveOpen && batch) organization.setBatch(false);
            setArchiveOpen(!archiveOpen);
          }}
        >
          <Archive className="size-3.5" />
          {text("archived")}
        </Button>
      </div>
      {organization.error ? (
        <p role="status" className="px-4 text-ui-sm text-foreground-subtle">
          {organization.error}
        </p>
      ) : null}
      {archiveOpen ? (
        <SidebarArchivePanel
          sets={sources.archiveSets}
          projects={sources.archivedProjects}
          props={props}
          queryTabs={sources.archiveQueryTabs}
          bindings={bindings}
          sortBy={sortBy}
        />
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              {focus === "all" || focus === "chats" ? (
                <WorkspacePinnedTasksSection
                  header={
                    <SidebarSectionHeader
                      title={text("pinned")}
                      open={isOpen("pinned")}
                      toggle={() => toggle("pinned")}
                      actions={[
                        {
                          label: text(isOpen("pinned") ? "collapse" : "expand"),
                          run: () => toggle("pinned"),
                        },
                      ]}
                    />
                  }
                  collapsed={!isOpen("pinned")}
                  onHasItemsChange={setHasPinnedTasks}
                  showTitle={false}
                  workspaceTabs={queryTabs}
                  taskFilter={visibility.isTaskActive}
                  activeWorkspacePath={props.workspacePath}
                  activeWorkspaceIdentity={props.workspaceIdentity}
                  activeTaskId={props.activeTaskId}
                  taskSortBy={sortBy}
                  onSelectTask={selectedTask}
                  onOpenFileTree={props.onOpenFileTree}
                />
              ) : null}
              <SidebarLspProvider
                projects={projects}
                definitions={sources.projectDefinitions}
                visible={organization.isDesktop && (focus === "all" || focus === "projects")}
                isOpen={(tab) => isOpen(organization.sectionFor(projectRef(tab)) ?? "projects")}
              >
                <WorkspaceTimelineTasksSection
                  workspaceTabs={queryTabs}
                  activeWorkspacePath={props.workspacePath}
                  activeWorkspaceIdentity={props.workspaceIdentity}
                  activeTaskId={props.activeTaskId}
                  taskSortBy={sortBy}
                  onSelectTask={selectedTask}
                  taskRowVariant={focus === "chats" ? "timeline" : "default"}
                  taskSourceLabel={
                    focus === "chats"
                      ? (task) => sourceLabels.get(sidebarEntryKey(taskSidebarRef(task)))
                      : undefined
                  }
                  emptyMessage={focus === "chats" && hasPinnedTasks ? "" : undefined}
                  buildGroups={buildGroups}
                  onItemsChange={setAllTasks}
                />
              </SidebarLspProvider>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              disabled={!organization.writable}
              onSelect={() => organization.showDialog({ type: "create" })}
            >
              {text("newSection")}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!organization.writable}
              onSelect={() => organization.setBatch(true)}
            >
              {text("batch")}
            </ContextMenuItem>
            <SidebarSortContextMenu
              sortBy={sortBy}
              setSortBy={setSortBy}
              dates={dates}
              setDates={setDates}
            />
            <ContextMenuItem onSelect={() => expansion(true)}>{text("expandAll")}</ContextMenuItem>
            <ContextMenuItem onSelect={() => expansion(false)}>
              {text("collapseAll")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
      {!archiveOpen && batch ? <SidebarBatchActions /> : null}
      <SidebarOrganizationDialog
        onSectionCreated={revealSection}
        onTarget={(entry) => {
          if (organization.dialog?.purpose === "manage") {
            if (entry.kind === "project") openWorktreeSettings(entry);
            else if (entry.kind === "worktree")
              openWorktreeSettings({ ...entry.origin, bindingId: entry.bindingId });
          } else createFor(entry);
        }}
      />
      {organization.projectEditor ? (
        <SidebarProjectEditor
          key={JSON.stringify([
            scopeKey(organization.projectEditor),
            organization.projectEditor.localProjectId,
          ])}
          target={organization.projectEditor}
          onEditProject={organization.editProject}
        />
      ) : null}
      {organization.scopeTarget ? (
        <ProjectScopeDialog key={sidebarEntryKey(organization.scopeTarget)} />
      ) : null}
    </div>
  );
}
