import { sidebarEntryKey, type LCodeTaskMeta, type SidebarOrganization } from "@lcode/shared";
import type { SidebarCatalogItem } from "@/hooks/useSidebarOrganization.js";
import type { SidebarContentFocus } from "@/lib/sidebarTaskPreferences.js";
import { taskSidebarRef } from "@/lib/sidebarOrganization.js";
import { compareLCodeTaskListItems } from "@/lib/taskListOrdering.js";

/** 专注只投影导航，独立会话引用优先于容器继承，不能重复出现或写回组织事实。 */
export function projectSidebarFocus(
  focus: SidebarContentFocus,
  snapshot: SidebarOrganization,
  catalog: SidebarCatalogItem[],
  tasks: LCodeTaskMeta[],
  inactiveScopes?: ReadonlySet<string>,
  sortBy: "created" | "updated" = "updated",
) {
  const explicit = new Set(
    snapshot.sections.flatMap((section) => section.entries.map(sidebarEntryKey)),
  );
  const taskItems = catalog.filter((item) => item.ref.kind === "task");
  const uniqueTasks = new Map(tasks.map((task) => [sidebarEntryKey(taskSidebarRef(task)), task]));
  const children = new Map<string, typeof taskItems>();
  for (const item of taskItems) {
    if (!item.naturalParent || explicit.has(sidebarEntryKey(item.ref))) continue;
    const key = sidebarEntryKey(item.naturalParent);
    const entries = children.get(key) ?? [];
    entries.push(item);
    children.set(key, entries);
  }
  const sections = snapshot.sections
    .map((section) => ({
      ...section,
      entries: section.entries.flatMap((ref) => {
        const scope =
          ref.kind === "project" ? ref : ref.kind === "task" ? ref.workspace : ref.origin;
        // 中文依据：归档保留分区事实以便恢复，活动投影不能把隐藏引用误显示为“来源不可用”。
        if (inactiveScopes?.has(scope.workspaceIdentity?.trim() || scope.workspacePath)) return [];
        if (focus === "all") return [ref];
        if (focus === "projects") return ref.kind === "project" ? [ref] : [];
        if (focus === "worktrees")
          return ref.kind === "worktree" || ref.kind === "executionSet" ? [ref] : [];
        return ref.kind === "task"
          ? [ref]
          : (children.get(sidebarEntryKey(ref)) ?? []).map((item) => item.ref);
      }),
    }))
    .filter((section) => focus === "all" || section.entries.length > 0);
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
