/**
 * 会话切换与新建任务时的时间线 DOM / 虚拟列表 / 分享块隔离规则（纯函数，无 React 依赖）。
 *
 * 根因：
 * 1. ConversationTimeline 空态与消息层以及各自首层子 div 过去无 key，切草稿或跨会话切换时
 *    React 原地复用同一 DOM 节点，且虚拟项 key 未包含 sessionKey，易在 fork/切换当帧发生
 *    DOM 残留与测高串号。
 * 2. React 19 先执行 ref(null) 再执行 removeChild，@tanstack/virtual-core 的 measureElement(null)
 *    在 isConnected 仍为 true 时跳过清理，导致已卸载 turn DOM 滞留于 elementsCache/ResizeObserver。
 * 3. SessionPane 的 importedShare 仅在 passive useEffect 清空，切换任务或新建任务首帧会泄漏旧分享块。
 */

export interface TimelineRegionKeys {
  readonly emptyRegionKey: string;
  readonly messageLayerKey: string;
  readonly virtualHistoryKey: string;
}

/** 为空态区域、消息层与虚拟历史列生成按分支与 sessionKey 隔离的稳定 React key。 */
export function resolveTimelineRegionKeys(sessionKey: string): TimelineRegionKeys {
  return {
    emptyRegionKey: `empty-region:${sessionKey}`,
    messageLayerKey: `message-layer:${sessionKey}`,
    virtualHistoryKey: `virtual-history:${sessionKey}`,
  };
}

/** 为虚拟列表项生成含 sessionKey 前缀的隔离键，防止 fork 或合成用例跨会话撞键。 */
export function buildTimelineVirtualItemKey(sessionKey: string, unitKey: string | number): string {
  return `${sessionKey}:${String(unitKey)}`;
}

/**
 * 通知 virtualizer 清理已从文档脱离（!isConnected）的测量元素与 ResizeObserver 观察。
 * 必须在 React commit 完成 removeChild 之后（如 useLayoutEffect）调用。
 */
export function pruneDisconnectedVirtualizerElements(virtualizer: {
  measureElement: (node: Element | null) => void;
}): void {
  virtualizer.measureElement(null);
}

/** tanstack 竖向测高：优先 ResizeObserver borderBoxSize，避免同步回流。 */
export function measureTimelineRowHeight(
  element: Element,
  entry: ResizeObserverEntry | undefined,
): number {
  const boxSize = entry?.borderBoxSize?.[0];
  if (boxSize) {
    return Math.round(boxSize.blockSize);
  }
  return Math.round(element.getBoundingClientRect().height);
}

export interface SessionScopedHeaderSlotMetrics {
  readonly sessionKey: string;
  readonly height: number;
}

/** 按 sessionKey 隔离 headerSlot 实测高度，并在差异小于 0.5px 时保持原引用避免无效重渲染。 */
export function nextSessionScopedHeaderSlotMetrics(
  current: SessionScopedHeaderSlotMetrics,
  sessionKey: string,
  height: number,
): SessionScopedHeaderSlotMetrics {
  return current.sessionKey === sessionKey && Math.abs(current.height - height) < 0.5
    ? current
    : { sessionKey, height };
}

/** 观察 headerSlot 高度变化；元素不存在时同步回 0，避免跨会话沿用旧高度。 */
export function observeTimelineHeaderSlotHeight(
  element: HTMLElement | null,
  onHeight: (height: number) => void,
): (() => void) | undefined {
  if (!element) {
    onHeight(0);
    return undefined;
  }
  const sync = () => onHeight(element.getBoundingClientRect().height);
  sync();
  if (typeof ResizeObserver === "undefined") return undefined;
  const observer = new ResizeObserver(sync);
  observer.observe(element);
  return () => observer.disconnect();
}

/**
 * 门控当前会话应渲染的导入分享副本：草稿态、无预期 contextId 或 contextId 不匹配时立即返回 null，
 * 避免切换任务/新建任务当帧（passive useEffect 清零之前）泄漏上一会话的只读分享块。
 */
export function resolveMatchedImportedShare<
  TShare extends {
    readonly contextId: string;
    readonly rows: readonly unknown[];
    readonly unsupportedRowCount: number;
  },
