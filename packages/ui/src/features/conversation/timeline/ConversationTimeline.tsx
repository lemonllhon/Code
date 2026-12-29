/* oxlint-disable max-lines -- ConversationTimeline 集中承载虚拟滚动、滚动锚定、loadOlder 与 find 高亮协调；拆散会让同一滚动状态跨文件传递。 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { extractMarkdownArtifactImageRefs, TID_V4_TIMELINE } from "@lcode/shared";
import type {
  ApiRetryState,
  AttachmentRef,
  CommandAck,
  ConversationRow,
  ConversationRowTarget,
  QueueItem,
  SessionPhase,
} from "@lcode/shared/lcode-protocol-v4";
import { cn } from "@/shared/lib/utils.js";
import { useWindowVisualActive } from "@/shared/hooks/useForegroundNow.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { ConversationBackToBottomButton } from "./ConversationBackToBottomButton.js";
import { ConversationTurnGroup } from "./ConversationTurnGroup.js";
import { ConversationPendingGuideList } from "./ConversationPendingGuideList.js";
import type { AssistantFeedbackHandler } from "./ConversationRowView.js";
import { ConversationTurnNavigator } from "./ConversationTurnNavigator.js";
import { syncConversationShareSelectionPanelLayout } from "@/features/conversation/share/conversationShareSelectionPanelLayout.js";
import type { ConversationRowRenderContext } from "./conversationRowContext.js";
import type { ConversationWorkMoment } from "./conversationWorkMoments.js";
import { GeneratedImagePlaceholder } from "@/features/conversation/markdown-elements/generated-image-placeholder.js";
import { splitConversationTimelineLiveTail } from "./conversationTimelineLiveTail.js";
import {
  getConversationContentWidthClassName,
  getConversationStatusPanelOffsetClassName,
} from "./conversationLayout.js";
import {
  buildConversationTurnRenderUnits,
  type ConversationTurnRenderUnit,
} from "./conversationTurnRenderUnits.js";
import { ConversationTurnRenderUnitCache } from "./conversationTurnRenderUnitCache.js";
import {
  buildConversationTurnNavigatorVirtualItems,
  resolveConversationTurnNavigatorActiveQueryRowId,
  type ConversationTurnNavigatorQueryPosition,
  type ConversationTurnNavigatorVirtualItem,
} from "./conversationTurnNavigatorHelpers.js";
import {
  DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
  TimelineRowHeightCache,
} from "./timelineRowHeightCache.js";
import {
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
  type ChatSessionScrollMemoryState,
} from "@/features/conversation/model/chatSessionScrollMemory.js";
import type {
  ChatSearchResultHighlightRequest,
  ConversationFindMatchState,
} from "./legacyChatViewTypes.js";
import {
  anchorActionAfterContentChange,
  canReleasePendingScrollMemoryRestore,
  historyPrefetchTriggerPx,
  initialFollowing,
  prependScrollAdjustment,
  prependVirtualAnchorAdjustment,
  reconcileFollowingForContentAnchor,
  resolveFollowingAfterScroll,
  resolvePendingScrollMemoryRestoreWait,
  resolveUserScrollIntentAction,
  shouldAdjustVirtualizerForItemSizeChange,
  shouldShowBackToBottom,
  shouldTriggerLoadOlder,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
  type PendingScrollMemoryRestore,
  type PrependVirtualAnchor,
  type TimelineUserScrollIntent,
} from "./timelineScrollAnchor.js";
import {
  ConversationScrollMemoryScopeCapture,
  type ConversationScrollMemoryScopeSnapshot,
} from "./ConversationScrollMemoryScopeCapture.js";
import {
  createStickToBottomConvergenceState,
  isProgrammaticTimelineScroll,
  resetStickToBottomConvergence,
  shouldAllowMountedRowsStickToBottom,
  shouldDispatchScrollObserverSync,
  type StickToBottomEpoch,
} from "./timelineScrollConvergence.js";
import {
  isEditableScrollTarget,
  isScrollIntentConsumedByNestedTarget,
} from "./timelineScrollNestedTarget.js";
import {
  attachTimelineWheelDamping,
  observeTimelineMaskAndDockLayout,
  syncTimelineMessageLayerMask,
  TimelineWheelDampingController,
} from "./timelineWheelScroll.js";
import { useConversationTimelineFind } from "./useConversationTimelineFind.js";
import { ConversationSelectionTooltip } from "./ConversationSelectionTooltip.js";
import {
  buildTimelineVirtualItemKey,
  measureTimelineRowHeight,
  nextSessionScopedHeaderSlotMetrics,
  observeTimelineHeaderSlotHeight,
  pruneDisconnectedVirtualizerElements,
  resolveTimelineRegionKeys,
} from "./conversationTimelineIsolation.js";
import { useSessionSwitchEnterAnimation } from "./useSessionSwitchEnterAnimation.js";
import type { ConversationSelectionReference } from "@/features/conversation/model/conversationSelectionReference.js";

// memo 组件参数中的 `pendingGuides = []` 会在每次调用时创建新引用，
// 让未传该属性的渲染绕过稳定引用边界；共享只读空数组可保持默认值恒定。
const EMPTY_PENDING_GUIDES: readonly QueueItem[] = [];

const ROW_OVERSCAN = 8;
const RUNNING_WORK_DURATION_TICK_MS = 1000;
const USER_SCROLL_INTENT_TTL_MS = 1200;
const LAYOUT_SCROLL_GUARD_MS = 250;
const CONTENT_WIDTH_RESIZE_SETTLE_MS = 120;

function getUnitHeightCacheKey(unit: ConversationTurnRenderUnit | undefined): string | undefined {
  return unit?.key;
}

interface ConversationTimelineProps {
  rows: readonly ConversationRow[];
  /** CLI 权威 queue 中等待 model-step 注入的 guide；只改变 renderer 落位。 */
  pendingGuides?: readonly QueueItem[];
  /** runtime memory 状态，只交给当前 live turn，不进入历史虚拟列表。 */
  apiRetry?: ApiRetryState | null;
  /** 投影全序行数（rows.totalCount；窗口截断后大于 rows.length，仅用于滚动条估计/诊断）。 */
  totalCount: number;
  /**
   * 会话身份键（sessionId ?? "draft"）。切换时重置滚动锚定与测高缓存——
   * rowId 在不同 session 间会重复，测高缓存禁止跨会话串号。
   */
  sessionKey: string;
  /** renderer-local 滚动记忆 key；draft 为 null，不参与保存或恢复。 */
  scrollMemoryKey?: string | null;
  /** 行渲染上下文（theme/codePreviewSettings/workspacePath）；宿主保证引用稳定。 */
  rowContext: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  onFeedbackChange?: AssistantFeedbackHandler;
  onEdit?: (
    target: ConversationRowTarget,
    newText: string,
    attachments?: readonly AttachmentRef[],
    workspaceMode?: "preserve" | "rewind",
  ) => Promise<CommandAck | boolean | void> | CommandAck | boolean | void;
  /** 还有更早历史可拉（窗口首行 > 全序首行）。 */
  canLoadOlder?: boolean;
  /** loadOlder 在途，抑制重复触发。 */
  loadingOlder?: boolean;
  /** 拉取更早一窗历史（接近顶部时自动预取）。 */
  onLoadOlder?: () => Promise<void> | void;
  /** 与旧 ChatView 对齐：composer dock 属于同一个滚动视口，sticky 到滚动容器底部。 */
  bottomDock?: ReactNode;
  /** 分享选择面板所在的共享父容器；用于把 dock 的真实位置写入同一坐标系。 */
  selectionPanelLayoutContainerRef?: { current: HTMLElement | null };
  /**
   * 锁定背景滚动。
   *
   * 分享选择面板只用 scrim 隔离了正文指针事件，滚动容器仍是 overflow-y-auto，
   * 原生滚动条拖拽和键盘 PageUp/Down 仍能改变 scrollTop，勾选目标会在面板下方漂走。
   */
  backgroundScrollLocked?: boolean;
  /** rows 为空时的可选内容；正式空 session 传空，草稿态传问候语。 */
  emptyState?: ReactNode;
  /**
   * 滚动容器内、消息层之上的常驻内容（分享导入的只读块 + 分割线）。
   *
   * 必须在容器内而不是做成固定横幅，才能与实时对话一起滚动；rows 为空时也要渲染，
   * 所以它落在 emptyState 分支之外。
   */
  headerSlot?: ReactNode;
  /** 会话创建详情只插在已加载到起点的第一条真实用户输入之后。 */
  initialUserInputSlot?: ReactNode;
  /** 草稿态让欢迎区居中、同一个 bottomDock 贴底，不重挂 composer；保留既有属性名。 */
  centerEmptyStateWithDock?: boolean;
  /** 窄屏/粗指针视口使用紧凑水平留白。 */
  compactEmptyStateWithDock?: boolean;
  /** 右侧状态面板对消息列的布局模式；auto 由 conversation container query 裁决。 */
  summaryPanelLayout?: "none" | "auto" | "inline";
  conversationFindQuery?: string;
  conversationFindActiveIndex?: number;
  conversationFindNavigationRequestId?: number;
  onConversationFindMatchStateChange?: (state: ConversationFindMatchState) => void;
  searchResultHighlightRequest?: ChatSearchResultHighlightRequest | null;
  onSearchResultHighlightDone?: (requestId: number) => void;
  sessionPhase?: SessionPhase;
  imageGenerationPending?: boolean;
  /** 宿主可调用的一次性“滚动到底部”动作；不持有 conversation 或跨 renderer 状态。 */
  scrollToBottomActionRef?: { current: (() => void) | null };
  /** 宿主可调用的一次性 query 定位动作；不改变分享面板 view。 */
  scrollToQueryActionRef?: {
    current: ((target: { unitIndex: number; rowId: number }) => void) | null;
  };
  selectionActions?: {
    enabled: boolean;
    sideActionDisabled?: boolean;
    onAddToCurrentTask: (reference: ConversationSelectionReference) => void;
    onAskInSideChat: (reference: ConversationSelectionReference) => void;
  };
  /** 分享选择阶段的本轮勾选状态；仅桌面分享时间线传入。 */
  shareSelection?: {
    eligibleRowIds: ReadonlySet<number>;
    selectedRowIds: ReadonlySet<number>;
    onToggle: (rowId: number) => void;
  };
  /** 分享选择流程存在时，左侧 rail 由分享面板或 reopen 按钮独占。 */
  hideTurnNavigator?: boolean;
  /** 仅在跟随底部状态切换时通知宿主，用于窗口头部回收判定。 */
  onFollowingChange?: (following: boolean) => void;
  switching?: boolean;
}

