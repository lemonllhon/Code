import type { TimelineUserScrollIntent } from "./timelineScrollAnchor.js";

/**
 * 判断物理上移滚动是否应立刻解除底部跟随（物理脱粘）：
 * 除显式 `awayFromBottom` 意图外，原生滚动条拖拽或超过意图 TTL 后的惯性上滚
 * 往往带 `unknown` / `none` 意图；只要 `scrollTop` 相对上次观察值上移超过容差，
 * 就必须在 `isAtBottom(48px)` 之前立即解除跟随，防止流式输出将用户拉回底部。
 */
export function shouldUnstickFollowingOnUpwardScroll(
  input: {
    metrics: { scrollTop: number };
    previousScrollTop?: number;
    userScrollIntent?: TimelineUserScrollIntent;
  },
  epsilonPx: number,
): boolean {
  if (input.userScrollIntent === "awayFromBottom") return true;
  if (input.userScrollIntent === "towardBottom") return false;
  if (input.previousScrollTop === undefined) return false;
  return input.metrics.scrollTop < input.previousScrollTop - epsilonPx;
}