>(input: {
  isDraft: boolean;
  expectedContextId: string | null;
  importedShare: TShare | null;
}): TShare | null {
  if (input.isDraft || !input.expectedContextId || !input.importedShare) {
    return null;
  }
  if (input.importedShare.contextId !== input.expectedContextId) {
    return null;
  }
  if (input.importedShare.rows.length === 0 && input.importedShare.unsupportedRowCount === 0) {
    return null;
  }
  return input.importedShare;
}

export interface HeldSessionPresentation<
  TSnapshot,
  TGitSummary = unknown,
  TChangeSummary = unknown,
> {
  readonly sessionId: string;
  readonly workspaceKey: string;
  readonly remoteSessionId?: string | null;
  readonly readOnly: boolean;
  readonly snapshot: TSnapshot;
  readonly gitSummary?: TGitSummary;
  readonly gitDirtyFileCount?: number;
  readonly gitWorktreeChangeSummary?: TChangeSummary;
}

export interface SessionSwitchPresentation<
  TSnapshot,
  TGitSummary = unknown,
  TChangeSummary = unknown,
> {
  readonly displaySessionId: string | null;
  readonly displaySnapshot: TSnapshot | null;
  readonly isSwitching: boolean;
  readonly held: HeldSessionPresentation<TSnapshot, TGitSummary, TChangeSummary> | null;
}

/**
 * 原因：冷切会话等待首份快照期间若立即把 timelineSnapshot 置空，ConversationTimeline
 * 会卸载消息层并闪出纯空白画布，StatusPanel 也会失去 Git 摘要塌缩成「角色 · 自动分工」。
 * 修复依据：仅在同 workspaceKey / remoteSessionId / readOnly 下从真实会话切向另一真实会话、
 * 且无订阅错误时，原子保留上一已就绪展示组合并标记 isSwitching=true；切草稿/跨工作区/出错立即清空。
 */
export function resolveSessionSwitchPresentation<
  TSnapshot,
  TGitSummary = unknown,
  TChangeSummary = unknown,
>(input: {
  sessionId: string | null;
  workspaceKey: string;
  remoteSessionId?: string | null;
  readOnly: boolean;
  liveSnapshot: TSnapshot | null;
  hasNotice: boolean;
  previousHeld: HeldSessionPresentation<TSnapshot, TGitSummary, TChangeSummary> | null;
}): SessionSwitchPresentation<TSnapshot, TGitSummary, TChangeSummary> {
  if (input.sessionId === null || input.hasNotice) {
    return {
      displaySessionId: input.sessionId,
      displaySnapshot: null,
      isSwitching: false,
      held: null,
    };
  }
  if (input.liveSnapshot !== null) {
    return {
      displaySessionId: input.sessionId,
      displaySnapshot: input.liveSnapshot,
      isSwitching: false,
      held: null,
    };
  }
  const previous = input.previousHeld;
  const canHoldPrevious =
    previous !== null &&
    previous.workspaceKey === input.workspaceKey &&
    (previous.remoteSessionId ?? null) === (input.remoteSessionId ?? null) &&
    previous.readOnly === input.readOnly &&
    previous.sessionId !== input.sessionId;
  if (canHoldPrevious) {
    return {
      displaySessionId: previous.sessionId,
      displaySnapshot: previous.snapshot,
      isSwitching: true,
      held: previous,
    };
  }
  return {
    displaySessionId: input.sessionId,
    displaySnapshot: null,
    isSwitching: false,
    held: null,
  };
}

export const SESSION_SWITCH_STAGGER_STEP_MS = 35;
export const SESSION_SWITCH_STAGGER_MAX_DELAY_MS = 210;

/** 为会话切换首帧可见的渲染单元生成递增延迟（ms），封顶 210ms 避免长列表拖沓。 */
export function resolveSessionSwitchStaggerDelays(
  visibleUnitKeys: readonly string[],
  liveUnitKey?: string | null,
): Map<string, number> {
  const delays = new Map<string, number>();
  let order = 0;
  for (const key of visibleUnitKeys) {
    if (delays.has(key)) continue;
    delays.set(
      key,
      Math.min(order * SESSION_SWITCH_STAGGER_STEP_MS, SESSION_SWITCH_STAGGER_MAX_DELAY_MS),
    );
    order += 1;
  }
  if (liveUnitKey && !delays.has(liveUnitKey)) {
    delays.set(
      liveUnitKey,
      Math.min(order * SESSION_SWITCH_STAGGER_STEP_MS, SESSION_SWITCH_STAGGER_MAX_DELAY_MS),
    );
  }
  return delays;
}
