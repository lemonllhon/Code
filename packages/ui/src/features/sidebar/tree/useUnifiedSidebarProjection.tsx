import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { sidebarEntryKey, type LCodeTaskMeta, type SidebarEntryRef } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  useSidebarOrganization,
  type SidebarCatalogItem,
} from "@/features/sidebar/hooks/useSidebarOrganization.js";
import type { SidebarWorktreesResult } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { WorktreeBinding } from "@lcode/services";
import { WorkspaceSidebarItem } from "@/features/sidebar/WorkspaceSidebarItem.js";
import type { SidebarTimelineGroup } from "@/features/sidebar/tasks/WorkspaceTimelineTasksSection.js";
import {
  isTaskInSidebarBinding,
  isWorktreeSidebarTask,
} from "@/features/worktree/model/worktreeSidebar.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { groupTaskTimelineItems } from "@/features/sidebar/model/taskTimelineGroups.js";
import { SidebarEntryInteraction } from "./SidebarEntryInteraction.js";
import { SidebarSectionHeader } from "./SidebarSectionHeader.js";
import { unavailableSidebarGroup } from "./SidebarUnavailableEntry.js";
import { WorktreeSidebarRow } from "./WorktreeSidebarRow.js";
import { Button } from "@/components/ui/button.js";
import { useSidebarText } from "./sidebarText.js";
import { scopeKey, projectRef, treeRef, executionSetRef } from "./sidebarReferences.js";
import { ExecutionSetSidebarRow } from "./ExecutionSetSidebarRow.js";
import type { UnifiedSidebarTreeProps } from "./UnifiedSidebarTree.js";
import type { SidebarContentFocus } from "@/features/sidebar/model/sidebarTaskPreferences.js";
import {
  projectSidebarFocus,
  sidebarRootChats,
  type SidebarFocusVisibility,
} from "./sidebarFocusProjection.js";
import { sidebarSectionTimeline } from "./sidebarSectionTimeline.js";
import { sidebarChildTimeline } from "./sidebarChildTimeline.js";
import { SidebarFocusEmpty, SidebarSectionEmpty } from "./SidebarFocusEmpty.js";
import { useSidebarSystemActions } from "./useSidebarSystemActions.js";
import { SidebarProjectEntry } from "./SidebarProjectEntry.js";
import type { SidebarExecutionSetsResult } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";

interface UnifiedSidebarProjectionParams {
  visibility: SidebarFocusVisibility;
  props: UnifiedSidebarTreeProps;
  projects: WorkspaceTabState[];
  trees: SidebarWorktreesResult;
  sets: SidebarExecutionSetsResult;
  bindings: WorktreeBinding[];
  catalog: SidebarCatalogItem[];
  placement: Set<string>;
  isOpen(id: string): boolean;
  toggle(id: string): void;
  setExpanded: Dispatch<SetStateAction<Record<string, boolean>>>;
  limits: Record<string, number>;
  setLimits: Dispatch<SetStateAction<Record<string, number>>>;
  dates: boolean;
  sortBy: "created" | "updated";
  focus: SidebarContentFocus;
  setFocus(value: SidebarContentFocus): void;
  hasPinnedTasks: boolean;
  selectedTask(path: string, taskId: string, identity?: string, unreadAt?: number): void;
  activateTab: ComponentProps<typeof WorkspaceSidebarItem>["activateTab"];
  closeTab: ComponentProps<typeof WorkspaceSidebarItem>["closeTab"];
}

