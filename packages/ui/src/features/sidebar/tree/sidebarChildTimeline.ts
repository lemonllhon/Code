import {
  sidebarEntryKey,
  type LCodeTaskMeta,
  type SidebarEntryRef,
  type Locale,
} from "@lcode/shared";
import type { SidebarTimelineGroup } from "@/features/sidebar/tasks/WorkspaceTimelineTasksSection.js";
import { orderSidebarChildTasks } from "@/features/sidebar/model/sidebarChildOrder.js";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { groupTaskTimelineItems } from "@/features/sidebar/model/taskTimelineGroups.js";

/** 手动顺序必须在分页前投影；日期重组不能将用户刚放置的相邻行再次分开。 */
export function sidebarChildTimeline(
  tasks: LCodeTaskMeta[],
  parent: SidebarEntryRef,
  rootOrders: SidebarEntryRef[],
  options: {
    limit: number;
    dates: boolean;
    sortBy: "created" | "updated";
    now: number;
    locale: Locale;
  },
): SidebarTimelineGroup[] {
  const ordered = orderSidebarChildTasks(tasks, rootOrders);
  const ranks = new Set(rootOrders.map(sidebarEntryKey));
  const manual = ordered.some((task) => ranks.has(sidebarEntryKey(taskSidebarRef(task))));
  const items = ordered.slice(0, options.limit);
  if (!items.length) return [];
  const groups =
    options.dates && !manual
      ? groupTaskTimelineItems(items, options)
      : [{ key: "children", label: null, items }];
  return groups.map((group) => ({
    ...group,
    key: `${sidebarEntryKey(parent)}:${group.key}`,
    indent: true,
    naturalParent: parent,
  }));
}
