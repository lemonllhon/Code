import type { TimelineUserScrollIntent } from "@/v4/timelineScrollAnchor.js";

/** 键盘焦点位于输入控件内时，方向键/空格属于文本编辑而非时间线滚动。 */
export function isEditableScrollTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

/**
 * 判定本次滚动意图（wheel / touch / keyboard）是否应由时间线内部的嵌套滚动容器或
 * Portal 浮层消费，而不应被外层时间线抢占为解除跟随或 loadOlder。
 *
 * 根因：React 合成 capture 事件沿组件树穿过 Portal（如「时刻」菜单），也会捕获
 * 内部可独立纵向滚动的子容器（如多行输入 textarea、overscroll-contain 预览块）。
 * 修复依据：
 * 1. DOM 中不在时间线容器内的目标（Portal）一律忽略；
 * 2. 沿途存在可纵向滚动的子元素且声明 overscroll-contain/none，或仍可沿当前意图
 *    继续滚动时，由该子容器承接，时间线保持不动。
 */
export function isScrollIntentConsumedByNestedTarget(
  container: HTMLElement,
  target: EventTarget | null | undefined,
  intent: TimelineUserScrollIntent,
): boolean {
  if (intent === "none" || !(target instanceof Node)) return false;
  if (!container.contains(target)) return true;

  let current: Element | null = target instanceof Element ? target : target.parentElement;
  while (current && current !== container) {
    if (current instanceof HTMLElement && current.scrollHeight > current.clientHeight + 1) {
      const style = window.getComputedStyle(current);
      const overflowY = style.overflowY;
      if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
        const overscrollY = style.overscrollBehaviorY;
        if (overscrollY === "contain" || overscrollY === "none") return true;
        if (intent === "awayFromBottom" && current.scrollTop > 1) return true;
        if (
          intent === "towardBottom" &&
          current.scrollTop + current.clientHeight < current.scrollHeight - 1
        ) {
          return true;
        }
      }
    }
    current = current.parentElement;
  }
  return false;
}
