import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AssistantTextRow } from "@lcode/shared/lcode-protocol-v4";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
  type ScrollMaskState,
} from "@/mentions/components/scrollMask.js";
import {
  advanceFoldedLiveTailHighWater,
  EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER,
  type FoldedLiveTailHighWaterState,
} from "./foldedLiveTailModel.js";

const NARRATION_BOTTOM_LOCK_DISTANCE_PX = 2;

/**
 * 折叠运行态最新过程旁白的 3 行上限视口。
 *
 * 根因：过程旁白无高度上限时，3~6 行长旁白与 1 行短旁白交替会把整条时间线大幅顶起再回落。
 * 修复依据：按 MessageResponse 的 leading-[1.75] 将视口封顶在 5.5em（含行内代码芯片完整容纳 3 行，
 * 随应用字号缩放）；超出 3 行时内部纵向可滚（不设 overscroll-contain，触边自动交还主时间线）并配渐隐遮罩。
 */
export const ConversationFoldedNarrationViewport = memo(
  function ConversationFoldedNarrationViewport({
    row,
    children,
  }: {
    row: Pick<AssistantTextRow, "rowId" | "state" | "text">;
    children: ReactNode;
  }) {
    const rowId = row.rowId;
    const streaming = row.state === "streaming";
    const textLength = row.text.length;
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);
    const autoFollowBottomRef = useRef(streaming);
    const lastRowIdRef = useRef(rowId);
    const [scrollMaskState, setScrollMaskState] =
      useState<ScrollMaskState>(EMPTY_SCROLL_MASK_STATE);

    const updateScrollMaskState = useCallback(() => {
      const node = scrollRef.current;
      if (!node) {
        setScrollMaskState(EMPTY_SCROLL_MASK_STATE);
        return;
      }
      setScrollMaskState(
        resolveVerticalScrollMaskState({
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
          scrollTop: node.scrollTop,
        }),
      );
    }, []);

    const syncScrollPosition = useCallback(() => {
      const node = scrollRef.current;
      if (!node) return;
      if (streaming && autoFollowBottomRef.current) {
        node.scrollTop = node.scrollHeight;
      }
      updateScrollMaskState();
    }, [streaming, updateScrollMaskState]);

    const handleScroll = useCallback(() => {
      const node = scrollRef.current;
      if (!node) return;
      const distanceToBottom = Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop);
      autoFollowBottomRef.current = distanceToBottom <= NARRATION_BOTTOM_LOCK_DISTANCE_PX;
      updateScrollMaskState();
    }, [updateScrollMaskState]);

    useEffect(() => {
      const node = scrollRef.current;
      if (lastRowIdRef.current !== rowId) {
        lastRowIdRef.current = rowId;
        autoFollowBottomRef.current = streaming;
        if (node && !streaming) {
          node.scrollTop = 0;
        }
      }
      syncScrollPosition();
    }, [rowId, streaming, textLength, syncScrollPosition]);

    useEffect(() => {
      const scrollNode = scrollRef.current;
      if (!scrollNode || typeof ResizeObserver === "undefined") {
        syncScrollPosition();
        return;
      }
      syncScrollPosition();
      const observer = new ResizeObserver(syncScrollPosition);
      observer.observe(scrollNode);
      if (contentRef.current) {
        observer.observe(contentRef.current);
      }
      return () => observer.disconnect();
    }, [syncScrollPosition]);

    const scrollMaskData =
      scrollMaskState.showTop && scrollMaskState.showBottom
        ? "both"
        : scrollMaskState.showTop
          ? "top"
          : scrollMaskState.showBottom
            ? "bottom"
            : "none";

    return (
      <div
        ref={scrollRef}
        data-testid="conversation-folded-live-narration"
        data-narration-scroll-mask={scrollMaskData}
        onScroll={handleScroll}
        style={getVerticalScrollMaskStyle(scrollMaskState)}
        className="max-h-[5.5em] min-w-0 overflow-y-auto text-ui-base"
      >
        <div ref={contentRef} className="min-w-0">
          {children}
        </div>
      </div>
    );
  },
);

/**
 * 折叠运行态单轮高水位锁容器。
 *
 * 采用「外层 minHeight + 内层 contentRef 自然高度」双层结构，避免 ResizeObserver 测到自身
 * minHeight 形成反馈环；仅在 active（running && !open && !reviewing）时锁定本轮最大高度，
 * 终态或展开后立刻归零释放。
 */
export function ConversationFoldedLiveTail({
  scopeKey,
  active,
  narration,
  status,
}: {
  scopeKey: string;
  active: boolean;
  narration?: ReactNode;
  status?: ReactNode;
}) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [highWater, setHighWater] = useState<FoldedLiveTailHighWaterState>(
    EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER,
  );
  const highWaterRef = useRef(highWater);
  highWaterRef.current = highWater;

  const effectiveHighWaterPx =
    active && highWater.scopeKey === scopeKey ? highWater.highWaterPx : 0;
  const hasContent = Boolean(narration || status);

  const commitMeasurement = useCallback(
    (widthPx: number, heightPx: number) => {
      const next = advanceFoldedLiveTailHighWater(highWaterRef.current, {
        scopeKey,
        active,
        widthPx,
        heightPx,
      });
      if (next === highWaterRef.current) return;
      highWaterRef.current = next;
      if (outerRef.current) {
        outerRef.current.style.minHeight =
          active && next.highWaterPx > 0 ? `${next.highWaterPx}px` : "";
      }
      setHighWater(next);
    },
    [active, scopeKey],
  );

  useLayoutEffect(() => {
    if (!active) {
      commitMeasurement(0, 0);
      return;
    }
    const contentNode = contentRef.current;
    if (!contentNode) return;

    const measure = () => {
      const rect = contentNode.getBoundingClientRect();
      commitMeasurement(rect.width, rect.height);
    };
    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const box = entry?.borderBoxSize?.[0];
      if (box && Number.isFinite(box.inlineSize) && Number.isFinite(box.blockSize)) {
        commitMeasurement(box.inlineSize, box.blockSize);
        return;
      }
      measure();
    });
    observer.observe(contentNode);
    return () => observer.disconnect();
  }, [active, commitMeasurement, hasContent]);

  if (!hasContent && effectiveHighWaterPx <= 0) {
    return null;
  }

  return (
    <div
      ref={outerRef}
      data-testid="conversation-folded-live-tail"
      data-high-water-active={active ? "true" : "false"}
      style={effectiveHighWaterPx > 0 ? { minHeight: `${effectiveHighWaterPx}px` } : undefined}
      className="flex min-w-0 flex-col"
    >
      <div ref={contentRef} className="flex min-w-0 flex-col gap-5">
        {narration}
        {status}
      </div>
    </div>
  );
}
