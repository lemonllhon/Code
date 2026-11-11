import {
  sidebarEntryKey,
  type SidebarEntryRef,
  type SidebarMutation,
  type SidebarOrganization,
} from "@lcode/shared";
import { sidebarInsertionIndex, taskSidebarRef } from "./sidebarOrganization.js";

export function orderSidebarChildTasks<
  T extends { taskId: string; workspacePath: string; workspaceIdentity?: string },
>(tasks: T[], rootOrders: readonly SidebarEntryRef[]): T[] {
  const ranks = new Map(rootOrders.map((ref, index) => [sidebarEntryKey(ref), index]));
  return [...tasks].sort(
    (a, b) =>
      (ranks.get(sidebarEntryKey(taskSidebarRef(a))) ?? Number.MAX_SAFE_INTEGER) -
      (ranks.get(sidebarEntryKey(taskSidebarRef(b))) ?? Number.MAX_SAFE_INTEGER),
  );
}

/** 子会话重排只写引用顺序，不提交 move，避免将自然会话拆出项目/工作树。 */
export function sidebarChildReorder(
  snapshot: SidebarOrganization,
  catalog: readonly { ref: SidebarEntryRef; naturalParent?: SidebarEntryRef }[],
  parent: SidebarEntryRef,
  moving: SidebarEntryRef[],
  target: SidebarEntryRef,
  edge: "before" | "after",
): SidebarMutation | null {
  const explicit = new Set(
    snapshot.sections.flatMap((section) => section.entries.map(sidebarEntryKey)),
  );
  const parentKey = sidebarEntryKey(parent);
  const siblings = catalog.filter(
    (item) =>
      item.ref.kind === "task" &&
      item.naturalParent &&
      sidebarEntryKey(item.naturalParent) === parentKey &&
      !explicit.has(sidebarEntryKey(item.ref)),
  );
  const keys = new Set(siblings.map((item) => sidebarEntryKey(item.ref)));
  if (
    target.kind !== "task" ||
    !keys.has(sidebarEntryKey(target)) ||
    !moving.length ||
    moving.some((ref) => ref.kind !== "task" || !keys.has(sidebarEntryKey(ref)))
  )
    return null;
  const current = [
    ...new Map(
      [...snapshot.rootOrders, ...siblings.map((item) => item.ref)]
        .filter((ref) => keys.has(sidebarEntryKey(ref)))
        .map((ref) => [sidebarEntryKey(ref), ref]),
    ).values(),
  ];
  const movingKeys = new Set(moving.map(sidebarEntryKey));
  const orderedMoving = current.filter((ref) => movingKeys.has(sidebarEntryKey(ref)));
  const index = sidebarInsertionIndex(current, orderedMoving, target, edge);
  if (index === null) return null;
  const rest = current.filter((ref) => !movingKeys.has(sidebarEntryKey(ref)));
  rest.splice(index, 0, ...orderedMoving);
  if (rest.every((ref, index) => sidebarEntryKey(ref) === sidebarEntryKey(current[index]!)))
    return null;
  return {
    type: "reorderRoot",
    kind: "task",
    entries: [
      // 中文依据：不能用当前父容器覆盖其它父容器或离线来源的已保存顺序。
      ...snapshot.rootOrders.filter(
        (ref) => ref.kind === "task" && !keys.has(sidebarEntryKey(ref)),
      ),
      ...rest,
    ],
  };
}
