// 虚拟滚动贴底收敛状态机（纯函数，无 DOM / React 依赖）。
//
// 根因：ConversationTimeline 使用文档流（paddingTop + 真实 DOM + paddingBottom）避免相邻轮次重叠，
// 在部分轮次尚未完成 ResizeObserver 测高（仍按 72px 估算）时，挂载区间切换会改变真实 scrollHeight；
// 若 scrollToBottom 写回的新 scrollTop 恰好反向跨过某个未测量轮次的边界，会形成
// 区间 A ↔ 区间 B 的周期震荡。若再叠加微任务补发 scroll + flushSync，会彻底饿死宏任务与 ResizeObserver。
//
// 修复依据：在同一未变化的内容/测量纪元内，每个 mountedRowsKey 至多允许触发一次程序化贴底；
// 回访已见区间立即停止继续贴底，让浏览器帧与 ResizeObserver 写入真实高度并开启新纪元后再最终收敛。

export interface StickToBottomEpoch {
  sessionKey: string;
  rows: readonly unknown[];
  rowCount: number;
  totalSize: number;
  headerSlotHeight: number;
  pendingGuideKey: string;
}

export interface StickToBottomConvergenceState {
  epoch: StickToBottomEpoch | null;
  seenMountedRowsKeys: Set<string>;
}

const SCROLL_OBSERVER_SYNC_EPSILON_PX = 1;

export function createStickToBottomConvergenceState(): StickToBottomConvergenceState {
  return {
    epoch: null,
    seenMountedRowsKeys: new Set<string>(),
  };
}

export function resetStickToBottomConvergence(state: StickToBottomConvergenceState): void {
  state.epoch = null;
  state.seenMountedRowsKeys.clear();
}

function isSameStickToBottomEpoch(
  previous: StickToBottomEpoch | null,
  next: StickToBottomEpoch,
): boolean {
  return (
    previous !== null &&
    previous.sessionKey === next.sessionKey &&
    previous.rows === next.rows &&
    previous.rowCount === next.rowCount &&
    previous.totalSize === next.totalSize &&
    previous.headerSlotHeight === next.headerSlotHeight &&
    previous.pendingGuideKey === next.pendingGuideKey
  );
}

/**
 * 裁决本次内容/窗口变化 commit 是否允许继续执行程序化贴底。
 * - 内容或测高总高变化开启新纪元，允许贴底并记录当前挂载区间；
 * - 同一纪元内首次见到某挂载区间允许贴底（覆盖长回答首次换入窗口场景）；
 * - 同一纪元内重复回访已处理区间说明虚拟窗口正在未测量边界震荡，立即阻断并交还帧与 ResizeObserver。
 */
export function shouldAllowMountedRowsStickToBottom(
  state: StickToBottomConvergenceState,
  epoch: StickToBottomEpoch,
  mountedRowsKey: string,
): boolean {
  if (!isSameStickToBottomEpoch(state.epoch, epoch)) {
    state.epoch = epoch;
    state.seenMountedRowsKeys.clear();
    state.seenMountedRowsKeys.add(mountedRowsKey);
    return true;
  }
  if (state.seenMountedRowsKeys.has(mountedRowsKey)) {
    return false;
  }
  state.seenMountedRowsKeys.add(mountedRowsKey);
  return true;
}

/**
 * 仅当 virtualizer 记录的 scrollOffset 与容器真实 scrollTop 存在有效偏差时才补发只读 scroll 事件，
 * 避免对已同步的滚动位置重复派发合成事件。
 */
export function shouldDispatchScrollObserverSync(
  recordedOffset: number | null,
  actualScrollTop: number,
): boolean {
  if (!Number.isFinite(actualScrollTop)) return false;
  if (recordedOffset === null || !Number.isFinite(recordedOffset)) return true;
  return Math.abs(recordedOffset - actualScrollTop) >= SCROLL_OBSERVER_SYNC_EPSILON_PX;
}

/**
 * 判定本次 scroll 回调是否属于程序化写入/观察者同步通知。
 * 原因：markProgrammaticScroll 与 notifyScrollObserversAfterCommit 同帧注册的 rAF 按 FIFO 执行，
 * 前者会先清掉 programmaticScrollFrameRef，若仅看该 ref 会把后者派发的合成 scroll 误判为 user；
 * 修复依据：派发合成观察者通知期间启用同步标志，且仍要求真实 scrollTop 与程序化落点偏差小于 1px，
 * 确保同帧真实用户滚动始终优先归类为 user。
 */
export function isProgrammaticTimelineScroll(options: {
  hasProgrammaticFrame: boolean;
  dispatchingObserverSync: boolean;
  actualScrollTop: number;
  lastObservedScrollTop: number;
}): boolean {
  if (!options.hasProgrammaticFrame && !options.dispatchingObserverSync) {
    return false;
  }
  return (
    Math.abs(options.actualScrollTop - options.lastObservedScrollTop) <
    SCROLL_OBSERVER_SYNC_EPSILON_PX
  );
}
