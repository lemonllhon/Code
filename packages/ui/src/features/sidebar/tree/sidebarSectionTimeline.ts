import {
  sidebarEntryKey,
  type LCodeTaskMeta,
  type Locale,
  type SidebarSection,
} from "@lcode/shared";
import type { SidebarTimelineGroup } from "@/features/sidebar/tasks/WorkspaceTimelineTasksSection.js";
import { groupTaskTimelineItems } from "@/features/sidebar/model/taskTimelineGroups.js";

/** 显式成员是手动位置边界，继承会话的日期分段不能吞掉它的插入落点。 */
export function sidebarSectionTimeline(
  section: SidebarSection,
  tasks: ReadonlyMap<string, LCodeTaskMeta>,
  placement: ReadonlySet<string>,
  options: { dates: boolean; sortBy: "created" | "updated"; now: number; locale: Locale },
): Array<SidebarTimelineGroup | { ref: SidebarSection["entries"][number] }> {
  const result: Array<SidebarTimelineGroup | { ref: SidebarSection["entries"][number] }> = [];
  let inherited: LCodeTaskMeta[] = [];
  const flush = () => {
    if (!inherited.length) return;
    const prefix = `${section.id}:inherited:${result.length}`;
    const groups = options.dates
      ? groupTaskTimelineItems(inherited, options)
      : [{ key: "chats", label: null, items: inherited }];
    result.push(...groups.map((group) => ({ ...group, key: `${prefix}:${group.key}` })));
    inherited = [];
  };
  for (const ref of section.entries) {
    const key = sidebarEntryKey(ref);
    const task = tasks.get(key);
    if (!placement.has(key) && task) inherited.push(task);
    else {
      flush();
      result.push({ ref });
    }
  }
  flush();
  return result;
}
