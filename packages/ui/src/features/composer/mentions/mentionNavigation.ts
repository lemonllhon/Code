import type { MentionItem } from "./mentionTypes.js";
function getWrappedMentionIndex(currentIndex: number, delta: number, itemCount: number): number {
  if (itemCount <= 0) {
    return 0;
  }

  // mention 面板的上下键导航以前会把边界直接 clamp 到首/尾项。
  // 这里改成循环取模，保证按上键能从第一项跳到最后一项，按下键也能从最后一项回到第一项。
  return (currentIndex + delta + itemCount) % itemCount;
}

/**
 * 在循环导航的基础上跳过禁选项（V1 同名 Plugin 冲突项）。
 * 全部禁选时保持原地不动，Enter/Tab 的选择守卫会拒绝插入。
 */
export function getNextEnabledMentionIndex(
  currentIndex: number,
  delta: number,
  items: ReadonlyArray<Pick<MentionItem, "disabled">>,
): number {
  if (items.length === 0) {
    return 0;
  }
  let next = getWrappedMentionIndex(currentIndex, delta, items.length);
  for (let step = 0; step < items.length; step++) {
    if (!items[next]?.disabled) {
      return next;
    }
    next = getWrappedMentionIndex(next, delta >= 0 ? 1 : -1, items.length);
  }
  return currentIndex;
}

/**
 * 候选首次出现或异步分组更新时，把选中项收敛到可选条目。
 * 根因：冲突 Plugin 保持可见后可能占据 flatItems[0]；若仍默认选中 0，
 * 第一次 Enter/Tab 会命中禁选项并回落编辑器默认行为，而不是继续键盘导航。
 */
export function coerceEnabledMentionIndex(
  currentIndex: number,
  items: ReadonlyArray<Pick<MentionItem, "disabled">>,
): number {
  if (items.length === 0) {
    return 0;
  }
  const boundedIndex = Math.min(Math.max(currentIndex, 0), items.length - 1);
  if (!items[boundedIndex]?.disabled) {
    return boundedIndex;
  }
  const firstEnabledIndex = items.findIndex((item) => !item.disabled);
  return firstEnabledIndex >= 0 ? firstEnabledIndex : boundedIndex;
}
