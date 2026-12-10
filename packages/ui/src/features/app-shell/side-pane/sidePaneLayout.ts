export const SIDE_PANE_DEFAULT_EXPANDED_SIZE = "45%";
export const SIDE_PANE_DEFAULT_EXPANDED_RATIO = 0.45;

const SIDE_PANE_TAB_MIN_WIDTH_PX = 60;
export const SIDE_PANE_ACTIVE_TAB_MIN_WIDTH_PX = 120;
const SIDE_PANE_TAB_GAP_PX = 4;
const SIDE_PANE_TAB_OVERFLOW_TOLERANCE_PX = 1;

export function resolveSidePaneTabsOverflow({
  addButtonInside,
  addButtonWidth,
  tabCount,
  viewportWidth,
}: {
  addButtonInside: boolean;
  addButtonWidth: number;
  tabCount: number;
  viewportWidth: number;
}): boolean {
  const viewportWidthWithAddButtonInside = viewportWidth + (addButtonInside ? 0 : addButtonWidth);
  // 当前标签的优先宽度也必须进入稳定预算，否则新增按钮会在临界尺寸反复移位。
  const tabsWidth =
    Math.max(0, tabCount - 1) * SIDE_PANE_TAB_MIN_WIDTH_PX +
    (tabCount > 0
      ? Math.min(SIDE_PANE_ACTIVE_TAB_MIN_WIDTH_PX, viewportWidthWithAddButtonInside)
      : 0) +
    Math.max(0, tabCount - 1) * SIDE_PANE_TAB_GAP_PX;
  const addButtonGap = tabCount > 0 ? SIDE_PANE_TAB_GAP_PX : 0;
  const contentWidthWithAddButtonInside = tabsWidth + addButtonGap + addButtonWidth;

  return (
    contentWidthWithAddButtonInside >
    viewportWidthWithAddButtonInside + SIDE_PANE_TAB_OVERFLOW_TOLERANCE_PX
  );
}
