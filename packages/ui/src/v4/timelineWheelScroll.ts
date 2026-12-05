import {
  isAtBottom,
  timelineWheelScrollIntent,
  type TimelineUserScrollIntent,
} from "@/v4/timelineScrollAnchor.js";
import { isScrollIntentConsumedByNestedTarget } from "@/v4/timelineScrollNestedTarget.js";

const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;

/** 低于该像素阈值的 DOM_DELTA_PIXEL 视为触控板精细滑动，保持原生 1:1 惯性透传。 */
const DISCRETE_WHEEL_MIN_PX = 48;

/** 高于该像素阈值的单次事件视为无级滚轮急甩或程序化大跳转，交由原生滚动处理。 */
const DISCRETE_WHEEL_MAX_PX = 360;

/** DOM_DELTA_LINE 换算为像素的保守行高基准。 */
const WHEEL_LINE_HEIGHT_PX = 32;

/**
 * 离散鼠标滚轮单格阻尼系数：Windows Electron 默认单格 100–120px 跳幅过大，
 * 按 0.55 收敛至约 55–66px（约两行正文），兼顾阅读精度与长对话浏览效率。
 */
const DISCRETE_WHEEL_DAMPING_RATIO = 0.55;

/** 短尾指数平滑时间常数（约 96ms 到达 95% 目标位，跟手不拖泥带水）。 */
const WHEEL_SMOOTH_TAU_MS = 32;
const WHEEL_SETTLE_EPSILON_PX = 0.75;
const WHEEL_MAX_ACCUMULATED_MIN_PX = 900;

export interface TimelineWheelDeltaInput {
  deltaY: number;
  deltaX: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * 计算离散鼠标滚轮在会话时间线上的阻尼位移；返回 null 表示交由浏览器原生处理。
 *
 * 根因：Windows Electron / Chromium 离散鼠标滚轮每拨一格约产生 100–200px 位移，
 * 在紧凑的折叠时间线里单格跳幅过大。
 * 修复依据：仅收敛离散鼠标滚轮（48–360px 像素格或 DOM_DELTA_LINE），完整保留
 * 精密触控板细粒度滑动、缩放快捷键、横向滚动与超大跳转的原生行为。
 */
export function resolveDampedTimelineWheelDelta(input: TimelineWheelDeltaInput): number | null {
  if (input.ctrlKey || input.metaKey || input.shiftKey) return null;
  if (!Number.isFinite(input.deltaY) || input.deltaY === 0) return null;
  if (Math.abs(input.deltaX) > Math.abs(input.deltaY)) return null;

  if (input.deltaMode === DOM_DELTA_PIXEL) {
    const absY = Math.abs(input.deltaY);
    if (absY < DISCRETE_WHEEL_MIN_PX || absY > DISCRETE_WHEEL_MAX_PX) return null;
    return Math.round(input.deltaY * DISCRETE_WHEEL_DAMPING_RATIO * 100) / 100;
  }

  if (input.deltaMode === DOM_DELTA_LINE) {
    const rawPx = input.deltaY * WHEEL_LINE_HEIGHT_PX;
    if (Math.abs(rawPx) > DISCRETE_WHEEL_MAX_PX) return null;
    return Math.round(rawPx * DISCRETE_WHEEL_DAMPING_RATIO * 100) / 100;
  }

  return null;
}

export interface TimelineScrollableElementLike {
  scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
}

/** 仅当容器沿目标方向仍有可滚余量时接管滚轮；已触顶/触底时交还原生边界语义。 */
export function canScrollElementInDirection(
  element: TimelineScrollableElementLike,
  deltaY: number,
): boolean {
  if (deltaY < 0) return element.scrollTop > 0.5;
  if (deltaY > 0) return element.scrollTop + element.clientHeight < element.scrollHeight - 0.5;
  return false;
}

interface WheelDampingScheduler {
  requestFrame: (cb: (nowMs: number) => void) => number;
  cancelFrame: (id: number) => void;
  now: () => number;
}

const DEFAULT_SCHEDULER: WheelDampingScheduler = {
  requestFrame: (cb) => window.requestAnimationFrame(cb),
  cancelFrame: (id) => window.cancelAnimationFrame(id),
  now: () => performance.now(),
};

/**
 * 单个 ConversationTimeline 实例私有的离散滚轮短尾平滑控制器。
 * 空闲态零 rAF、零 React 状态；反向拨轮立即清零旧余量，贴底/恢复/前插/拖拽时即时取消。
 */
export class TimelineWheelDampingController {
  private readonly scheduler: WheelDampingScheduler;
  private remainingPx = 0;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private target: TimelineScrollableElementLike | null = null;

  constructor(scheduler: WheelDampingScheduler = DEFAULT_SCHEDULER) {
    this.scheduler = scheduler;
  }