export function useUnifiedSidebarProjection(params: UnifiedSidebarProjectionParams) {
  const { visibility, props, projects, trees, sets, bindings, catalog, placement } = params;
  const { isOpen, toggle, setExpanded, limits, setLimits, dates, sortBy, focus, setFocus } = params;
  const { hasPinnedTasks, selectedTask, activateTab, closeTab } = params;
  const organization = useSidebarOrganization()!;
  const text = useSidebarText();
  const { intl, locale } = useLCodeIntl();
  const systemActions = useSidebarSystemActions(
    props,
    projects,
    trees,
    isOpen,
    toggle,
    setExpanded,
  );
  const renderProject = (tab: WorkspaceTabState, tasks: LCodeTaskMeta[]) => {
    const key = sidebarEntryKey(projectRef(tab));
    return (
      <SidebarProjectEntry
        tab={tab}
        tasks={tasks}
        props={props}
        trees={trees}
        sets={sets}
        bindings={bindings}
        placement={placement}
        open={isOpen(key)}
        toggle={() => toggle(key)}
        limit={limits[key] ?? 20}
        setLimits={setLimits}
        dates={dates}
        sortBy={sortBy}
        activateTab={activateTab}
        closeTab={closeTab}
      />
    );
  };
  const rootIndexes = new Map(
    organization.snapshot.rootOrders.map((ref, index) => [sidebarEntryKey(ref), index]),
  );
  const rootIndex = (ref: SidebarEntryRef) =>
    rootIndexes.get(sidebarEntryKey(ref)) ?? Number.MAX_SAFE_INTEGER;
  const buildGroups = (queriedTasks: LCodeTaskMeta[]): SidebarTimelineGroup[] => {
    const groups: SidebarTimelineGroup[] = [];
    const projected = projectSidebarFocus(
      focus,
      organization.snapshot,
      catalog,
      queriedTasks,
      visibility,
      sortBy,
    );
    const { tasks } = projected;
    const unavailable = (ref: SidebarEntryRef, fallback: string) =>
      groups.push(
        unavailableSidebarGroup(
          ref,
          catalog.find((item) => sidebarEntryKey(item.ref) === sidebarEntryKey(ref))?.label ||
            fallback,
        ),
      );
    const header = (
      id: string,
      title: string,
      section?: (typeof organization.snapshot.sections)[number],
      actions?: import("./SidebarSectionHeader.js").SidebarHeaderAction[],
    ) => {
      groups.push({
        key: `header:${id}`,
        label: null,
        items: [],
        header: (
          <SidebarSectionHeader
            title={title}
            open={isOpen(id)}
            toggle={() => toggle(id)}
            section={section}
            actions={actions}
            sectionKey={id}
          />
        ),
      });
    };
    // 工作树和工作集共用分页出口，避免相同的 20 条截取只在一个入口能继续展开。
    const addChildren = (ref: SidebarEntryRef, key: string, items: LCodeTaskMeta[]) => {
      if (!isOpen(key)) return;
      const limit = limits[key] ?? 20;
      groups.push(
        ...sidebarChildTimeline(items, ref, organization.snapshot.rootOrders, {
          limit,
          dates,
          sortBy,
          now: Date.now(),
          locale,
        }),
      );
      const showMore = () =>
        setLimits((current) => ({ ...current, [key]: (current[key] ?? 20) + 20 }));
      if (items.length > limit)
        groups.push({
          key: `more:${key}`,
          label: null,
          items: [],
          header: (
            <Button variant="ghost" size="sm" onClick={showMore}>
              {intl.formatMessage({ id: "taskList.showMore" })}
            </Button>
          ),
        });
    };
    const addEntry = (ref: SidebarEntryRef, explicit = false) => {
      const key = sidebarEntryKey(ref);
      if (ref.kind === "project") {
        const tab = projects.find((item) => sidebarEntryKey(projectRef(item)) === key);
        if (tab) groups.push({ key, label: null, items: [], header: renderProject(tab, tasks) });
        else unavailable(ref, ref.workspacePath);
      } else if (ref.kind === "worktree") {
        const entry = trees.entries.find((item) => sidebarEntryKey(treeRef(item)) === key);
        if (entry) {
          const items = tasks.filter(
            (task) =>
              isTaskInSidebarBinding(task, entry.binding) &&
              !placement.has(sidebarEntryKey(taskSidebarRef(task))),
          );
          groups.push({
            key,
            label: null,
            indent: true,
            collapsed: !isOpen(key),
            header: (
              <SidebarEntryInteraction entry={ref}>
                <WorktreeSidebarRow
                  entry={entry}
                  hasChats={items.length > 0}
                  task={tasks.find(
                    (task) =>
                      task.taskId === entry.binding.taskId &&
                      isTaskInSidebarBinding(task, entry.binding),
                  )}
                  collapsed={!isOpen(key)}
                  onToggle={() => toggle(key)}
                  available={
                    trees.lookup.has(scopeKey(entry.origin)) &&
                    !trees.unavailableScopeKeys.includes(scopeKey(entry.origin))
                  }
                  onCreateTask={props.onCreateTask}
                  onOpenFileTree={props.onOpenFileTree}
                  onSelectTask={selectedTask}
                  sourceReadError={trees.failures[entry.sourceKey ?? scopeKey(entry.origin)]}
                  sourceRefreshing={trees.loadingScopeKeys.includes(
                    entry.sourceKey ?? scopeKey(entry.origin),
                  )}
                  onRefreshSource={() =>
                    void trees.refresh(entry.sourceKey ?? scopeKey(entry.origin))
                  }
                />
              </SidebarEntryInteraction>
            ),
            items: [],
          });
          addChildren(ref, key, items);
        } else unavailable(ref, ref.bindingId);
      } else if (ref.kind === "executionSet") {
        const entry = sets.entries.find((entry) => sidebarEntryKey(executionSetRef(entry)) === key);
        if (entry && entry.snapshot.status !== "archived") {
          groups.push({
            key,
            label: null,
            indent: true,
            collapsed: !isOpen(key),
            header: (
              <SidebarEntryInteraction entry={ref}>
                <ExecutionSetSidebarRow
                  entry={entry}
                  sets={sets}
                  open={isOpen(key)}
                  onToggle={() => toggle(key)}
                  props={props}
                />
              </SidebarEntryInteraction>
            ),
            items: [],
          });
          if (isOpen(key))
            addChildren(
              ref,
              key,
              tasks.filter(
                (task) =>
                  task.executionSetRef?.executionSetId === entry.snapshot.id &&
                  scopeKey(task.executionSetRef.origin) === scopeKey(entry.origin) &&
                  !placement.has(sidebarEntryKey(taskSidebarRef(task))),
              ),
            );
        } else if (!entry) unavailable(ref, ref.executionSetId);
      } else {
        const task = tasks.find((item) => sidebarEntryKey(taskSidebarRef(item)) === key);
        if (task)
          groups.push({
            key,
            label: null,
            items: [task],
            directEntry: placement.has(key) ? ref : undefined,
          });
        else if (explicit && !trees.lookup.has(scopeKey(ref.workspace)))
          unavailable(ref, ref.taskId);
      }
    };
    const taskByKey = new Map(tasks.map((task) => [sidebarEntryKey(taskSidebarRef(task)), task]));
    for (const section of projected.sections) {
      const first = groups.length;
      const original = organization.snapshot.sections.find((item) => item.id === section.id);
      header(section.id, section.title, original);
      if (isOpen(section.id)) {
        if (focus === "chats") {
          for (const item of sidebarSectionTimeline(section, taskByKey, placement, {
            dates,
            sortBy,
            now: Date.now(),
            locale,
          }))
            if ("ref" in item) addEntry(item.ref, true);
            else groups.push(item);
        } else for (const ref of section.entries) addEntry(ref, true);
        if (groups.length === first + 1) {
          const empty = original?.entries.length === 0;
          groups.push({
            key: `empty:${section.id}`,
            label: null,
            items: [],
            header: (
              <SidebarSectionEmpty
                id={section.id}
                empty={empty}
                filtered={focus !== "all"}
                showAll={() => setFocus("all")}
              />
            ),
          });
        }
      }
      for (const group of groups.slice(first)) group.contextSectionId = section.id;
    }
    const sectionGroups = groups.length;
    const rootProjects = projects
      .filter((tab) => !placement.has(sidebarEntryKey(projectRef(tab))))
      .sort((a, b) => rootIndex(projectRef(a)) - rootIndex(projectRef(b)));
    const rootTrees = trees.entries
      .filter((entry) => !placement.has(sidebarEntryKey(treeRef(entry))))
      .sort((a, b) => rootIndex(treeRef(a)) - rootIndex(treeRef(b)));
    const rootSets = sets.entries
      .filter(
        (entry) =>
          entry.snapshot.status !== "archived" &&
          !placement.has(sidebarEntryKey(executionSetRef(entry))),
      )
      .sort((a, b) => rootIndex(executionSetRef(a)) - rootIndex(executionSetRef(b)));
    const unresolved =
      focus === "all"
        ? tasks.filter(
            (task) =>
              isWorktreeSidebarTask(task, bindings) &&
              !trees.entries.some((entry) => isTaskInSidebarBinding(task, entry.binding)) &&
              !sets.entries.some(
                (entry) =>
                  task.executionSetRef?.executionSetId === entry.snapshot.id &&
                  scopeKey(task.executionSetRef.origin) === scopeKey(entry.origin),
              ) &&
              !placement.has(sidebarEntryKey(taskSidebarRef(task))),
          )
        : [];
    // 空分类以真实成员判断，不能因折叠或来源读取失败误删导航入口。
    if ((focus === "all" || focus === "projects") && rootProjects.length) {
      header("projects", text("projects"), undefined, systemActions.projects);
      if (isOpen("projects")) for (const tab of rootProjects) addEntry(projectRef(tab));
    }
    if (
      (focus === "all" || focus === "worktrees") &&
      (rootTrees.length || rootSets.length || unresolved.length)
    ) {
      header("worktrees", text("worktrees"), undefined, systemActions.worktrees);
      if (isOpen("worktrees")) {
        for (const entry of rootTrees) addEntry(treeRef(entry));
        for (const entry of rootSets) addEntry(executionSetRef(entry));
        if (unresolved.length)
          groups.push({
            key: "unresolved",
            label: null,
            items: unresolved,
            header: (
              <p className="px-3 text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "worktree.sidebarUnresolved" })}
              </p>
            ),
          });
      }
    }
    const chats =
      focus === "chats"
        ? projected.chats
        : focus === "all"
          ? sidebarRootChats(tasks, projects, bindings, placement)
          : [];
    if (chats.length) {
      header("chats", text("chats"), undefined, systemActions.chats);
      if (isOpen("chats")) {
        if (dates)
          groups.push(...groupTaskTimelineItems(chats, { sortBy, now: Date.now(), locale }));
        else groups.push({ key: "chats", label: null, items: chats });
      }
    }
    if (
      focus !== "all" &&
      groups.length === sectionGroups &&
      !projected.sections.some((section) => section.entries.length) &&
      !(focus === "chats" && hasPinnedTasks)
    )
      groups.push({
        key: "focus-empty",
        label: null,
        items: [],
        header: <SidebarFocusEmpty showAll={() => setFocus("all")} />,
      });
    return groups;
  };
  return buildGroups;
}
