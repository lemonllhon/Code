import type { DesktopAssistantPlacement, DesktopAssistantWindowBounds } from "@lcode/shared";

export interface DisplayWorkAreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopDisplayDescriptor {
  id: string;
  workArea: DisplayWorkAreaRect;
  scaleFactor?: number;
  primary?: boolean;
}

export interface ResolvedAssistantBounds {
  bounds: DesktopAssistantWindowBounds;
  recovered: boolean;
  reason?: "display_removed" | "out_of_bounds";
}

const MIN_VISIBLE_OVERLAP_W = 64;
const MIN_VISIBLE_OVERLAP_H = 32;

function intersectionArea(
  a: { x: number; y: number; width: number; height: number },
  b: DisplayWorkAreaRect,
): { w: number; h: number } {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return { w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

function clampToWorkArea(
  bounds: { x: number; y: number; width: number; height: number },
  display: DesktopDisplayDescriptor,
): DesktopAssistantWindowBounds {
  const area = display.workArea;
  const width = Math.max(160, Math.min(bounds.width, area.width));
  const height = Math.max(32, Math.min(bounds.height, area.height));
  const maxX = Math.max(area.x, area.x + area.width - width);
  const maxY = Math.max(area.y, area.y + area.height - height);
  return {
    x: Math.max(area.x, Math.min(Math.round(bounds.x), maxX)),
    y: Math.max(area.y, Math.min(Math.round(bounds.y), maxY)),
    width,
    height,
    displayId: display.id,
  };
}

export function computeAnchoredBounds(
  display: DesktopDisplayDescriptor,
  placement: DesktopAssistantPlacement,
  size: { width: number; height: number },
): DesktopAssistantWindowBounds {
  const area = display.workArea;
  const width = Math.max(160, Math.min(size.width, area.width));
  const height = Math.max(32, Math.min(size.height, area.height));
  const cx = area.x + Math.floor((area.width - width) / 2);
  const y =
    placement === "bottom"
      ? area.y + area.height - height - 16
      : placement === "floating"
        ? area.y + 96
        : area.y + 12;
  return clampToWorkArea({ x: cx, y, width, height }, display);
}

/**
 * 按当前在线显示器列表钳位桌面助手位置；当保存的副屏被拔出或坐标完全越界时，
 * 自动恢复到主显示器可见工作区并返回 `recovered: true`。
 */
export function clampAssistantBoundsToDisplays(
  savedBounds: DesktopAssistantWindowBounds | undefined,
  displays: readonly DesktopDisplayDescriptor[],
  options: {
    placement: DesktopAssistantPlacement;
    defaultWidth?: number;
    defaultHeight?: number;
  },
): ResolvedAssistantBounds {
  const width = savedBounds?.width ?? options.defaultWidth ?? 468;
  const height = savedBounds?.height ?? options.defaultHeight ?? 196;
  const primary: DesktopDisplayDescriptor = displays.find((d) => d.primary) ??
    displays[0] ?? {
      id: "primary-fallback",
      workArea: { x: 0, y: 0, width: 1280, height: 800 },
      primary: true,
    };

  if (!savedBounds) {
    return {
      bounds: computeAnchoredBounds(primary, options.placement, { width, height }),
      recovered: false,
    };
  }

  // 1. 若显式绑定了 displayId 且该显示器已不存在（显示器拔出），先检查是否仍与其它可见屏充分相交，
  // 否则恢复回主显示器可见工作区。
  const savedDisplayPresent = savedBounds.displayId
    ? displays.some((d) => d.id === savedBounds.displayId)
    : false;

  let bestDisplay: DesktopDisplayDescriptor | null = null;
  let bestArea = 0;
  for (const display of displays) {
    const overlap = intersectionArea(savedBounds, display.workArea);
    if (overlap.w >= MIN_VISIBLE_OVERLAP_W && overlap.h >= MIN_VISIBLE_OVERLAP_H) {
      const area = overlap.w * overlap.h;
      if (area > bestArea) {
        bestArea = area;
        bestDisplay = display;
      }
    }
  }

  if (bestDisplay) {
    const clamped = clampToWorkArea(savedBounds, bestDisplay);
    const shifted = clamped.x !== savedBounds.x || clamped.y !== savedBounds.y;
    return {
      bounds: clamped,
      recovered: shifted,
      ...(shifted ? { reason: "out_of_bounds" as const } : {}),
    };
  }

  return {
    bounds: computeAnchoredBounds(primary, options.placement, { width, height }),
    recovered: true,
    reason: savedBounds.displayId && !savedDisplayPresent ? "display_removed" : "out_of_bounds",
  };
}

/** 校验 Rust 端拖动结束上报的坐标，仅持久化钳位在真实可见工作区内的位置。 */
export function validateCommittedAssistantBounds(
  committed: { x: number; y: number; width: number; height: number },
  displays: readonly DesktopDisplayDescriptor[],
): DesktopAssistantWindowBounds {
  return clampAssistantBoundsToDisplays(
    {
      x: Math.round(committed.x),
      y: Math.round(committed.y),
      width: Math.max(160, Math.min(1_600, Math.round(committed.width))),
      height: Math.max(32, Math.min(1_200, Math.round(committed.height))),
    },
    displays,
    { placement: "floating" },
  ).bounds;
}
