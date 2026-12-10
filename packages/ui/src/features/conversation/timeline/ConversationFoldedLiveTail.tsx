import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { AssistantTextRow } from "@lcode/shared/lcode-protocol-v4";
import { useWindowVisualActive } from "@/shared/hooks/useForegroundNow.js";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
  type ScrollMaskState,
} from "@/features/composer/mentions/components/scrollMask.js";
import {
  advanceFoldedLiveTailHighWater,
  EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER,
  FOLDED_NARRATION_OVERFLOW_EPSILON_PX,
  IDLE_FOLDED_NARRATION_ROLL_STATE,
  stepFoldedNarrationRoll,
  type FoldedLiveTailHighWaterState,
  type FoldedNarrationRollState,
} from "./foldedLiveTailModel.js";

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    query.addListener(update);
    return () => query.removeListener(update);
  }, []);

  return reduced;
}

function hasActiveSelectionInside(container: HTMLElement): boolean {
  const selection = container.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed) return false;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  return Boolean((anchor && container.contains(anchor)) || (focus && container.contains(focus)));
}

/**
 * 折叠运行态最新过程旁白的 3 行动态滚屏视口（无内嵌滚动条）。
 *
 * 根因：过程旁白无上限时会反复在 1~6 行间撑高回落牵动页面；若改为内部手动滑动区，用户
 * 需要主动移入滑动才能看到第 4 行以后的内容。
 * 修复依据：外层固定 max-h-[5.5em] + overflow-hidden（不显示滚动条、不拦截主时间线滚轮），
 * 内层仅靠 GPU 合成属性 translate3d/opacity 驱动自动纵向滚屏：流式增长平滑跟底，停留期间
 * 自动按舒适阅读速率滚屏展示完整内容；悬停/选字/失焦暂停，reduced-motion 禁用连续动画。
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
    const isWindowActive = useWindowVisualActive();
    const reducedMotion = usePrefersReducedMotion();

    const viewportRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);
    const rollStateRef = useRef<FoldedNarrationRollState>(IDLE_FOLDED_NARRATION_ROLL_STATE);
    const lastRowIdRef = useRef(rowId);
    const lastTickAtRef = useRef<number | null>(null);
    const hoveredRef = useRef(false);
    const selectedInsideRef = useRef(false);
    const rafIdRef = useRef<number | null>(null);
    const timerIdRef = useRef<number | null>(null);
    const streamingRef = useRef(streaming);
    streamingRef.current = streaming;
    const windowActiveRef = useRef(isWindowActive);
    windowActiveRef.current = isWindowActive;
    const reducedMotionRef = useRef(reducedMotion);
    reducedMotionRef.current = reducedMotion;

    const [scrollMaskState, setScrollMaskState] =
      useState<ScrollMaskState>(EMPTY_SCROLL_MASK_STATE);

    const clearScheduled = useCallback(() => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (timerIdRef.current !== null) {
        window.clearTimeout(timerIdRef.current);
        timerIdRef.current = null;
      }
    }, []);

    const applyVisualState = useCallback(
      (
        next: FoldedNarrationRollState,
        viewportNode: HTMLDivElement,
        contentNode: HTMLDivElement,
        viewportHeight: number,
        contentHeight: number,
        paused: boolean,
      ) => {
        const maxOffset = Math.max(0, contentHeight - viewportHeight);
        const overflowing = maxOffset > FOLDED_NARRATION_OVERFLOW_EPSILON_PX;
        const moving =
          overflowing &&
          !paused &&
          (next.phase === "rollingDown" ||
            next.phase === "streamingFollow" ||
            next.phase === "fadingOut" ||
            next.phase === "fadingIn");
        contentNode.style.transform =
          next.offsetPx > 0.25 ? `translate3d(0, -${next.offsetPx.toFixed(2)}px, 0)` : "";
        contentNode.style.opacity = next.opacity < 0.999 ? next.opacity.toFixed(3) : "";
        contentNode.style.willChange = moving ? "transform, opacity" : "";
        viewportNode.dataset.narrationOverflow = overflowing ? "true" : "false";
        viewportNode.dataset.narrationRollPhase = next.phase;

        const nextMask = resolveVerticalScrollMaskState({
          clientHeight: viewportHeight,
          scrollHeight: contentHeight,
          scrollTop: next.offsetPx,
        });
        setScrollMaskState((current) =>
          current.showTop === nextMask.showTop && current.showBottom === nextMask.showBottom
            ? current
            : nextMask,
        );
      },
      [],
    );

    const runTickRef = useRef<(nowMs: number, resetClock?: boolean) => void>(() => {});
    runTickRef.current = (nowMs: number, resetClock = false) => {
      clearScheduled();
      const viewportNode = viewportRef.current;
      const contentNode = contentRef.current;
      if (!viewportNode || !contentNode) return;

      const viewportHeight = viewportNode.clientHeight;
      const contentHeight = Math.max(contentNode.offsetHeight, contentNode.scrollHeight);
      const maxOffsetPx = Math.max(0, contentHeight - viewportHeight);
      const paused =
        !windowActiveRef.current || hoveredRef.current || hasActiveSelectionInside(viewportNode);

      if (paused) {
        lastTickAtRef.current = null;
        const clampedOffset = Math.max(0, Math.min(maxOffsetPx, rollStateRef.current.offsetPx));
        // 若恰好在淡出/淡入瞬间暂停（悬停/失焦/选字），恢复满不透明度便于阅读与复制。
        const pausedState: FoldedNarrationRollState = {
          ...rollStateRef.current,
          offsetPx: clampedOffset,
          opacity: 1,
        };
        rollStateRef.current = pausedState;
        applyVisualState(
          pausedState,
          viewportNode,
          contentNode,
          viewportHeight,
          contentHeight,
          true,
        );
        return;
      }

      const dtMs =
        resetClock || lastTickAtRef.current === null
          ? 0
          : Math.max(0, nowMs - lastTickAtRef.current);
      lastTickAtRef.current = nowMs;

      const { state: next, wakeAfterMs } = stepFoldedNarrationRoll(rollStateRef.current, {
        dtMs,
        maxOffsetPx,
        streaming: streamingRef.current,
        reducedMotion: reducedMotionRef.current,
      });
      rollStateRef.current = next;
      applyVisualState(next, viewportNode, contentNode, viewportHeight, contentHeight, false);

      if (wakeAfterMs === null) {
        return;
      }
      if (wakeAfterMs === 0) {
        rafIdRef.current = window.requestAnimationFrame((frameNow) => {
          rafIdRef.current = null;
          runTickRef.current(frameNow);
        });
        return;
      }
      timerIdRef.current = window.setTimeout(() => {
        timerIdRef.current = null;
        runTickRef.current(performance.now());
      }, wakeAfterMs);
    };

    const kick = useCallback((resetClock = false) => {
      runTickRef.current(performance.now(), resetClock);
    }, []);

    useLayoutEffect(() => {
      if (lastRowIdRef.current !== rowId) {
        lastRowIdRef.current = rowId;
        rollStateRef.current = IDLE_FOLDED_NARRATION_ROLL_STATE;
        lastTickAtRef.current = null;
      }
      kick();
    }, [rowId, streaming, textLength, isWindowActive, reducedMotion, kick]);

    useEffect(() => {
      const viewportNode = viewportRef.current;
      const contentNode = contentRef.current;
      if (!viewportNode || !contentNode) return;
      const doc = viewportNode.ownerDocument;
      const handleSelectionChange = () => {
        const selected = hasActiveSelectionInside(viewportNode);
        if (selected === selectedInsideRef.current) return;
        selectedInsideRef.current = selected;
        kick(true);
      };
      doc.addEventListener("selectionchange", handleSelectionChange);

      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => kick());
        observer.observe(viewportNode);
        observer.observe(contentNode);
      }

      return () => {
        clearScheduled();
        doc.removeEventListener("selectionchange", handleSelectionChange);
        observer?.disconnect();
      };
    }, [clearScheduled, kick]);

    const handlePointerEnter = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== "mouse") return;
        hoveredRef.current = true;
        kick(true);
      },
      [kick],
    );

    const handlePointerLeave = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== "mouse") return;
        hoveredRef.current = false;
        kick(true);
      },
      [kick],
    );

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
        ref={viewportRef}
        data-testid="conversation-folded-live-narration"
        data-narration-scroll-mask={scrollMaskData}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        style={getVerticalScrollMaskStyle(scrollMaskState)}
        className="max-h-[5.5em] min-w-0 overflow-hidden text-ui-base"
      >
        <div
          ref={contentRef}
          data-testid="conversation-folded-live-narration-track"
          className="min-w-0"
        >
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
