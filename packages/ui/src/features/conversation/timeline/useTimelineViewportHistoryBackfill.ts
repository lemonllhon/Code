import { useCallback, useEffect, useRef, type RefObject } from "react";
import { PROTOCOL_V4_LIMITS } from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";
import {
  VIEWPORT_BACKFILL_MAX_PAGES,
  VIEWPORT_BACKFILL_MAX_WINDOW_ROWS,
} from "./conversationWindowBudget.js";

/** 允许 24px 余量，避免亚像素与单行间距抖动误触或漏触视口补齐。 */
export const VIEWPORT_BACKFILL_SLACK_PX = 24;

export interface ViewportHistoryBackfillDecisionInput {
  canLoadOlder: boolean;
  loadingOlder: boolean;
  switching: boolean;
  backgroundScrollLocked: boolean;
  centeredEmptyLayout: boolean;
  following: boolean;
  hasPendingDetachedRestore: boolean;
  rowCount: number;
  windowRowLength: number;
  viewportHeight: number;
  contentHeight: number;
  pagesRequested: number;
  firstRowId: number | null;
  lastRequestedFirstRowId: number | null;
}

/**
 * 纯函数判断是否应自动补拉一页更早历史来填满视口。
 *
 * 根因：折叠多步执行卡将 100+ 行压缩为 ~216px 卡片，单轮或少数折叠轮总高常低于视口，
 * 下半屏留出大块空白且无滚动条提示上方仍有历史。
 * 修复依据：仅在贴底跟随、有更早历史且实际 DOM 内容不足一屏时，按页数（≤3 页）与窗口行数
 * （<760 行）双预算有界补拉；若上次补拉未使首行 rowId 前移则立即收敛防死循环。
 */
export function shouldRequestViewportHistoryBackfill(
  input: ViewportHistoryBackfillDecisionInput,
): boolean {
  if (
    !input.canLoadOlder ||
    input.loadingOlder ||
    input.switching ||
    input.backgroundScrollLocked ||
    input.centeredEmptyLayout ||
    !input.following ||
    input.hasPendingDetachedRestore ||
    input.rowCount <= 0
  ) {
    return false;
  }
  if (
    !Number.isFinite(input.viewportHeight) ||
    input.viewportHeight <= 0 ||
    !Number.isFinite(input.contentHeight)
  ) {
    return false;
  }
  if (input.windowRowLength >= VIEWPORT_BACKFILL_MAX_WINDOW_ROWS) {
    return false;
  }
  if (input.pagesRequested >= VIEWPORT_BACKFILL_MAX_PAGES) {
    return false;
  }
  if (
    input.lastRequestedFirstRowId !== null &&
    input.firstRowId === input.lastRequestedFirstRowId
  ) {
    return false;
  }
  return input.contentHeight <= input.viewportHeight + VIEWPORT_BACKFILL_SLACK_PX;
}

export function useSingleFlightLoadOlder(params: {
  canLoadOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder?: (limit?: number) => Promise<void> | void;
}) {
  const latestRef = useRef(params);
  latestRef.current = params;
  const inFlightRef = useRef(false);
  const tokenRef = useRef(0);

  const trigger = useCallback((limit?: number) => {
    const { canLoadOlder, loadingOlder, onLoadOlder } = latestRef.current;
    if (!canLoadOlder || loadingOlder || inFlightRef.current || !onLoadOlder) return;
    inFlightRef.current = true;
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    const release = () => {
      if (tokenRef.current === token) inFlightRef.current = false;
    };
    try {
      void Promise.resolve(onLoadOlder(limit)).finally(release);
    } catch (error) {
      release();
      throw error;
    }
  }, []);

  const reset = useCallback(() => {
    tokenRef.current += 1;
    inFlightRef.current = false;
  }, []);

  return { latestRef, inFlightRef, trigger, reset };
}

