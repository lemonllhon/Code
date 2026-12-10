import {
  sidebarEntryKey,
  type LCodeTaskMeta,
  type SidebarEntryRef,
  type SidebarOrganization,
} from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import type { SidebarCatalogItem } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import type { SidebarContentFocus } from "@/features/sidebar/model/sidebarTaskPreferences.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { compareLCodeTaskListItems } from "@/features/sidebar/model/taskListOrdering.js";
import { isWorktreeSidebarTask } from "@/features/worktree/model/worktreeSidebar.js";
import { isTaskInSidebarProject } from "./sidebarReferences.js";

export interface SidebarFocusVisibility {
  isEntryActive(ref: SidebarEntryRef): boolean;
  isTaskActive(task: LCodeTaskMeta): boolean;
}

/** 专注只投影导航，独立会话引用优先于容器继承，不能重复出现或写回组织事实。 */
export function projectSidebarFocus(
  focus: SidebarContentFocus,
  snapshot: SidebarOrganization,
  catalog: SidebarCatalogItem[],
  tasks: LCodeTaskMeta[],
  visibility?: SidebarFocusVisibility,
  sortBy: "created" | "updated" = "updated",
) {
  const explicit = new Set(
    snapshot.sections.flatMap((section) => section.entries.map(sidebarEntryKey)),
  );
  const taskItems = catalog.filter((item) => item.ref.kind === "task");
  const uniqueTasks = new Map(tasks.map((task) => [sidebarEntryKey(taskSidebarRef(task)), task]));
  const inactiveTaskKeys = new Set<string>();
  for (const [key, task] of uniqueTasks)
    if (visibility && !visibility.isTaskActive(task)) {
      inactiveTaskKeys.add(key);
      uniqueTasks.delete(key);
    }
  const children = new Map<string, typeof taskItems>();
  for (const item of taskItems) {
    const keyOfTask = sidebarEntryKey(item.ref);
    if (!item.naturalParent || explicit.has(keyOfTask) || inactiveTaskKeys.has(keyOfTask)) continue;
    const key = sidebarEntryKey(item.naturalParent);
    const entries = children.get(key) ?? [];
    entries.push(item);
    children.set(key, entries);
  }
  // 筛选后的空分区仍是有效的导航位置，不能把内容为空当作分区不存在。
  const sections = snapshot.sections.map((section) => ({
    ...section,
    entries: section.entries.flatMap((ref) => {
      // 中文依据：归档保留分区事实以便恢复，活动投影不能把隐藏引用误显示为“来源不可用”。
      if (visibility && !visibility.isEntryActive(ref)) return [];
      if (ref.kind === "task" && inactiveTaskKeys.has(sidebarEntryKey(ref))) return [];
      if (focus === "all") return [ref];
      if (focus === "projects") return ref.kind === "project" ? [ref] : [];
      if (focus === "worktrees")
        return ref.kind === "worktree" || ref.kind === "executionSet" ? [ref] : [];
      return ref.kind === "task"
        ? [ref]
        : (children.get(sidebarEntryKey(ref)) ?? []).map((item) => item.ref);
    }),
  }));
  if (focus === "chats") {
    for (const section of sections) {
      // 中文依据：按容器 flatMap 会把较新的另一来源排在后面；只重排继承槽位，显式会话保留手动位置。
      const inherited = section.entries
        .filter((ref) => !explicit.has(sidebarEntryKey(ref)))
        .sort((left, right) => {
          const a = uniqueTasks.get(sidebarEntryKey(left));
          const b = uniqueTasks.get(sidebarEntryKey(right));
          return a && b ? compareLCodeTaskListItems(a, b, sortBy) : 0;
        });
      let index = 0;
      section.entries = section.entries.map((ref) =>
        explicit.has(sidebarEntryKey(ref)) ? ref : inherited[index++]!,
      );
    }
  }
  const placed = new Set(sections.flatMap((section) => section.entries.map(sidebarEntryKey)));
  return {
    sections,
    tasks: [...uniqueTasks.values()],
    chats: [...uniqueTasks.values()].filter(
      (task) => !placed.has(sidebarEntryKey(taskSidebarRef(task))),
    ),
  };
}

export function sidebarTaskSourceLabels(catalog: SidebarCatalogItem[]) {
  const byKey = new Map(catalog.map((item) => [sidebarEntryKey(item.ref), item]));
  return new Map(
    catalog
      .filter((item) => item.ref.kind === "task")
      .map((item) => {
        const parent = item.naturalParent && byKey.get(sidebarEntryKey(item.naturalParent));
        return [
          sidebarEntryKey(item.ref),
          parent ? `${parent.label} · ${parent.detail}` : item.detail,
        ];
      }),
  );
}

export function sidebarRootChats(
  tasks: readonly LCodeTaskMeta[],
  projects: readonly WorkspaceTabState[],
  bindings: readonly WorktreeBinding[],
  placement: ReadonlySet<string>,
) {
  // 同目录的另一项目不接管逻辑归属。找不到真实项目容器的会话仍需保留入口。
  return tasks.filter(
    (task) =>
      !isWorktreeSidebarTask(task, bindings) &&
      !placement.has(sidebarEntryKey(taskSidebarRef(task))) &&
      !projects.some((tab) => isTaskInSidebarProject(task, tab)),
  );
}