/**
 * 虚拟滚动 timeline：动态测高（ResizeObserver 驱动 remeasure）+ 底部锚定 +
 * 「回到底部」。滚动位置/跟随态/测高缓存全部为组件实例状态——多 pane（同会话或
 * 异会话）各自独立，互不干扰；数据订阅共享经 sessionDataLayer lease 处理。
 *
 * React 性能：rows 高频变化（流式 delta），滚动相关回调全部经 ref 读取最新值，
 * 保持稳定引用；跟随态存 ref（每帧变化不触发渲染），仅「回到底部」可见性走 state。
 */
function ConversationTimelineImpl({
  rows,
  pendingGuides = EMPTY_PENDING_GUIDES,
  apiRetry = null,
  totalCount,
  sessionKey,
  scrollMemoryKey = null,
  rowContext,
  onFork,
  onRetry,
  onFeedbackChange,
  onEdit,
  canLoadOlder = false,
  loadingOlder = false,
  onLoadOlder,
  bottomDock,
  selectionPanelLayoutContainerRef,
  backgroundScrollLocked = false,
  emptyState,
  headerSlot,
  initialUserInputSlot,
  centerEmptyStateWithDock = false,
  compactEmptyStateWithDock = false,
  summaryPanelLayout = "none",
  conversationFindQuery = "",
  conversationFindActiveIndex = -1,
  conversationFindNavigationRequestId = 0,
  onConversationFindMatchStateChange,
  searchResultHighlightRequest,
  onSearchResultHighlightDone,
  sessionPhase,
  imageGenerationPending = false,
  scrollToBottomActionRef,
  scrollToQueryActionRef,
  selectionActions,
  shareSelection,
  hideTurnNavigator = false,
  onFollowingChange,
  switching = false,
}: ConversationTimelineProps) {
  const { intl } = useLCodeIntl();
  // 原因：虚拟窗口常从最近消息开始；不能把准备详情放到任意窗口的第一条续发下面。
  const initialUserInputRowId = canLoadOlder
    ? undefined
    : rows.find((row) => row.kind === "userInput" && row.origin === "realUser")?.rowId;
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerSlotRef = useRef<HTMLDivElement>(null);
  // headerSlot 高度参与虚拟窗口换算（scrollMargin），必须随内容与宽度变化实时跟进，
  // 否则只读块加载完成或窗口变宽换行后，虚拟行会整体错位。
  //
  // 依赖必须是「有没有 slot」而不是 headerSlot 本身：后者是 ReactNode，宿主传的是内联 JSX，
  // 每次渲染都是新对象，会让 ResizeObserver 在流式输出期间每帧重建。
  const hasHeaderSlot = Boolean(headerSlot);
  const [headerSlotMetrics, setHeaderSlotMetrics] = useState({ sessionKey, height: 0 });
  const headerSlotHeight =
    hasHeaderSlot && headerSlotMetrics.sessionKey === sessionKey ? headerSlotMetrics.height : 0;
  useEffect(
    () =>
      observeTimelineHeaderSlotHeight(headerSlotRef.current, (next) =>
        setHeaderSlotMetrics((cur) => nextSessionScopedHeaderSlotMetrics(cur, sessionKey, next)),
      ),
    [hasHeaderSlot, sessionKey],
  );
  // 仅用于活跃轮次的 1Hz「工作中 N 秒」文本计时：最小化/隐藏或无运行轮次时彻底停表，
  // 窗口失焦但仍可见（如分屏/副屏旁观）时继续读秒，避免整屏静止；无限 CSS 动画仍由 styles.css 失焦暂停。
  const isWindowActive = useWindowVisualActive({ pauseOnBlur: false });
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  const renderUnitCache = useMemo(
    () => new ConversationTurnRenderUnitCache(sessionKey),
    [sessionKey],
  );
  const renderUnits = useMemo(
    () =>
      buildConversationTurnRenderUnits(rows, {
        nowMs: liveNowMs,
        sessionPhase,
        cache: renderUnitCache,
      }),
    [liveNowMs, renderUnitCache, rows, sessionPhase],
  );
  const { virtualizedUnits, liveUnit, liveUnitIndex } = useMemo(
    () => splitConversationTimelineLiveTail(renderUnits),
    [renderUnits],
  );
  const hasRunningUnit = useMemo(() => renderUnits.some((unit) => unit.isRunning), [renderUnits]);
  const turnNavigatorQueryRowIds = useMemo(
    () =>
      new Set(
        renderUnits.flatMap((unit) =>
          unit.visibleUserInputs.filter((row) => row.origin === "realUser").map((row) => row.rowId),
        ),
      ),
    [renderUnits],
  );
  const turnNavigatorQueryRowIdsRef = useRef(turnNavigatorQueryRowIds);
  turnNavigatorQueryRowIdsRef.current = turnNavigatorQueryRowIds;
  const isEmptyRegion = renderUnits.length === 0 && !hasHeaderSlot;
  const regionKeys = resolveTimelineRegionKeys(sessionKey);
  const centeredEmptyLayout = centerEmptyStateWithDock && renderUnits.length === 0;
  // 高频值经 ref 供稳定回调读取（不进依赖数组）。
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const unitsRef = useRef(renderUnits);
  unitsRef.current = renderUnits;
  const virtualizedUnitsRef = useRef(virtualizedUnits);
  virtualizedUnitsRef.current = virtualizedUnits;
  const liveTailRef = useRef<HTMLDivElement>(null);
  const messageLayerRef = useRef<HTMLDivElement>(null);
  const virtualHistoryRef = useRef<HTMLDivElement>(null);
  const stableContentWidthRef = useRef<number | null>(null);
  const contentWidthResizeActiveRef = useRef(false);
  const contentWidthResizeSettleTimerRef = useRef<number | null>(null);
  const wheelDampingRef = useRef<TimelineWheelDampingController | null>(null);
  if (wheelDampingRef.current === null) {
    wheelDampingRef.current = new TimelineWheelDampingController();
  }
  const isContentWidthChanging = useCallback(() => {
    const currentContentWidth = virtualHistoryRef.current?.clientWidth ?? null;
    const stableContentWidth = stableContentWidthRef.current;
    return (
      contentWidthResizeActiveRef.current ||
      (currentContentWidth !== null &&
        stableContentWidth !== null &&
        currentContentWidth !== stableContentWidth)
    );
  }, []);
  // loadOlder 相关值经 ref 读取，保持 handleScroll 稳定引用。
  const loadOlderRef = useRef({ canLoadOlder, loadingOlder, onLoadOlder });
  loadOlderRef.current = { canLoadOlder, loadingOlder, onLoadOlder };
  // 根因：单次大滚轮或 wheel/scroll 同帧连续事件会在 React 提交父组件 loadingOlder=true 前
  // 再次进入预取分支，导致单飞契约被同帧并发击穿；同步锁住本次调用直至 Promise 结束或切会话。
  const loadOlderInFlightRef = useRef(false);
  const loadOlderFlightTokenRef = useRef(0);
  const triggerLoadOlder = useCallback(() => {
    const {
      canLoadOlder: canLoad,
      loadingOlder: loading,
      onLoadOlder: load,
    } = loadOlderRef.current;
    if (!canLoad || loading || loadOlderInFlightRef.current || !load) return;
    loadOlderInFlightRef.current = true;
    const token = loadOlderFlightTokenRef.current + 1;
    loadOlderFlightTokenRef.current = token;
    try {
      const pending = load();
      void Promise.resolve(pending).finally(() => {
        if (loadOlderFlightTokenRef.current === token) {
          loadOlderInFlightRef.current = false;
        }
      });
    } catch (error) {
      if (loadOlderFlightTokenRef.current === token) {
        loadOlderInFlightRef.current = false;
      }
      throw error;
    }
  }, []);
  const backgroundScrollLockedRef = useRef(backgroundScrollLocked);
  backgroundScrollLockedRef.current = backgroundScrollLocked;
  const followingRef = useRef(initialFollowing());
  const programmaticScrollFrameRef = useRef<number | null>(null);
  const scrollObserverSyncFrameRef = useRef<number | null>(null);
  const dispatchingObserverSyncScrollRef = useRef(false);
  const stickToBottomConvergenceRef = useRef(createStickToBottomConvergenceState());
  const userScrollIntentRef = useRef<{
    intent: TimelineUserScrollIntent;
    observedAt: number;
  }>({ intent: "none", observedAt: 0 });
  const touchClientYRef = useRef<number | null>(null);
  const scrollbarPointerIdRef = useRef<number | null>(null);
  const layoutScrollGuardUntilRef = useRef(0);
  const userAdjustedScrollSinceRestoreRef = useRef(false);
  const suppressVirtualizerAdjustmentDuringRestoreRef = useRef(false);
  const latestScrollMemoryStateRef = useRef<{
    key: string;
    state: ChatSessionScrollMemoryState;
  } | null>(null);
  const pendingDetachedScrollRestoreRef = useRef<PendingScrollMemoryRestore | null>(null);
  // 组件「已账目」的 scrollTop——scroll 事件读取值或组件自身
  // 程序化写入（贴底/prepend 平移）后的回读值。贴底 effect 拿它对账未观察滚动
  // （滚动已发生、scroll 事件未派发），防止过期 following=true 把用户/测试的上滚拽回底部。
  const lastObservedScrollTopRef = useRef(0);
  // prepend 锚定基线（上一 commit 的首行/总高度），见下方对账效应。
  const prependAnchorRef = useRef<{
    firstRowId: number | null;
    totalSize: number;
  }>({ firstRowId: null, totalSize: 0 });
  const pendingPrependVirtualAnchorRef = useRef<PrependVirtualAnchor | null>(null);
  // 原因：跨会话切换当帧（useLayoutEffect 之前）若仍读旧测高缓存，fork 等共享 turnId 会首帧串高。
  const heightCache = useMemo(() => new TimelineRowHeightCache(), [sessionKey]);
  const heightCacheRef = useRef<TimelineRowHeightCache | null>(heightCache);
  heightCacheRef.current = heightCache;
  const [backToBottomVisible, setBackToBottomVisible] = useState(false);
  const [turnNavigatorViewport, setTurnNavigatorViewport] = useState({
    scrollOffsetPx: 0,
    viewportHeightPx: 0,
    activeQueryRowId: undefined as number | undefined,
  });
  const turnNavigatorJumpFrameRef = useRef<number | null>(null);
  const timelineRootRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const shareSelectionPanelLayoutRef = useRef<{
    centerYPx: number;
    maxHeightPx: number;
  } | null>(null);
  // 会话切换动画与布局过渡由 useSessionSwitchEnterAnimation 统一协调。
  const summaryPanelInlineOffsetClassName =
    getConversationStatusPanelOffsetClassName(summaryPanelLayout);
  const contentWidthClassName = getConversationContentWidthClassName({
    centeredEmptyLayout,
    statusPanelLayout: summaryPanelLayout,
  });

  const syncShareSelectionPanelLayout = useCallback(() => {
    if (!backgroundScrollLocked) return;
    const container = selectionPanelLayoutContainerRef?.current;
    const dock = composerDockRef.current;
    if (!container || !dock) return;

    // 选择面板是 SessionPane 的兄弟节点，不能把 CSS 变量写在 Timeline
    // 自身，否则面板拿不到 dock 的真实边界；统一写入共享父容器供两者使用。
    const layout = syncConversationShareSelectionPanelLayout(container, dock);
    const previous = shareSelectionPanelLayoutRef.current;
    if (previous?.centerYPx === layout.centerYPx && previous.maxHeightPx === layout.maxHeightPx) {
      return;
    }
    shareSelectionPanelLayoutRef.current = layout;
  }, [backgroundScrollLocked, selectionPanelLayoutContainerRef]);

  useLayoutEffect(() => {
    if (!backgroundScrollLocked) return;
    const container = selectionPanelLayoutContainerRef?.current;
    const dock = composerDockRef.current;
    if (!container || !dock) return;

    syncShareSelectionPanelLayout();
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(syncShareSelectionPanelLayout);
      resizeObserver.observe(container);
      resizeObserver.observe(timelineRootRef.current ?? container);
      if (scrollRef.current) resizeObserver.observe(scrollRef.current);
      resizeObserver.observe(dock);
    }

    // ResizeObserver 在部分 Electron flex 布局中可能晚于窗口尺寸变化回调，
    // 因此窗口 resize 也始终触发一次几何同步，保证面板随窗口放大/缩小。
    window.addEventListener("resize", syncShareSelectionPanelLayout);
    return () => {
      window.removeEventListener("resize", syncShareSelectionPanelLayout);
      resizeObserver?.disconnect();
    };
  }, [backgroundScrollLocked, selectionPanelLayoutContainerRef, syncShareSelectionPanelLayout]);

  useEffect(() => {
    if (!hasRunningUnit || !isWindowActive) {
      return;
    }

    // 运行中的 assistant work 状态文案要显示“工作中 N 秒”并随时间推进；
    // 窗口最小化/隐藏或无运行轮次时暂停秒表，恢复可见瞬间立刻同步最新时间；
    // 完成态耗时由协议事实固定，builder 会拒绝把这个 UI 时钟用于已结束轮次。
    setLiveNowMs(Date.now());
    const timer = window.setInterval(() => {
      setLiveNowMs(Date.now());
    }, RUNNING_WORK_DURATION_TICK_MS);

    return () => window.clearInterval(timer);
  }, [hasRunningUnit, isWindowActive]);

  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const getScrollElement = useCallback(() => scrollRef.current, []);
  const getItemKey = useCallback(
    (index: number) =>
      buildTimelineVirtualItemKey(
        sessionKeyRef.current,
        virtualizedUnitsRef.current[index]?.key ?? index,
      ),
    [],
  );
  // 测高缓存兜底：行卸载重挂（甚至 virtualizer 重建）时用上次真实测量代替固定估计。
  const estimateSize = useCallback(
    (index: number) =>
      heightCacheRef.current?.estimate(
        getUnitHeightCacheKey(virtualizedUnitsRef.current[index]),
        DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
      ) ?? DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
    [],
  );
  // 动态测高：virtualizer 对窗口内元素挂 ResizeObserver，流式行长高即回调此处；
  // 同时把真实高度写入稳定的 turnId 缓存。
  const measureElement = useCallback((element: Element, entry: ResizeObserverEntry | undefined) => {
    const height = measureTimelineRowHeight(element, entry);
    const indexAttr = element.getAttribute("data-index");
    const unit = indexAttr === null ? undefined : virtualizedUnitsRef.current[Number(indexAttr)];
    const cacheKey = getUnitHeightCacheKey(unit);
    if (cacheKey !== undefined) {
      heightCacheRef.current?.set(cacheKey, height);
    }
    return height;
  }, []);

  const virtualizer = useVirtualizer({
    count: virtualizedUnits.length,
    getScrollElement,
    estimateSize,
    overscan: ROW_OVERSCAN,
    getItemKey,
    measureElement,
    // 原因：默认 useFlushSync=true 会在 scroll 回调内同步重入 React 提交并跳过未测量项的同步测高；
    // 结合文档流虚拟列表与贴底 effect 时易触发高频重入。改由正常渲染调度承接虚拟窗口更新。
    useFlushSync: false,
    // headerSlot（分享导入的只读块）与虚拟列表同处一个滚动容器，
    // 且高度可观。不告知这段偏移，虚拟窗口会按 scrollTop 直接索引 item，
    // 渲染窗口整体偏移一个 header 高度，用户滚到的区域会是空白。
    scrollMargin: headerSlotHeight,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    return shouldAdjustVirtualizerForItemSizeChange({
      suppressAdjustment: suppressVirtualizerAdjustmentDuringRestoreRef.current,
      following: followingRef.current,
      contentWidthChanging: isContentWidthChanging(),
      itemEnd: item.end,
      scrollTop: scrollRef.current?.scrollTop ?? 0,
    });
  };
  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const turnNavigatorVirtualItems: ConversationTurnNavigatorVirtualItem[] = useMemo(
    () => buildConversationTurnNavigatorVirtualItems(virtualRows, liveUnitIndex, totalSize),
    [liveUnitIndex, totalSize, virtualRows],
  );
  const mountedRowsKey = useMemo(
    () =>
      [
        ...virtualRows.map((row) => String(row.key)),
        ...(liveUnit === null ? [] : [String(liveUnit.key)]),
      ].join(":"),
    [liveUnit, virtualRows],
  );
  const switchAnim = useSessionSwitchEnterAnimation({
    sessionKey,
    switching,
    isEmptyRegion,
    mountedRowsKey,
    messageLayerRef,
    virtualizer,
    virtualRows,
    virtualizedUnits,
    liveUnitKey: liveUnit?.key ?? null,
  });
  const layoutTransitionClassName = switchAnim.layoutTransitionClassName;

  const markProgrammaticScroll = useCallback(() => {
    wheelDampingRef.current?.cancel();
    if (programmaticScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(programmaticScrollFrameRef.current);
    }
    programmaticScrollFrameRef.current = window.requestAnimationFrame(() => {
      programmaticScrollFrameRef.current = null;
    });
  }, []);

  const onFollowingChangeRef = useRef(onFollowingChange);
  onFollowingChangeRef.current = onFollowingChange;
  const commitFollowing = useCallback((following: boolean) => {
    if (followingRef.current === following) return;
    followingRef.current = following;
    setBackToBottomVisible(shouldShowBackToBottom(following, unitsRef.current.length));
    onFollowingChangeRef.current?.(following);
  }, []);

  const clearUserScrollIntent = useCallback(() => {
    wheelDampingRef.current?.cancel();
    userScrollIntentRef.current = { intent: "none", observedAt: 0 };
    touchClientYRef.current = null;
    scrollbarPointerIdRef.current = null;
  }, []);

  const getActiveUserScrollIntent = useCallback((): TimelineUserScrollIntent => {
    const current = userScrollIntentRef.current;
    const interactionActive =
      touchClientYRef.current !== null || scrollbarPointerIdRef.current !== null;
    if (interactionActive) {
      return current.intent === "none" ? "unknown" : current.intent;
    }
    return Date.now() - current.observedAt <= USER_SCROLL_INTENT_TTL_MS ? current.intent : "none";
  }, []);

  const markLayoutScrollGuard = useCallback(() => {
    layoutScrollGuardUntilRef.current = Date.now() + LAYOUT_SCROLL_GUARD_MS;
  }, []);

  const markUserScrollIntent = useCallback(
    (intent: TimelineUserScrollIntent, target?: EventTarget | null) => {
      if (intent === "none" || backgroundScrollLockedRef.current) return;
      const element = scrollRef.current;
      if (element && isScrollIntentConsumedByNestedTarget(element, target, intent)) return;
      userScrollIntentRef.current = { intent, observedAt: Date.now() };
      if (!element) return;
      const loadOlder = loadOlderRef.current;
      const triggerPx = historyPrefetchTriggerPx(element.clientHeight);
      // 根因：单轮折叠工作历史常使内容不足一屏或停在 scrollTop=0，浏览器不派发 scroll 事件；
      // 向上意图必须在此直接解除跟随并按预取阈值拉取更早历史，且受 backgroundScrollLocked 保护。
      const action = resolveUserScrollIntentAction({
        intent,
        backgroundScrollLocked: backgroundScrollLockedRef.current,
        metrics: {
          scrollTop: element.scrollTop,
          viewportHeight: element.clientHeight,
          contentHeight: element.scrollHeight,
        },
        canLoadOlder: loadOlder.canLoadOlder,
        loadingOlder: loadOlder.loadingOlder || loadOlderInFlightRef.current,
        triggerPx,
      });
      if (action.nextFollowing === false) {
        commitFollowing(false);
        pendingDetachedScrollRestoreRef.current = null;
        userAdjustedScrollSinceRestoreRef.current = true;
      } else if (action.nextFollowing === true) commitFollowing(true);
      if (action.triggerLoadOlder) {
        logger.debug("[v4-timeline] 向上滚动意图触发更早历史加载", {
          scrollTop: element.scrollTop,
          triggerPx,
        });
        triggerLoadOlder();
      }
    },
    [commitFollowing, triggerLoadOlder],
  );

  const handleWheelCapture = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (event.ctrlKey || event.metaKey) return;
      markUserScrollIntent(timelineWheelScrollIntent(event.deltaY, event.deltaX), event.target);
    },
    [markUserScrollIntent],
  );

  const handleTouchStartCapture = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    wheelDampingRef.current?.cancel();
    touchClientYRef.current = event.touches[0]?.clientY ?? null;
  }, []);

  const handleTouchMoveCapture = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      const nextClientY = event.touches[0]?.clientY;
      const previousClientY = touchClientYRef.current;
      if (nextClientY === undefined || previousClientY === null) return;
      markUserScrollIntent(timelineTouchScrollIntent(previousClientY, nextClientY), event.target);
      touchClientYRef.current = nextClientY;
    },
    [markUserScrollIntent],
  );

  const handleTouchEndCapture = useCallback(() => {
    touchClientYRef.current = null;
  }, []);

  const handleKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const intent = timelineKeyboardScrollIntent({
        key: event.key,
        shiftKey: event.shiftKey,
        editableTarget: isEditableScrollTarget(event.target),
      });
      if (intent !== "none") wheelDampingRef.current?.cancel();
      markUserScrollIntent(intent, event.target);
    },
    [markUserScrollIntent],
  );

  const handlePointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 内容区点击（尤其 composer 发送）不是滚动意图；只有 scrollbar/空白命中
      // scroll container 自身时才登记未知方向，随后由真实 scroll 落点裁决。
      if (event.target !== event.currentTarget) return;
      wheelDampingRef.current?.cancel();
      scrollbarPointerIdRef.current = event.pointerId;
      markUserScrollIntent("unknown");
    },
    [markUserScrollIntent],
  );

  const handlePointerEndCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrollbarPointerIdRef.current === event.pointerId) {
      scrollbarPointerIdRef.current = null;
    }
  }, []);

  const syncMessageLayerMask = useCallback((element: HTMLDivElement) => {
    syncTimelineMessageLayerMask(element, messageLayerRef.current, composerDockRef.current);
  }, []);

  const syncTurnNavigatorViewport = useCallback(
    (element: HTMLDivElement) => {
      syncMessageLayerMask(element);
      const viewportRect = element.getBoundingClientRect();
      const queryPositions: ConversationTurnNavigatorQueryPosition[] = [];
      for (const rowElement of element.querySelectorAll<HTMLElement>("[data-row-id]")) {
        const rowId = Number(rowElement.dataset.rowId);
        if (!Number.isSafeInteger(rowId) || !turnNavigatorQueryRowIdsRef.current.has(rowId)) {
          continue;
        }
        const rowRect = rowElement.getBoundingClientRect();
        const start = element.scrollTop + rowRect.top - viewportRect.top;
        queryPositions.push({ rowId, start, end: start + rowRect.height });
      }
      const nextViewport = {
        scrollOffsetPx: element.scrollTop,
        viewportHeightPx: element.clientHeight,
        // turn 级 active 只能命中同 turn 的第一条 query。这里从已挂载
        // 的稳定 row anchor 推导当前 query；虚拟 turn 尚未挂载时组件再回退 unit。
        activeQueryRowId: resolveConversationTurnNavigatorActiveQueryRowId({
          positions: queryPositions,
          scrollOffsetPx: element.scrollTop,
          viewportHeightPx: element.clientHeight,
        }),
      };
      setTurnNavigatorViewport((current) =>
        current.scrollOffsetPx === nextViewport.scrollOffsetPx &&
        current.viewportHeightPx === nextViewport.viewportHeightPx &&
        current.activeQueryRowId === nextViewport.activeQueryRowId
          ? current
          : nextViewport,
      );
    },
    [syncMessageLayerMask],
  );

  const buildCurrentScrollMemoryState = useCallback(
    (element: HTMLDivElement): ChatSessionScrollMemoryState => {
      const metrics = {
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
        contentHeight: element.scrollHeight,
      };
      const wasPinnedToBottom = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics,
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: getActiveUserScrollIntent(),
      });
      return {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        wasPinnedToBottom,
        updatedAt: Date.now(),
      };
    },
    [getActiveUserScrollIntent],
  );

  const cacheCurrentScrollMemoryState = useCallback(
    (element: HTMLDivElement): ChatSessionScrollMemoryState => {
      const state = buildCurrentScrollMemoryState(element);
      if (scrollMemoryKey) {
        latestScrollMemoryStateRef.current = { key: scrollMemoryKey, state };
      }
      return state;
    },
    [buildCurrentScrollMemoryState, scrollMemoryKey],
  );

  // 原因：过去用 queueMicrotask 派发合成 scroll 会阻止微任务队列排空，
  // 导致 Chromium IPC 心跳、virtualizer isScrollingResetDelay 定时器与 ResizeObserver 全部饿死；
  // 修复依据：改用单实例合并的 requestAnimationFrame，并仅当 virtualizer 记录的 scrollOffset
  // 确实落后于真实 scrollTop 时才补发只读通知，既防止空白视口又保证宏任务与测高始终优先收敛。
  const notifyScrollObserversAfterCommit = useCallback(
    (element: HTMLDivElement) => {
      if (scrollObserverSyncFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollObserverSyncFrameRef.current);
      }
      scrollObserverSyncFrameRef.current = window.requestAnimationFrame(() => {
        scrollObserverSyncFrameRef.current = null;
        if (scrollRef.current !== element) return;
        if (!shouldDispatchScrollObserverSync(virtualizer.scrollOffset, element.scrollTop)) {
          return;
        }
        // 原因：markProgrammaticScroll 的 rAF 会按 FIFO 先于本帧清空 programmaticScrollFrameRef；
        // 派发期间置同步标志，由 handleScroll 结合 scrollTop 偏差归类，避免把合成同步误判为 user。
        dispatchingObserverSyncScrollRef.current = true;
        try {
          element.dispatchEvent(new Event("scroll"));
        } finally {
          dispatchingObserverSyncScrollRef.current = false;
        }
      });
    },
    [virtualizer],
  );

  const captureScrollMemoryBeforeScopeMutation = useCallback(
    (previousKey: string | null): ConversationScrollMemoryScopeSnapshot | null => {
      const pendingRestore = pendingDetachedScrollRestoreRef.current;
      if (pendingRestore?.key === previousKey) {
        // 会话数据尚未到达时 DOM 只能读到被钳制的 scrollTop=0；此时切换
        // 任务不能用空时间线覆盖原记忆，必须保留尚未落地的 detached 恢复意图。
        return pendingRestore;
      }
      const element = scrollRef.current;
      if (!previousKey || !element) return null;
      return {
        key: previousKey,
        state: buildCurrentScrollMemoryState(element),
      };
    },
    [buildCurrentScrollMemoryState],
  );

  const capturePrependViewport = useCallback((): PrependVirtualAnchor | null => {
    const element = scrollRef.current;
    if (!element || !virtualHistoryRef.current) return null;
    const top = element.getBoundingClientRect().top;
    // 分页发起后用户仍会滚动。前插 commit 修改 DOM 之前读取此刻的实际位置。
    for (const turn of virtualHistoryRef.current.querySelectorAll<HTMLElement>(
      "[data-v4-turn-unit-key]",
    )) {
      const bounds = turn.getBoundingClientRect();
      const key = turn.dataset.v4TurnUnitKey;
      if (key && bounds.bottom > top + 1) return { key, offsetTop: bounds.top - top };
    }
    return null;
  }, []);

  const commitPrependViewport = useCallback((anchor: PrependVirtualAnchor | null) => {
    pendingPrependVirtualAnchorRef.current = anchor;
  }, []);

  const commitCapturedScrollMemory = useCallback(
    (snapshot: ConversationScrollMemoryScopeSnapshot | null) => {
      if (!snapshot) return;
      latestScrollMemoryStateRef.current = snapshot;
      saveChatSessionScrollMemoryState(snapshot.key, snapshot.state);
    },
    [],
  );

  // 贴底必须 instant（scrollTop 赋值）：smooth 的中间帧会被 scroll 判定误读为「离底」。
  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    markProgrammaticScroll();
    // 草稿欢迎区独立承接短视口滚动，外层不能沿用真实会话吸底而跳过上区。
    // 桌面与窄屏草稿都从顶部初始化，真实会话继续使用既有吸底语义。
    element.scrollTop = centeredEmptyLayout ? 0 : element.scrollHeight;
    // 回读取钳制后的落点入账（浏览器会把赋值钳到最大可滚动距离）。
    lastObservedScrollTopRef.current = element.scrollTop;
    syncTurnNavigatorViewport(element);
    userAdjustedScrollSinceRestoreRef.current = false;
    cacheCurrentScrollMemoryState(element);
    notifyScrollObserversAfterCommit(element);
  }, [
    cacheCurrentScrollMemoryState,
    centeredEmptyLayout,
    markProgrammaticScroll,
    notifyScrollObserversAfterCommit,
    syncTurnNavigatorViewport,
  ]);

  useLayoutEffect(() => {
    const contentColumn = virtualHistoryRef.current;
    if (!contentColumn || typeof ResizeObserver === "undefined") return;

    stableContentWidthRef.current = contentColumn.clientWidth;
    const observer = new ResizeObserver(() => {
      const nextWidth = contentColumn.clientWidth;
      if (nextWidth === stableContentWidthRef.current) return;

      // 宽度变化会让虚拟行分批重新测高；逐行补偿或逐批追底都会
      // 连续改写 scrollTop。resize 期间暂停两者，稳定后只执行一次最终贴底。
      contentWidthResizeActiveRef.current = true;
      if (contentWidthResizeSettleTimerRef.current !== null) {
        window.clearTimeout(contentWidthResizeSettleTimerRef.current);
      }
      contentWidthResizeSettleTimerRef.current = window.setTimeout(() => {
        stableContentWidthRef.current = contentColumn.clientWidth;
        contentWidthResizeActiveRef.current = false;
        contentWidthResizeSettleTimerRef.current = null;
        if (followingRef.current) {
          scrollToBottom();
        }
      }, CONTENT_WIDTH_RESIZE_SETTLE_MS);
    });
    observer.observe(contentColumn);

    return () => {
      observer.disconnect();
      if (contentWidthResizeSettleTimerRef.current !== null) {
        window.clearTimeout(contentWidthResizeSettleTimerRef.current);
        contentWidthResizeSettleTimerRef.current = null;
      }
      contentWidthResizeActiveRef.current = false;
    };
  }, [isEmptyRegion, scrollToBottom, sessionKey]);

  // 供 liveTail 与底部 sticky dock 复用：高度变化时加布局滚动保护，仅贴底跟随态重新吸底。
  const reanchorAfterLayoutHeightChange = useCallback(
    (scrollElement: HTMLDivElement) => {
      markLayoutScrollGuard();
      const following = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics: {
          scrollTop: scrollElement.scrollTop,
          viewportHeight: scrollElement.clientHeight,
          contentHeight: scrollElement.scrollHeight,
        },
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: getActiveUserScrollIntent(),
      });
      commitFollowing(following);
      if (anchorActionAfterContentChange(following, isContentWidthChanging()) === "stickToBottom") {
        resetStickToBottomConvergence(stickToBottomConvergenceRef.current);
        scrollToBottom();
      }
    },
    [
      commitFollowing,
      getActiveUserScrollIntent,
      isContentWidthChanging,
      markLayoutScrollGuard,
      scrollToBottom,
    ],
  );

  useLayoutEffect(() => {
    const scrollElement = scrollRef.current;
    if (!scrollElement) return;
    // 根因：状态栏折行、队列出现/清空或输入框增高会改变 sticky dock 高度；合并监听视口/消息层/dock，
    // 动态刷新底部遮罩并在 dock 高度变化时触发保护性贴底对齐，避免回夹 scrollTop 被误判为用户滚动。
    return observeTimelineMaskAndDockLayout(
      scrollElement,
      messageLayerRef.current,
      composerDockRef.current,
      () => reanchorAfterLayoutHeightChange(scrollElement),
    );
  }, [Boolean(bottomDock), isEmptyRegion, reanchorAfterLayoutHeightChange, sessionKey]);

  useLayoutEffect(() => {
    const element = liveTailRef.current;
    const cacheKey = getUnitHeightCacheKey(liveUnit ?? undefined);
    if (!element || cacheKey === undefined) return;

    const cacheHeight = (entry?: ResizeObserverEntry) => {
      const height = measureTimelineRowHeight(element, entry);
      heightCacheRef.current?.set(cacheKey, height);
      return height;
    };
    let observedHeight = cacheHeight();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const nextHeight = cacheHeight(entries[0]);
      if (nextHeight === observedHeight) return;
      observedHeight = nextHeight;
      const scrollElement = scrollRef.current;
      if (scrollElement) reanchorAfterLayoutHeightChange(scrollElement);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [liveUnit?.key, reanchorAfterLayoutHeightChange, sessionKey]);

  const saveCurrentScrollMemory = useCallback(() => {
    const key = scrollMemoryKey;
    const element = scrollRef.current;
    if (!key) return;
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    const cached = latestScrollMemoryStateRef.current;
    const cachedState = cached?.key === key ? cached.state : null;
    const state =
      pendingRestore?.key === key
        ? pendingRestore.state
        : element
          ? cacheCurrentScrollMemoryState(element)
          : cachedState;
    if (state) saveChatSessionScrollMemoryState(key, state);
  }, [cacheCurrentScrollMemoryState, scrollMemoryKey]);

  const restoreScrollMemory = useCallback(
    (state: ChatSessionScrollMemoryState) => {
      const element = scrollRef.current;
      if (!element) return;
      clearUserScrollIntent();
      markProgrammaticScroll();
      element.scrollTop = resolveChatSessionScrollRestoreTop(state, element);
      lastObservedScrollTopRef.current = element.scrollTop;
      commitFollowing(false);
      setBackToBottomVisible(shouldShowBackToBottom(false, unitsRef.current.length));
      syncTurnNavigatorViewport(element);
      userAdjustedScrollSinceRestoreRef.current = false;
      cacheCurrentScrollMemoryState(element);
      notifyScrollObserversAfterCommit(element);
    },
    [
      cacheCurrentScrollMemoryState,
      clearUserScrollIntent,
      commitFollowing,
      markProgrammaticScroll,
      notifyScrollObserversAfterCommit,
      syncTurnNavigatorViewport,
    ],
  );

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const programmaticScroll = isProgrammaticTimelineScroll({
      hasProgrammaticFrame: programmaticScrollFrameRef.current !== null,
      dispatchingObserverSync: dispatchingObserverSyncScrollRef.current,
      actualScrollTop: element.scrollTop,
      lastObservedScrollTop: lastObservedScrollTopRef.current,
    });
    const userScrollIntent = getActiveUserScrollIntent();
    // 与程序化写入坐标相同的通知只同步虚拟列表。坐标继续变化时按用户意图处理。
    // guard 外的未归类事件仍兼容原生滚动条和辅助技术。
    const scrollSource = programmaticScroll
      ? "programmatic"
      : userScrollIntent !== "none"
        ? "user"
        : Date.now() <= layoutScrollGuardUntilRef.current
          ? "layout"
          : "user";
    if (scrollSource !== "layout") suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    const previousScrollTop = lastObservedScrollTopRef.current;
    lastObservedScrollTopRef.current = element.scrollTop;
    syncTurnNavigatorViewport(element);
    const following = resolveFollowingAfterScroll({
      following: followingRef.current,
      source: scrollSource,
      userScrollIntent,
      previousScrollTop: previousScrollTop ?? undefined,
      metrics: {
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
        contentHeight: element.scrollHeight,
      },
    });
    commitFollowing(following);
    if (scrollSource === "user") {
      resetStickToBottomConvergence(stickToBottomConvergenceRef.current);
      pendingDetachedScrollRestoreRef.current = null;
      userAdjustedScrollSinceRestoreRef.current = true;
      saveCurrentScrollMemory();
    }
    // 只在 64px 顶边才补页时，用户会先撞到窗口边界再看到内容跳入；提前两个
    // 视口预取，让桌面和手机 Web 共用的 renderer 在用户抵达边界前完成补页。
    const loadOlder = loadOlderRef.current;
    const triggerPx = historyPrefetchTriggerPx(element.clientHeight);
    if (
      // 首屏贴底和测高同样会发 scroll；仅用户离底阅读时预取，避免自动读完整段历史。
      scrollSource === "user" &&
      !following &&
      shouldTriggerLoadOlder({
        scrollTop: element.scrollTop,
        canLoadOlder: loadOlder.canLoadOlder,
        loadingOlder: loadOlder.loadingOlder || loadOlderInFlightRef.current,
        triggerPx,
      })
    ) {
      logger.debug("[v4-timeline] 接近历史窗口顶部，自动预取更早行", {
        scrollTop: element.scrollTop,
        triggerPx,
      });
      triggerLoadOlder();
    }
  }, [
    commitFollowing,
    getActiveUserScrollIntent,
    saveCurrentScrollMemory,
    syncTurnNavigatorViewport,
    triggerLoadOlder,
  ]);

  // 终态会把同一轮从实时尾部搬到虚拟历史。将阅读选择留在时间线，组件重挂也能继续看原处。
  const momentScope = JSON.stringify([
    rowContext.workspaceIdentity?.trim() || rowContext.workspacePath,
    sessionKey,
    rowContext.logEpoch,
  ]);
  const [pinned, setPinned] = useState<{
    scope: string;
    segmentKey: string;
    moment: ConversationWorkMoment;
  } | null>(null);
  const handleBackToBottom = useCallback(() => {
    setPinned(null);
    resetStickToBottomConvergence(stickToBottomConvergenceRef.current);
    pendingDetachedScrollRestoreRef.current = null;
    clearUserScrollIntent();
    commitFollowing(true);
    scrollToBottom();
    // scrollToBottom 只更新组件内 ref；若用户点击后立刻切任务，scope
    // cleanup/scroll 事件可能还没运行，旧 Map 会把下次恢复重新带回中部甚至顶部。
    saveCurrentScrollMemory();
  }, [clearUserScrollIntent, commitFollowing, saveCurrentScrollMemory, scrollToBottom]);
  const selectMoment = useCallback(
    (segmentKey: string, moment: ConversationWorkMoment | null) => {
      setPinned(moment ? { scope: momentScope, segmentKey, moment } : null);
      if (moment) {
        clearUserScrollIntent();
        commitFollowing(false);
      } else {
        const last = unitsRef.current.at(-1);
        if (segmentKey === (last?.workSegments?.at(-1)?.key ?? last?.key)) handleBackToBottom();
      }
    },
    [momentScope, clearUserScrollIntent, commitFollowing, handleBackToBottom],
  );
  const renderRowContext = useMemo<ConversationRowRenderContext>(
    () => ({
      ...rowContext,
      ...(initialUserInputSlot && initialUserInputRowId !== undefined
        ? { afterUserInput: { rowId: initialUserInputRowId, content: initialUserInputSlot } }
        : {}),
      workMoment: { selected: pinned?.scope === momentScope ? pinned : null, select: selectMoment },
    }),
    [rowContext, initialUserInputSlot, initialUserInputRowId, pinned, momentScope, selectMoment],
  );

  useLayoutEffect(() => {
    if (!scrollToBottomActionRef) return;
    scrollToBottomActionRef.current = handleBackToBottom;
    return () => {
      // 只清理本实例登记的动作，避免切 pane 时旧 cleanup 覆盖新 timeline。
      if (scrollToBottomActionRef.current === handleBackToBottom) {
        scrollToBottomActionRef.current = null;
      }
    };
  }, [handleBackToBottom, scrollToBottomActionRef]);

  const scrollToQuery = useCallback(
    (target: { unitIndex: number; rowId: number }, behavior: ScrollBehavior = "auto") => {
      clearUserScrollIntent();
      commitFollowing(false);
      if (turnNavigatorJumpFrameRef.current !== null) {
        window.cancelAnimationFrame(turnNavigatorJumpFrameRef.current);
        turnNavigatorJumpFrameRef.current = null;
      }

      const scrollMountedQuery = (element: HTMLDivElement): boolean => {
        const rowElement = element.querySelector<HTMLElement>(`[data-row-id="${target.rowId}"]`);
        if (!rowElement) return false;
        const targetTop =
          element.scrollTop +
          rowElement.getBoundingClientRect().top -
          element.getBoundingClientRect().top;
        if (behavior === "auto") {
          element.scrollTop = targetTop;
        } else {
          element.scrollTo({ top: targetTop, behavior });
        }
        lastObservedScrollTopRef.current = element.scrollTop;
        syncTurnNavigatorViewport(element);
        logger.debug("[v4-turn-navigator] 定位用户 query", {
          behavior,
          rowId: target.rowId,
          unitIndex: target.unitIndex,
        });
        return true;
      };

      const element = scrollRef.current;
      if (!element || scrollMountedQuery(element)) return;

      // product turn 是虚拟列表的最小挂载单元，steer query 是单元内锚点。目标未挂载时
      // 先无动画挂载所属 turn，再按用户 motion 偏好精确滚到 row，不能退回 turn 开头。
      if (target.unitIndex === liveUnitIndex) {
        const liveTail = liveTailRef.current;
        if (liveTail) {
          element.scrollTop =
            element.scrollTop +
            liveTail.getBoundingClientRect().top -
            element.getBoundingClientRect().top;
        }
      } else {
        virtualizer.scrollToIndex(target.unitIndex, {
          align: "start",
          behavior: "auto",
        });
      }

      let remainingAttempts = 12;
      const alignMountedQuery = () => {
        turnNavigatorJumpFrameRef.current = null;
        const currentElement = scrollRef.current;
        if (currentElement && scrollMountedQuery(currentElement)) return;
        remainingAttempts -= 1;
        if (remainingAttempts <= 0) {
          logger.warn("[v4-turn-navigator] query 锚点挂载超时", {
            rowId: target.rowId,
            unitIndex: target.unitIndex,
          });
          return;
        }
        turnNavigatorJumpFrameRef.current = window.requestAnimationFrame(alignMountedQuery);
      };
      turnNavigatorJumpFrameRef.current = window.requestAnimationFrame(alignMountedQuery);
    },
    [clearUserScrollIntent, commitFollowing, liveUnitIndex, syncTurnNavigatorViewport, virtualizer],
  );

  useLayoutEffect(() => {
    if (!scrollToQueryActionRef) return;
    const action = (target: { unitIndex: number; rowId: number }) => {
      scrollToQuery(target);
    };
    scrollToQueryActionRef.current = action;
    return () => {
      if (scrollToQueryActionRef.current === action) {
        scrollToQueryActionRef.current = null;
      }
    };
  }, [scrollToQuery, scrollToQueryActionRef]);

  useEffect(
    () => () => {
      if (turnNavigatorJumpFrameRef.current !== null) {
        window.cancelAnimationFrame(turnNavigatorJumpFrameRef.current);
        turnNavigatorJumpFrameRef.current = null;
      }
    },
    [sessionKey],
  );

  const scrollToUnit = useCallback(
    (unitIndex: number, behavior: ScrollBehavior = "auto") => {
      clearUserScrollIntent();
      commitFollowing(false);
      if (unitIndex === liveUnitIndex) {
        const element = scrollRef.current;
        const liveTail = liveTailRef.current;
        if (!element || !liveTail) return;
        const targetTop =
          element.scrollTop +
          liveTail.getBoundingClientRect().top -
          element.getBoundingClientRect().top;
        if (behavior === "auto") {
          element.scrollTop = targetTop;
        } else {
          element.scrollTo({ top: targetTop, behavior });
        }
        lastObservedScrollTopRef.current = element.scrollTop;
        syncTurnNavigatorViewport(element);
        return;
      }
      virtualizer.scrollToIndex(unitIndex, { align: "start", behavior });
    },
    [clearUserScrollIntent, commitFollowing, liveUnitIndex, syncTurnNavigatorViewport, virtualizer],
  );

  useConversationTimelineFind({
    rootRef: scrollRef,
    renderUnits,
    rows,
    mountedRowsKey,
    canLoadOlder,
    loadingOlder,
    onLoadOlder,
    sessionPhase,
    conversationFindQuery,
    conversationFindActiveIndex,
    conversationFindNavigationRequestId,
    onConversationFindMatchStateChange,
    searchResultHighlightRequest,
    onSearchResultHighlightDone,
    scrollToUnit,
  });

  const saveCurrentScrollMemoryRef = useRef(saveCurrentScrollMemory);
  saveCurrentScrollMemoryRef.current = saveCurrentScrollMemory;

  useLayoutEffect(() => {
    return () => {
      // 真正卸载时 DOM 尚在；scope 更新则由 before-mutation capture 读取旧 DOM。
      saveCurrentScrollMemoryRef.current();
    };
  }, []);

  const rowCount = renderUnits.length;
  const rowWindowKey = `${rows.length}:${rows[0]?.rowId ?? "none"}:${rows[rows.length - 1]?.rowId ?? "none"}`;
  const pendingGuideKey = pendingGuides.map((item) => item.queueItemId).join(":");
  const stickToBottomEpoch = useMemo<StickToBottomEpoch>(
    () => ({ sessionKey, rows, rowCount, totalSize, headerSlotHeight, pendingGuideKey }),
    [headerSlotHeight, pendingGuideKey, rowCount, rows, sessionKey, totalSize],
  );
  const latestStickToBottomRef = useRef({ epoch: stickToBottomEpoch, mountedRowsKey });
  latestStickToBottomRef.current = { epoch: stickToBottomEpoch, mountedRowsKey };

  // V4 迁移删除旧 ChatView 滚动 hook 后，sessionKey effect 仍固定滚到底部，
  // 导致残留的 renderer-local 记忆模块彻底断线。这里在清测高并重新 measure 后按 scope
  // 恢复；首个 layout 立即写入防闪动，下一帧再校正异步测高，但必须把滚动权让给用户。
  useLayoutEffect(() => {
    clearUserScrollIntent();
    loadOlderFlightTokenRef.current += 1;
    loadOlderInFlightRef.current = false;
    resetStickToBottomConvergence(stickToBottomConvergenceRef.current);
    heightCacheRef.current?.clear();
    // prepend 锚定基线一并重置：rowId 跨会话可重复，禁止拿旧会话首行比较。
    prependAnchorRef.current = { firstRowId: null, totalSize: 0 };
    pendingPrependVirtualAnchorRef.current = null;
    // draft 默认吸底会留下旧 virtualizer.scrollOffset；在恢复写入派发 scroll 事件前，
    // 测高若继续按旧 offset 校正，会把刚恢复的历史位置重新推回 draft 的落点。
    suppressVirtualizerAdjustmentDuringRestoreRef.current = true;
    pruneDisconnectedVirtualizerElements(virtualizer);
    virtualizer.measure();
    userAdjustedScrollSinceRestoreRef.current = false;

    const restoredState = readChatSessionScrollMemoryState(scrollMemoryKey);
    const pendingRestoreWait = resolvePendingScrollMemoryRestoreWait(
      restoredState,
      scrollRef.current,
      unitsRef.current.length > 0,
    );
    pendingDetachedScrollRestoreRef.current =
      scrollMemoryKey && restoredState && pendingRestoreWait
        ? {
            key: scrollMemoryKey,
            rowWindowKey,
            state: restoredState,
            waitFor: pendingRestoreWait,
          }
        : null;
    const restore = () => {
      if (!restoredState || restoredState.wasPinnedToBottom === true) {
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
        commitFollowing(initialFollowing());
        setBackToBottomVisible(false);
        scrollToBottom();
        return;
      }
      restoreScrollMemory(restoredState);
    };

    restore();
    if (!restoredState || restoredState.wasPinnedToBottom === true) {
      // 同 commit 已贴底，登记当前收敛纪元，避免下方内容锚定 effect 重复执行第二次 scrollToBottom。
      const latest = latestStickToBottomRef.current;
      shouldAllowMountedRowsStickToBottom(
        stickToBottomConvergenceRef.current,
        latest.epoch,
        latest.mountedRowsKey,
      );
    }
    let releaseGuardFrame: number | null = null;
    const correctionFrame = window.requestAnimationFrame(() => {
      if (!userAdjustedScrollSinceRestoreRef.current) {
        restore();
      }
      releaseGuardFrame = window.requestAnimationFrame(() => {
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(correctionFrame);
      if (releaseGuardFrame !== null) {
        window.cancelAnimationFrame(releaseGuardFrame);
      }
      suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    };
  }, [
    clearUserScrollIntent,
    commitFollowing,
    restoreScrollMemory,
    scrollMemoryKey,
    scrollToBottom,
    sessionKey,
    virtualizer,
  ]);

  useLayoutEffect(() => {
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    if (rowCount === 0 || !pendingRestore || pendingRestore.key !== scrollMemoryKey) {
      return;
    }

    // session scope 往往先于 rows 订阅完成；只在 scope commit 和下一帧
    // 恢复会把历史 scrollTop 钳成 0。首批内容到达后重新落地，并再等一帧校正测高。
    suppressVirtualizerAdjustmentDuringRestoreRef.current = true;
    restoreScrollMemory(pendingRestore.state);
    let releaseGuardFrame: number | null = null;
    const correctionFrame = window.requestAnimationFrame(() => {
      if (
        pendingDetachedScrollRestoreRef.current === pendingRestore &&
        !userAdjustedScrollSinceRestoreRef.current
      ) {
        restoreScrollMemory(pendingRestore.state);
      }
      releaseGuardFrame = window.requestAnimationFrame(() => {
        if (
          pendingDetachedScrollRestoreRef.current === pendingRestore &&
          canReleasePendingScrollMemoryRestore(
            pendingRestore,
            scrollRef.current,
            rowCount,
            canLoadOlder || totalCount > rows.length,
            rowWindowKey,
          )
        ) {
          pendingDetachedScrollRestoreRef.current = null;
        }
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
      });
    });

    return () => {
      window.cancelAnimationFrame(correctionFrame);
      if (releaseGuardFrame !== null) {
        window.cancelAnimationFrame(releaseGuardFrame);
      }
      suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    };
  }, [
    canLoadOlder,
    restoreScrollMemory,
    rowCount,
    rowWindowKey,
    scrollMemoryKey,
    totalCount,
    totalSize,
  ]);

  // prepend 锚定：loadOlder 前插历史行时平移 scrollTop，阅读位置不跳。
  // 既有 turn key=turnId 且测量缓存不失效 → 前插只把总高度撑高 delta，scrollTop += delta
  // 即恢复锚点（绘制前完成，无闪动）；本效应声明在会话切换效应之后，切换 commit 上
  // 先重置基线再对账，防跨会话 rowId 误判为前插。
  useLayoutEffect(() => {
    const prev = prependAnchorRef.current;
    const nextFirstRowId = rowsRef.current[0]?.rowId ?? null;
    const nextTotalSize = virtualizer.getTotalSize();
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    const pendingRestoreOwnsAnchor = pendingRestore?.key === scrollMemoryKey;
    const didPrepend =
      prev.firstRowId !== null && nextFirstRowId !== null && nextFirstRowId < prev.firstRowId;
    let viewportAdjustment: number | null = null;
    if (didPrepend && !pendingRestoreOwnsAnchor && scrollRef.current) {
      const previousVirtualAnchor = pendingPrependVirtualAnchorRef.current;
      const nextAnchorMeasurement = previousVirtualAnchor
        ? virtualizer.measurementsCache.find(
            (measurement) => measurement.key === previousVirtualAnchor.key,
          )
        : undefined;
      if (previousVirtualAnchor && nextAnchorMeasurement) {
        viewportAdjustment = prependVirtualAnchorAdjustment(
          previousVirtualAnchor,
          {
            key: previousVirtualAnchor.key,
            start: nextAnchorMeasurement.start,
          },
          scrollRef.current.scrollTop,
        );
      }
    }
    if (didPrepend) pendingPrependVirtualAnchorRef.current = null;
    const adjustment = pendingRestoreOwnsAnchor
      ? null
      : (viewportAdjustment ??
        prependScrollAdjustment({
          prevFirstRowId: prev.firstRowId,
          nextFirstRowId,
          prevTotalSize: prev.totalSize,
          nextTotalSize,
        }));
    if (adjustment !== null && scrollRef.current) {
      const element = scrollRef.current;
      markLayoutScrollGuard();
      markProgrammaticScroll();
      element.scrollTop += adjustment;
      // 程序化平移同样入账，避免被下方贴底对账误读为「未观察滚动」。
      lastObservedScrollTopRef.current = element.scrollTop;
      syncTurnNavigatorViewport(element);
      cacheCurrentScrollMemoryState(element);
      // 一次前插数千行时，measurement cache 与 scrollTop 会在同一 commit
      // 更新，Chromium 可能合并掉原生 scroll 通知，virtualizer 仍按旧 offset 挂载首屏，
      // 形成“滚动条在底部、正文却空白”。commit 后按最终落点补发只读通知；若同帧存在
      // 用户 wheel/pointer 意图，handleScroll 仍会优先识别为 user，不夺回滚动权。
      notifyScrollObserversAfterCommit(element);
    }
    // 待恢复的离底记忆拥有当前 commit 的坐标系；不能让 prepend 把临时 clamp 值再次
    // 平移。恢复 effect 会在同一 commit 的下一帧按最终内容高度重放原始位置。
    prependAnchorRef.current = {
      firstRowId: nextFirstRowId,
      totalSize: nextTotalSize,
    };
  });

  // 新行、终态折叠和虚拟窗口换入长回答都可能先增高 DOM，再更新测量总高。
  // 跟随尾部时在本次绘制前贴底。同帧的向上滚动由 capture handler 登记，用户阅读位置优先。
  useLayoutEffect(() => {
    const element = scrollRef.current;
    markLayoutScrollGuard();
    if (element) {
      const following = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics: {
          scrollTop: element.scrollTop,
          viewportHeight: element.clientHeight,
          contentHeight: element.scrollHeight,
        },
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: getActiveUserScrollIntent(),
      });
      commitFollowing(following);
    }
    if (
      anchorActionAfterContentChange(followingRef.current, isContentWidthChanging()) ===
        "stickToBottom" &&
      shouldAllowMountedRowsStickToBottom(
        stickToBottomConvergenceRef.current,
        stickToBottomEpoch,
        mountedRowsKey,
      )
    ) {
      scrollToBottom();
    }
  }, [
    commitFollowing,
    getActiveUserScrollIntent,
    isContentWidthChanging,
    markLayoutScrollGuard,
    mountedRowsKey,
    scrollToBottom,
    stickToBottomEpoch,
  ]);

  useLayoutEffect(() => {
    if (scrollRef.current) {
      syncTurnNavigatorViewport(scrollRef.current);
    }
  }, [pendingGuideKey, rowCount, syncTurnNavigatorViewport, totalSize]);

  // 行清空（如 editUserQuery 大范围 rewind）：重置为跟随并收起按钮，
  // 后续重新出现的行走上面的锚定 effect 贴底。
  useEffect(() => {
    if (rowCount === 0) {
      if (pendingDetachedScrollRestoreRef.current?.key === scrollMemoryKey) {
        return;
      }
      commitFollowing(initialFollowing());
      if (backToBottomVisible) setBackToBottomVisible(false);
    }
  }, [rowCount, backToBottomVisible, commitFollowing, scrollMemoryKey]);

  useEffect(() => {
    const element = scrollRef.current;
    const controller = wheelDampingRef.current;
    if (!element || !controller) return;
    return attachTimelineWheelDamping(element, controller, {
      isLocked: () => backgroundScrollLockedRef.current,
      onIntent: markUserScrollIntent,
    });
  }, [markUserScrollIntent]);

  useEffect(() => {
    if (backgroundScrollLocked) wheelDampingRef.current?.cancel();
  }, [backgroundScrollLocked]);

  useEffect(() => {
    return () => {
      wheelDampingRef.current?.cancel();
      if (programmaticScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(programmaticScrollFrameRef.current);
        programmaticScrollFrameRef.current = null;
      }
      if (scrollObserverSyncFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollObserverSyncFrameRef.current);
        scrollObserverSyncFrameRef.current = null;
      }
    };
  }, []);

  // raw projection row 与按 turn 合并后的 render unit 不是同一计量单位；
  // 分开暴露才能让恢复/分页验证不再把可见 unit 误当成持久 row。
  return (
    <div ref={timelineRootRef} className="relative flex min-h-0 flex-1 flex-col">
      {selectionActions ? (
        <ConversationSelectionTooltip
          rootRef={scrollRef}
          rows={rows}
          sourceSessionId={sessionKey}
          enabled={selectionActions.enabled}
          sideActionDisabled={selectionActions.sideActionDisabled}
          onAddToCurrentTask={selectionActions.onAddToCurrentTask}
          onAskInSideChat={selectionActions.onAskInSideChat}
        />
      ) : null}
      <ConversationScrollMemoryScopeCapture
        sessionKey={sessionKey}
        firstRowId={rows[0]?.rowId ?? null}
        capturePrepend={capturePrependViewport}
        commitPrepend={commitPrependViewport}
        scopeKey={scrollMemoryKey}
        capture={captureScrollMemoryBeforeScopeMutation}
        commit={commitCapturedScrollMemory}
      />
      {/* 分享选择流程无论面板展开还是收起，左 rail 都由分享面板或 reopen 按钮独占，
          必须隐藏对话轮导航，避免两个绝对定位控件互相覆盖。退出分享选择后自动恢复。 */}
      {hideTurnNavigator ? null : (
        <ConversationTurnNavigator
          renderUnits={renderUnits}
          isHydratingDirectory={loadingOlder}
          scrollOffsetPx={virtualizer.scrollOffset ?? turnNavigatorViewport.scrollOffsetPx}
          viewportHeightPx={
            virtualizer.scrollRect?.height ?? turnNavigatorViewport.viewportHeightPx
          }
          virtualItems={turnNavigatorVirtualItems}
          activeQueryRowId={turnNavigatorViewport.activeQueryRowId}
          onJumpToQuery={scrollToQuery}
        />
      )}
      <div
        ref={scrollRef}
        data-testid={TID_V4_TIMELINE}
        data-v4-timeline-scroll="true"
        data-v4-timeline-scroll-locked={backgroundScrollLocked ? "true" : "false"}
        data-markdown-table-layout-root="true"
        data-row-count={rows.length}
        data-window-row-count={rows.length}
        data-render-unit-count={renderUnits.length}
        data-total-row-count={totalCount}
        data-following={backToBottomVisible ? "false" : "true"}
        data-loading-older={loadingOlder ? "true" : "false"}
        aria-busy={switching ? "true" : undefined}
        onKeyDownCapture={handleKeyDownCapture}
        onPointerCancelCapture={handlePointerEndCapture}
        onPointerDownCapture={handlePointerDownCapture}
        onPointerUpCapture={handlePointerEndCapture}
        onScroll={handleScroll}
        onTouchCancelCapture={handleTouchEndCapture}
        onTouchEndCapture={handleTouchEndCapture}
        onTouchMoveCapture={handleTouchMoveCapture}
        onTouchStartCapture={handleTouchStartCapture}
        onWheelCapture={handleWheelCapture}
        className={cn(
          // 原生滚动条按内容高度动态出现时会缩窄会话视口，导致消息与 composer
          // 横向跳动；稳定预留 gutter，让桌面与手机 Web 共用的滚动区宽度保持不变。
          // 只声明 overflow-y-auto 会让浏览器把横轴计算为 auto，宽内容会把
          // 整条 Conversation 撑出横向滚动；表格和代码块应由各自内部容器滚动。
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] [--markdown-table-layout-left-inset:16px] [--markdown-table-layout-right-inset:16px] max-md:[--markdown-table-layout-left-inset:8px] max-md:[--markdown-table-layout-right-inset:8px]",
          // 分享选择面板展开时改为 overflow-hidden：scrollTop 与 scrollbar-gutter 都保持不变，
          // 但原生滚动条、滚轮和键盘翻页都不再能移动背景，勾选目标不会漂走。
          backgroundScrollLocked && "!overflow-y-hidden",
          // Conversation turn map 覆盖 timeline 左侧 48px；表格增强滚动如果仍按
          // 普通 16px 边距借位，会有 32px 落到 turn map 下方，必须把完整占用计入左边界。
          turnNavigatorQueryRowIds.size >= 2 &&
            "@min-[864px]/conversation:[--markdown-table-layout-left-inset:48px]",
        )}
      >
        <div
          className={cn(
            // 固定 29dvh 顶部基准叠加大 Logo 后，欢迎区被挤到输入框旁。
            // 上区安全居中并独立滚动，下区让同一 composer 贴底，避免短窗口相互覆盖。
            centeredEmptyLayout
              ? "grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] justify-items-center"
              : "flex min-h-full flex-col",
            centeredEmptyLayout && (compactEmptyStateWithDock ? "px-3" : "px-4"),
          )}
          // session 切到 draft 时内容高度骤降，Chrome 会把子树里的
          // sticky composer 选作原生 scroll anchor，并在切回后覆盖 layout/RAF 恢复值。
          // V4 已自管 prepend、吸底和记忆锚点；和其它虚拟列表一致，应从内容子树禁用锚点候选。
          style={{ overflowAnchor: "none" }}
        >
          {/* 原因：空态与消息层及跨 sessionKey 容器不加 key 时，React 会原地复用旧 DOM，导致切草稿/切任务残留旧轮次与样式。 */}
          {isEmptyRegion ? (
            <div
              key={regionKeys.emptyRegionKey}
              data-v4-welcome-region={centeredEmptyLayout ? "true" : undefined}
              className={cn(
                centeredEmptyLayout
                  ? "flex min-h-0 w-full max-w-2xl justify-center self-stretch overflow-y-auto overscroll-contain py-4 [align-items:safe_center]"
                  : "min-h-0 flex-1",
                !centeredEmptyLayout && summaryPanelInlineOffsetClassName,
              )}
            >
              {emptyState}
            </div>
          ) : (
            <div
              key={regionKeys.messageLayerKey}
              ref={messageLayerRef}
              data-v4-timeline-message-layer="true"
              data-session-switching={switching ? "true" : undefined}
              className={switchAnim.messageLayerClassName}
            >
              {/*
               * headerSlot 必须落在被 mask 的消息层内、并套用与实时消息列相同的宽度类：
               * 放在消息层之外会既比正文宽、又从 sticky composer 下方透出来。
               */}
              {headerSlot ? (
                <div
                  key="header-slot"
                  ref={headerSlotRef}
                  data-v4-timeline-header-slot="true"
                  data-v4-timeline-content-column="true"
                  className={cn(
                    "relative mx-auto w-full shrink-0",
                    contentWidthClassName,
                    summaryPanelInlineOffsetClassName,
                  )}
                >
                  {headerSlot}
                </div>
              ) : null}
              <div
                key={regionKeys.virtualHistoryKey}
                ref={virtualHistoryRef}
                data-v4-timeline-virtual-history="true"
                data-v4-timeline-content-column="true"
                className={cn(
                  "relative mx-auto w-full shrink-0",
                  layoutTransitionClassName,
                  contentWidthClassName,
                  summaryPanelInlineOffsetClassName,
                )}
                // 正文异步增长时，absolute + 旧测量高度会让相邻轮次重叠。
                // 已挂载轮次使用文档流；两端仅为未挂载内容保留虚拟测量占位。
                style={{
                  paddingTop: Math.max(
                    0,
                    (virtualRows[0]?.start ?? headerSlotHeight) - headerSlotHeight,
                  ),
                  paddingBottom: Math.max(
                    0,
                    totalSize - ((virtualRows.at(-1)?.end ?? headerSlotHeight) - headerSlotHeight),
                  ),
                }}
              >
                {virtualRows.map((virtualRow) => {
                  const unit = virtualizedUnits[virtualRow.index];
                  if (!unit) return null;
                  const { className: enterClass, ...enterAttrs } = switchAnim.getEnterProps(
                    unit.key,
                  );
                  return (
                    <div
                      key={`${virtualRow.key}:${rowContext.logEpoch ?? ""}`}
                      ref={virtualizer.measureElement}
                      data-index={virtualRow.index}
                      data-v4-turn-unit="true"
                      data-v4-turn-unit-key={String(virtualRow.key)}
                      data-turn-id={unit.turnId}
                      className={cn("flow-root w-full", enterClass)}
                      {...enterAttrs}
                    >
                      <ConversationTurnGroup
                        unit={unit}
                        apiRetry={null}
                        context={renderRowContext}
                        onFork={onFork}
                        onRetry={onRetry}
                        onFeedbackChange={onFeedbackChange}
                        onEdit={onEdit}
                        shareSelection={shareSelection}
                      />
                    </div>
                  );
                })}
              </div>
              {liveUnit !== null && liveUnitIndex !== null
                ? (() => {
                    const { className: liveEnterClass, ...liveEnterAttrs } =
                      switchAnim.getEnterProps(liveUnit.key);
                    return (
                      <div
                        key={`${liveUnit.key}:${rowContext.logEpoch ?? ""}`}
                        ref={liveTailRef}
                        data-index={liveUnitIndex}
                        data-v4-running-live-tail="true"
                        data-v4-turn-unit="true"
                        data-turn-id={liveUnit.turnId}
                        data-v4-timeline-content-column="true"
                        className={cn(
                          "relative mx-auto w-full shrink-0",
                          layoutTransitionClassName,
                          contentWidthClassName,
                          summaryPanelInlineOffsetClassName,
                          liveEnterClass,
                        )}
                        {...liveEnterAttrs}
                      >
                        <ConversationTurnGroup
                          unit={liveUnit}
                          apiRetry={apiRetry}
                          context={renderRowContext}
                          onFork={onFork}
                          onRetry={onRetry}
                          onFeedbackChange={onFeedbackChange}
                          onEdit={onEdit}
                          shareSelection={shareSelection}
                        />
                        {imageGenerationPending &&
                        !liveUnit.assistantTextRows.some(
                          (row) => extractMarkdownArtifactImageRefs(row.text).length > 0,
                        ) ? (
                          <div className="px-4 pb-5 @md/conversation:px-6">
                            <GeneratedImagePlaceholder generating />
                          </div>
                        ) : null}
                      </div>
                    );
                  })()
                : null}
              {pendingGuides.length > 0 ? (
                <div
                  key="pending-guides"
                  data-v4-timeline-content-column="true"
                  className={cn(
                    "relative mx-auto w-full shrink-0",
                    contentWidthClassName,
                    summaryPanelInlineOffsetClassName,
                  )}
                >
                  <ConversationPendingGuideList
                    context={rowContext}
                    items={pendingGuides}
                    turnId={
                      liveUnit?.turnId ??
                      rows.at(-1)?.productTurnId ??
                      rows.at(-1)?.turnId ??
                      "pending-guide"
                    }
                  />
                </div>
              ) : null}
            </div>
          )}
          {bottomDock ? (
            <div
              ref={composerDockRef}
              data-v4-composer-dock="true"
              className={cn(
                // sticky dock 是 z-20 的全宽透明层，过去会盖住 z-10 rail
                // 在 composer 左侧留白内的按钮。外壳不接事件，只让实际内容列恢复命中。
                "pointer-events-none z-20 flex w-full justify-center",
                centeredEmptyLayout
                  ? "sticky bottom-0 self-end pb-[calc(1rem+env(safe-area-inset-bottom))]"
                  : "sticky bottom-0",
              )}
            >
              <div
                data-v4-composer-dock-content="true"
                className={cn(
                  "pointer-events-auto relative z-10 w-full shrink-0",
                  layoutTransitionClassName,
                  contentWidthClassName,
                  !centeredEmptyLayout && "px-4 pb-4",
                  !centeredEmptyLayout && summaryPanelInlineOffsetClassName,
                )}
              >
                <div data-v4-back-to-bottom-anchor="composer-dock" className="relative">
                  {backToBottomVisible ? (
                    <ConversationBackToBottomButton
                      // 分屏下 composer 属于滚动视口内的 sticky dock；按钮若挂在
                      // timeline 外层 absolute bottom，会相对整个 pane 落到 input 下方。
                      //
                      // 圆钮采用自己的居中定位；`pointer-events-auto` 保留：
                      // 它是"按钮点得动"唯一可断言的契约。
                      className="pointer-events-auto absolute bottom-full left-1/2 z-30 mb-2 -translate-x-1/2 shadow-sm"
                      label={intl.formatMessage({ id: "chat.scrollToBottom" })}
                      onClick={handleBackToBottom}
                    />
                  ) : null}
                  {bottomDock}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {backToBottomVisible && !bottomDock ? (
        <ConversationBackToBottomButton
          className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-sm"
          label={intl.formatMessage({ id: "chat.scrollToBottom" })}
          onClick={handleBackToBottom}
        />
      ) : null}
    </div>
  );
}

export const ConversationTimeline = memo(ConversationTimelineImpl);