export function useTimelineViewportHistoryBackfill(params: {
  sessionKey: string;
  logEpoch?: string;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  switching: boolean;
  backgroundScrollLocked: boolean;
  centeredEmptyLayout: boolean;
  rowCount: number;
  windowRowLength: number;
  firstRowId: number | null;
  totalSize: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  messageLayerRef: RefObject<HTMLDivElement | null>;
  liveTailRef: RefObject<HTMLDivElement | null>;
  followingRef: RefObject<boolean>;
  hasPendingDetachedRestoreRef: RefObject<unknown>;
  isLoadOlderInFlightRef: RefObject<boolean>;
  hasOnLoadOlder: boolean;
  onBackfillPage: (limit: number) => void;
}): void {
  const {
    sessionKey,
    logEpoch,
    canLoadOlder,
    loadingOlder,
    switching,
    backgroundScrollLocked,
    centeredEmptyLayout,
    rowCount,
    windowRowLength,
    firstRowId,
    totalSize,
    scrollRef,
    messageLayerRef,
    liveTailRef,
    followingRef,
    hasPendingDetachedRestoreRef,
    isLoadOlderInFlightRef,
    hasOnLoadOlder,
    onBackfillPage,
  } = params;
  const scopeKey = `${sessionKey}:${logEpoch ?? ""}`;
  const budgetRef = useRef<{
    scopeKey: string;
    pagesRequested: number;
    lastRequestedFirstRowId: number | null;
  }>({
    scopeKey,
    pagesRequested: 0,
    lastRequestedFirstRowId: null,
  });
  if (budgetRef.current.scopeKey !== scopeKey) {
    budgetRef.current = { scopeKey, pagesRequested: 0, lastRequestedFirstRowId: null };
  }

  const latestRef = useRef({
    canLoadOlder,
    loadingOlder,
    switching,
    backgroundScrollLocked,
    centeredEmptyLayout,
    rowCount,
    windowRowLength,
    firstRowId,
    hasOnLoadOlder,
    onBackfillPage,
  });
  latestRef.current = {
    canLoadOlder,
    loadingOlder,
    switching,
    backgroundScrollLocked,
    centeredEmptyLayout,
    rowCount,
    windowRowLength,
    firstRowId,
    hasOnLoadOlder,
    onBackfillPage,
  };

  useEffect(() => {
    const scrollElement = scrollRef.current;
    if (!scrollElement || !canLoadOlder || !hasOnLoadOlder || centeredEmptyLayout) return;

    let frameId: number | null = null;
    const evaluate = () => {
      frameId = null;
      const element = scrollRef.current;
      const current = latestRef.current;
      if (!element || !current.hasOnLoadOlder || isLoadOlderInFlightRef.current) return;
      const budget = budgetRef.current;
      if (
        !shouldRequestViewportHistoryBackfill({
          canLoadOlder: current.canLoadOlder,
          loadingOlder: current.loadingOlder,
          switching: current.switching,
          backgroundScrollLocked: current.backgroundScrollLocked,
          centeredEmptyLayout: current.centeredEmptyLayout,
          following: followingRef.current,
          hasPendingDetachedRestore: hasPendingDetachedRestoreRef.current !== null,
          rowCount: current.rowCount,
          windowRowLength: current.windowRowLength,
          viewportHeight: element.clientHeight,
          contentHeight: element.scrollHeight,
          pagesRequested: budget.pagesRequested,
          firstRowId: current.firstRowId,
          lastRequestedFirstRowId: budget.lastRequestedFirstRowId,
        })
      ) {
        return;
      }
      budget.pagesRequested += 1;
      budget.lastRequestedFirstRowId = current.firstRowId;
      logger.debug("[v4-timeline] 折叠态视口内容不足一屏，自动有界补拉更早历史", {
        clientHeight: element.clientHeight,
        firstRowId: current.firstRowId,
        pagesRequested: budget.pagesRequested,
        scrollHeight: element.scrollHeight,
        windowRowLength: current.windowRowLength,
      });
      current.onBackfillPage(PROTOCOL_V4_LIMITS.rowsRangeMaxLimit);
    };

    const schedule = () => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(evaluate);
    };

    schedule();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(schedule);
      observer.observe(scrollElement);
      if (messageLayerRef.current) observer.observe(messageLayerRef.current);
      if (liveTailRef.current) observer.observe(liveTailRef.current);
    }

    return () => {
      observer?.disconnect();
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [
    backgroundScrollLocked,
    canLoadOlder,
    centeredEmptyLayout,
    firstRowId,
    followingRef,
    hasOnLoadOlder,
    hasPendingDetachedRestoreRef,
    isLoadOlderInFlightRef,
    liveTailRef,
    loadingOlder,
    messageLayerRef,
    rowCount,
    scopeKey,
    scrollRef,
    switching,
    totalSize,
    windowRowLength,
  ]);
}
