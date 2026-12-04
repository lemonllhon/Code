export const PROMPT_TRIGGER_PANEL_GAP_PX = 4;
export const PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX = 8;
/** 触发面板在上方展开的稳定期望高度（覆盖 max-h-56 列表与底部提示），避免连续键入过滤时上下跳边。 */
export const PROMPT_TRIGGER_PANEL_PREFERRED_HEIGHT_PX = 264;

export interface PromptTriggerPanelRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface VerticalClipBounds {
  top: number;
  bottom: number;
}

export interface ResolvePromptTriggerPanelLayoutInput {
  anchorRect: PromptTriggerPanelRect;
  viewportWidth: number;
  viewportHeight: number;
  clipBounds?: VerticalClipBounds | null;
  gapPx?: number;
  edgeMarginPx?: number;
  preferredHeightPx?: number;
}

export interface PromptTriggerPanelLayout {
  visible: boolean;
  side: "top" | "bottom";
  left: number;
  width: number;
  top: number | null;
  bottom: number | null;
  maxHeight: number;
}

const HIDDEN_LAYOUT: PromptTriggerPanelLayout = {
  visible: false,
  side: "top",
  left: 0,
  width: 0,
  top: null,
  bottom: null,
  maxHeight: 0,
};

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 计算共享输入壳触发面板的 fixed 浮层坐标与可用高度。
 *
 * 根因：过去触发面板通过 `absolute bottom-full` 挂载在 `<form>` 内部，行内编辑首条消息或顶部消息时
 * 会向上越过时间线滚动容器顶边而被硬裁切，且无法向下翻转。
 * 修复依据：以 `<form>` 矩形为唯一锚点，结合视口与纵向滚动祖先顶边计算上下可用空间，优先上方、
 * 上方不足且下方更宽裕时翻转下方，并将最大高度收敛在当前侧可视空间内。
 */
export function resolvePromptTriggerPanelLayout({
  anchorRect,
  viewportWidth,
  viewportHeight,
  clipBounds = null,
  gapPx = PROMPT_TRIGGER_PANEL_GAP_PX,
  edgeMarginPx = PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX,
  preferredHeightPx = PROMPT_TRIGGER_PANEL_PREFERRED_HEIGHT_PX,
}: ResolvePromptTriggerPanelLayoutInput): PromptTriggerPanelLayout {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    !Number.isFinite(anchorRect.width) ||
    !Number.isFinite(anchorRect.height) ||
    anchorRect.width <= 0 ||
    anchorRect.height <= 0
  ) {
    return HIDDEN_LAYOUT;
  }

  const visibleTop = clipBounds ? Math.max(0, clipBounds.top) : 0;
  const visibleBottom = clipBounds ? Math.min(viewportHeight, clipBounds.bottom) : viewportHeight;
  if (anchorRect.bottom <= visibleTop || anchorRect.top >= visibleBottom) {
    return HIDDEN_LAYOUT;
  }

  const panelTopBound = Math.min(
    Math.max(edgeMarginPx, viewportHeight - edgeMarginPx),
    Math.max(edgeMarginPx, (clipBounds ? Math.max(0, clipBounds.top) : 0) + edgeMarginPx),
  );
  const panelBottomBound = Math.max(panelTopBound, viewportHeight - edgeMarginPx);

  const spaceAbove = Math.max(0, anchorRect.top - gapPx - panelTopBound);
  const spaceBelow = Math.max(0, panelBottomBound - (anchorRect.bottom + gapPx));
  const side: "top" | "bottom" =
    spaceAbove >= preferredHeightPx || spaceAbove >= spaceBelow ? "top" : "bottom";
  const maxHeight = Math.floor(side === "top" ? spaceAbove : spaceBelow);

  const maxWidth = Math.max(0, viewportWidth - edgeMarginPx * 2);
  const width = roundPx(Math.min(anchorRect.width, maxWidth));
  if (width <= 0 || maxHeight <= 0) {
    return HIDDEN_LAYOUT;
  }

  const maxLeft = Math.max(edgeMarginPx, viewportWidth - edgeMarginPx - width);
  const left = roundPx(Math.min(Math.max(anchorRect.left, edgeMarginPx), maxLeft));

  if (side === "top") {
    const bottom = roundPx(
      Math.min(
        viewportHeight - panelTopBound,
        Math.max(edgeMarginPx, viewportHeight - (anchorRect.top - gapPx)),
      ),
    );
    return {
      visible: true,
      side,
      left,
      width,
      top: null,
      bottom,
      maxHeight,
    };
  }

  const top = roundPx(
    Math.min(panelBottomBound, Math.max(panelTopBound, anchorRect.bottom + gapPx)),
  );
  return {
    visible: true,
    side,
    left,
    width,
    top,
    bottom: null,
    maxHeight,
  };
}

function isVerticalScrollClipElement(element: HTMLElement, view: Window): boolean {
  if (element.hasAttribute("data-v4-timeline-scroll")) {
    return true;
  }
  const overflowY = view.getComputedStyle(element).overflowY;
  return overflowY === "auto" || overflowY === "scroll";
}

/** 收集锚点上方所有真实纵向滚动容器，用于计算顶部工作区栏边界与离屏隐藏。 */
export function collectVerticalScrollClipAncestors(anchor: HTMLElement | null): HTMLElement[] {
  if (!anchor || !anchor.isConnected) {
    return [];
  }
  const doc = anchor.ownerDocument;
  const view = doc.defaultView;
  if (!view) {
    return [];
  }
  const ancestors: HTMLElement[] = [];
  let current = anchor.parentElement;
  while (current && current !== doc.body && current !== doc.documentElement) {
    if (isVerticalScrollClipElement(current, view)) {
      ancestors.push(current);
    }
    current = current.parentElement;
  }
  return ancestors;
}

export function resolveVerticalScrollClipBounds(
  ancestors: readonly HTMLElement[],
): VerticalClipBounds | null {
  if (ancestors.length === 0) {
    return null;
  }
  let top = -Infinity;
  let bottom = Infinity;
  for (const ancestor of ancestors) {
    const rect = ancestor.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
    return null;
  }
  return { top, bottom };
}

/** 计算锚点顶部防侵入留白，供 Radix Popover（如 `+` 菜单）避开滚动容器上方的顶部栏。 */
export function resolvePromptTriggerPanelTopInset(
  anchor: HTMLElement | null,
  edgeMarginPx = PROMPT_TRIGGER_PANEL_EDGE_MARGIN_PX,
): number {
  if (!anchor || !anchor.isConnected) {
    return edgeMarginPx;
  }
  const view = anchor.ownerDocument.defaultView;
  const bounds = resolveVerticalScrollClipBounds(collectVerticalScrollClipAncestors(anchor));
  const rawInset = Math.max(
    edgeMarginPx,
    Math.ceil((bounds ? Math.max(0, bounds.top) : 0) + edgeMarginPx),
  );
  if (!view || view.innerHeight <= 0) {
    return rawInset;
  }
  return Math.min(rawInset, Math.max(edgeMarginPx, view.innerHeight - edgeMarginPx));
}
