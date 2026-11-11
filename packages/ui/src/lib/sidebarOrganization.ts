import {
  sidebarEntryKey,
  type SidebarEntryRef,
  type SidebarMutation,
  type SidebarOrganization,
} from "@lcode/shared";
export function taskSidebarRef(task: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}): SidebarEntryRef {
  return {
    kind: "task",
    workspace: {
      workspacePath: task.workspacePath,
      ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
    },
    taskId: task.taskId,
  };
}
export function invertSidebarMutations(
  before: SidebarOrganization,
  mutations: SidebarMutation[],
): SidebarMutation[] {
  const inverse: SidebarMutation[] = [];
  for (const mutation of [...mutations].reverse()) {
    if (mutation.type === "import") continue;
    if (mutation.type === "create")
      inverse.push({ type: "remove", sectionId: mutation.section.id });
    if (mutation.type === "rename") {
      const section = before.sections.find((item) => item.id === mutation.sectionId);
      if (section) inverse.push({ type: "rename", sectionId: section.id, title: section.title });
    }
    if (mutation.type === "remove") {
      const index = before.sections.findIndex((item) => item.id === mutation.sectionId);
      const section = before.sections[index];
      if (section) inverse.push({ type: "create", section, index });
    }
    if (mutation.type === "reorder")
      inverse.push({
        type: "reorder",
        sectionId: mutation.sectionId,
        index: before.sections.findIndex((item) => item.id === mutation.sectionId),
      });
    if (mutation.type === "reorderRoot")
      inverse.push({
        type: "reorderRoot",
        kind: mutation.kind,
        entries: before.rootOrders.filter((entry) => entry.kind === mutation.kind),
      });
  }
  // 中文依据：移动也会清空来源分区默认目标，撤销必须恢复完整受影响结构；调用方已用 revision 防止覆盖并发整理。
  if (mutations.some((mutation) => ["move", "editSection", "forget"].includes(mutation.type)))
    for (const section of before.sections)
      inverse.push({
        type: "editSection",
        sectionId: section.id,
        title: section.title,
        entries: section.entries,
        defaultTargetRef: section.defaultTargetRef,
      });
  return inverse;
}
export function normalizeSidebarSelection(
  entries: SidebarEntryRef[],
  sectionEntries: SidebarEntryRef[] = [],
  parents = new Map<string, string>(),
) {
  const explicitTasks = new Set(
    sectionEntries.filter((item) => item.kind === "task").map(sidebarEntryKey),
  );
  const projects = new Set(
    entries.filter((item) => item.kind === "project").map((entry) => sidebarEntryKey(entry)),
  );
  const containers = new Set(entries.filter((entry) => entry.kind !== "task").map(sidebarEntryKey));
  return entries.filter(
    (entry) =>
      entry.kind !== "task" ||
      explicitTasks.has(sidebarEntryKey(entry)) ||
      (parents.has(sidebarEntryKey(entry))
        ? !containers.has(parents.get(sidebarEntryKey(entry))!)
        : !projects.has(sidebarEntryKey({ kind: "project", ...entry.workspace }))),
  );
}
export function sidebarInsertionIndex(
  current: SidebarEntryRef[],
  moving: SidebarEntryRef[],
  target: SidebarEntryRef,
  edge: "before" | "after" = "before",
): number | null {
  const keys = new Set(moving.map(sidebarEntryKey));
  if (keys.has(sidebarEntryKey(target))) return null;
  const index = current
    .filter((entry) => !keys.has(sidebarEntryKey(entry)))
    .findIndex((entry) => sidebarEntryKey(entry) === sidebarEntryKey(target));
  return index < 0 ? null : index + (edge === "after" ? 1 : 0);
}

export function sidebarSectionMoveIndex(
  sections: readonly { id: string }[],
  visibleIds: readonly string[],
  sectionId: string,
  direction: "up" | "down" | "top" | "bottom",
): number | null {
  const visible = new Set(visibleIds);
  const neighbors = sections.filter((section) => visible.has(section.id));
  const index = neighbors.findIndex((section) => section.id === sectionId);
  if (index < 0) return null;
  const target =
    direction === "up"
      ? index - 1
      : direction === "down"
        ? index + 1
        : direction === "top"
          ? 0
          : neighbors.length - 1;
  if (target < 0 || target >= neighbors.length || target === index) return null;
  // 中文依据：专注隐藏分区仍占完整索引；以可见邻居换算目标，不能回写过滤后的分区数组。
  return sections.findIndex((section) => section.id === neighbors[target]!.id);
}