  apply(element: TimelineScrollableElementLike, deltaPx: number, reducedMotion: boolean): void {
    if (!Number.isFinite(deltaPx) || deltaPx === 0) return;
    if (reducedMotion) {
      this.cancel();
      const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
      element.scrollTop = Math.max(0, Math.min(maxScrollTop, element.scrollTop + deltaPx));
      return;
    }

    if (this.target !== element || Math.sign(deltaPx) !== Math.sign(this.remainingPx)) {
      this.remainingPx = deltaPx;
    } else {
      const maxRemaining = Math.max(element.clientHeight * 1.5, WHEEL_MAX_ACCUMULATED_MIN_PX);
      const next = this.remainingPx + deltaPx;
      this.remainingPx = Math.sign(next) * Math.min(Math.abs(next), maxRemaining);
    }
    this.target = element;

    if (this.rafId === null) {
      this.lastFrameMs = this.scheduler.now();
      this.rafId = this.scheduler.requestFrame(this.stepFrame);
    }
  }

  cancel(): void {
    if (this.rafId !== null) {
      this.scheduler.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.remainingPx = 0;
    this.target = null;
  }

  private readonly stepFrame = (nowMs: number): void => {
    this.rafId = null;
    const element = this.target;
    if (!element || Math.abs(this.remainingPx) < 0.01) {
      this.cancel();
      return;
    }

    const dt = Math.max(4, Math.min(34, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;
    const factor = 1 - Math.exp(-dt / WHEEL_SMOOTH_TAU_MS);
    const rawStep =
      Math.abs(this.remainingPx) <= WHEEL_SETTLE_EPSILON_PX
        ? this.remainingPx
        : this.remainingPx * factor;
    // 在 100% DPI 整数像素滚动容器中，单帧小于 1px 会被浏览器取整吞掉；保底推进 1px 防丢步。
    const step =
      Math.abs(this.remainingPx) >= 1 && Math.abs(rawStep) < 1
        ? Math.sign(this.remainingPx)
        : rawStep;

    const before = element.scrollTop;
    const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const nextTop = Math.max(0, Math.min(maxScrollTop, before + step));
    element.scrollTop = nextTop;

    const actualDelta = element.scrollTop - before;
    const hitEdge =
      (step < 0 && element.scrollTop <= 0.5) ||
      (step > 0 && element.scrollTop >= maxScrollTop - 0.5);
    if (Math.abs(actualDelta) < 0.25 || hitEdge) {
      this.cancel();
      return;
    }

    this.remainingPx -= step;
    if (Math.abs(this.remainingPx) <= 0.25) {
      this.cancel();
      return;
    }
    this.rafId = this.scheduler.requestFrame(this.stepFrame);
  };
}

/** 挂载非 passive 滚轮阻尼监听器：触控板、缩放、横滚、嵌套滚动容器和触边场景均自动放行。 */
export function attachTimelineWheelDamping(
  element: HTMLElement,
  controller: TimelineWheelDampingController,
  options: {
    isLocked: () => boolean;
    onIntent: (intent: TimelineUserScrollIntent, target: EventTarget | null) => void;
  },
): () => void {
  const handleNativeWheel = (event: WheelEvent) => {
    if (options.isLocked()) return;
    const dampedDelta = resolveDampedTimelineWheelDelta({
      deltaY: event.deltaY,
      deltaX: event.deltaX,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    });
    if (dampedDelta === null) return;
    const intent = timelineWheelScrollIntent(event.deltaY, event.deltaX);
    if (isScrollIntentConsumedByNestedTarget(element, event.target, intent)) return;
    if (!canScrollElementInDirection(element, dampedDelta)) return;
    event.preventDefault();
    options.onIntent(intent, event.target);
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    controller.apply(element, dampedDelta, reducedMotion);
  };
  element.addEventListener("wheel", handleNativeWheel, { passive: false });
  return () => {
    element.removeEventListener("wheel", handleNativeWheel);
    controller.cancel();
  };
}

const COMPOSER_MESSAGE_MASK_FADE_PX = 24;
const COMPOSER_MESSAGE_MASK_TRANSPARENT_HEIGHT_PX = 96;

/**
 * 计算消息层底部透明遮罩高度。
 * 根因：用量状态栏置于输入框上方（above）或存在排队面板时，底部 sticky dock 高度可达
 * 134–200px+，硬编码 96px 会导致离底滚动的正文从透明状态栏背后透出。
 * 修复依据：优先采用实测 dock 高度并与 96px 下限取较大值，缺省或未测量时安全回退 96px。
 */
export function resolveTimelineMessageMaskTransparentHeightPx(
  dockHeightPx?: number | null,
): number {
  if (typeof dockHeightPx === "number" && Number.isFinite(dockHeightPx) && dockHeightPx > 0) {
    return Math.max(COMPOSER_MESSAGE_MASK_TRANSPARENT_HEIGHT_PX, Math.ceil(dockHeightPx));
  }
  return COMPOSER_MESSAGE_MASK_TRANSPARENT_HEIGHT_PX;
}

/** 清空消息层命令式遮罩内联样式，防止分支切换或卸载时残留过期 mask。 */
export function clearTimelineMessageLayerMask(messageLayer: HTMLElement | null): void {
  if (!messageLayer) return;
  messageLayer.style.maskImage = "";
  messageLayer.style.webkitMaskImage = "";
  messageLayer.style.maskPosition = "";
  messageLayer.style.webkitMaskPosition = "";
  messageLayer.style.maskSize = "";
  messageLayer.style.webkitMaskSize = "";
}

/** 离底滚动时仅裁切消息层，避免正文从底部透明 dock 留白透出；贴底时取消遮罩。 */
export function syncTimelineMessageLayerMask(
  scrollElement: HTMLElement,
  messageLayer: HTMLElement | null,
  dockElement?: HTMLElement | null,
): void {
  if (!messageLayer) return;
  if (
    isAtBottom({
      scrollTop: scrollElement.scrollTop,
      viewportHeight: scrollElement.clientHeight,
      contentHeight: scrollElement.scrollHeight,
    })
  ) {
    messageLayer.style.maskImage = "none";
    messageLayer.style.webkitMaskImage = "none";
    messageLayer.style.maskPosition = "";
    messageLayer.style.webkitMaskPosition = "";
    messageLayer.style.maskSize = "";
    messageLayer.style.webkitMaskSize = "";
    return;
  }
  const viewportHeight = scrollElement.clientHeight;
  const transparentHeight = resolveTimelineMessageMaskTransparentHeightPx(
    dockElement?.getBoundingClientRect().height,
  );
  const transparentStart = Math.max(0, viewportHeight - transparentHeight);
  const opaqueEnd = Math.max(0, transparentStart - COMPOSER_MESSAGE_MASK_FADE_PX);
  const viewportTopInLayer = Math.max(0, scrollElement.scrollTop - messageLayer.offsetTop);
  const maskImage = `linear-gradient(to bottom, black 0, black ${opaqueEnd}px, transparent ${transparentStart}px, transparent 100%)`;
  messageLayer.style.maskImage = maskImage;
  messageLayer.style.webkitMaskImage = maskImage;
  messageLayer.style.maskPosition = `0 ${viewportTopInLayer}px`;
  messageLayer.style.webkitMaskPosition = `0 ${viewportTopInLayer}px`;
  messageLayer.style.maskSize = `100% ${viewportHeight}px`;
  messageLayer.style.webkitMaskSize = `100% ${viewportHeight}px`;
}

/**
 * 统一监听时间线滚动视口、消息层与底部 sticky composer dock 尺寸变化：
 * 任意尺寸变化均刷新消息层底部遮罩；仅当 dock 实际高度变化时回调 onDockHeightChange，
 * 供时间线加布局滚动保护并在贴底态维持锚点，避免状态栏/队列/输入区增减高度时引发跳动或误判用户滚动。
 */
export function observeTimelineMaskAndDockLayout(
  scrollElement: HTMLElement,
  messageLayer: HTMLElement | null,
  dockElement: HTMLElement | null,
  onDockHeightChange: () => void,
): () => void {
  const syncMask = () => syncTimelineMessageLayerMask(scrollElement, messageLayer, dockElement);
  syncMask();
  if (typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", syncMask);
    return () => {
      window.removeEventListener("resize", syncMask);
      clearTimelineMessageLayerMask(messageLayer);
    };
  }
  let observedDockHeight = dockElement
    ? Math.round(dockElement.getBoundingClientRect().height)
    : null;
  const observer = new ResizeObserver((entries) => {
    syncMask();
    if (!dockElement) return;
    const dockEntry = entries.find((entry) => entry.target === dockElement);
    if (!dockEntry) return;
    const boxHeight = dockEntry.borderBoxSize?.[0]?.blockSize;
    const nextHeight = Math.round(
      boxHeight !== undefined && Number.isFinite(boxHeight)
        ? boxHeight
        : dockElement.getBoundingClientRect().height,
    );
    if (nextHeight === observedDockHeight) return;
    observedDockHeight = nextHeight;
    onDockHeightChange();
  });
  observer.observe(scrollElement);
  if (messageLayer) observer.observe(messageLayer);
  if (dockElement) observer.observe(dockElement);
  return () => {
    observer.disconnect();
    // 根因：切草稿或换会话卸载消息层时若不清空内联 mask，旧样式会残留于复用或脱离节点。
    clearTimelineMessageLayerMask(messageLayer);
  };
}
