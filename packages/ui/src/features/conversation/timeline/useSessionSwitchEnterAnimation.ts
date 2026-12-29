import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import type { VirtualItem } from "@tanstack/react-virtual";
import {
  pruneDisconnectedVirtualizerElements,
  resolveSessionSwitchStaggerDelays,
} from "./conversationTimelineIsolation.js";

const LAYOUT_TRANSITION_CLASS =
  "transition-[width,max-width,transform] duration-150 ease-out @min-[1280px]/conversation:transition-[transform]";

/**
 * 协调会话切换时的整块错峰落位动画、脱离节点回收与冷切等待态 DOM inert 保护。
 * 仅在两个非草稿真实会话之间切换时武装一次，不干扰草稿首投、分页或同会话流式增量。
 */
export function useSessionSwitchEnterAnimation(params: {
  sessionKey: string;
  switching: boolean;
  isEmptyRegion: boolean;
  mountedRowsKey: string;
  messageLayerRef: RefObject<HTMLDivElement | null>;
  virtualizer: {
    scrollOffset: number | null;
    scrollRect: { height: number } | null;
    measureElement: (node: Element | null) => void;
  };
  virtualRows: readonly VirtualItem[];
  virtualizedUnits: readonly { key: string | number }[];
  liveUnitKey: string | null;
}): {
  layoutTransitionClassName: string | undefined;
  messageLayerClassName: string;
  getEnterProps: (unitKey: string | number) => {
    "data-session-switch-enter"?: "true";
    style?: CSSProperties;
    className?: string;
  };
} {
  const {
    sessionKey,
    switching,
    isEmptyRegion,
    mountedRowsKey,
    messageLayerRef,
    virtualizer,
    virtualRows,
    virtualizedUnits,
    liveUnitKey,
  } = params;
  const previousSessionKeyRef = useRef(sessionKey);
  const suppressLayoutTransition = previousSessionKeyRef.current !== sessionKey;
  const pendingRef = useRef<string | null>(null);
  const delaysRef = useRef<{ sessionKey: string; delays: Map<string, number> } | null>(null);
  if (suppressLayoutTransition) {
    const canAnimate = previousSessionKeyRef.current !== "draft" && sessionKey !== "draft";
    pendingRef.current = canAnimate ? sessionKey : null;
    delaysRef.current = null;
  }
  useLayoutEffect(() => {
    previousSessionKeyRef.current = sessionKey;
  }, [sessionKey]);
  useLayoutEffect(() => {
    // 原因：React 19 在 removeChild 前调 ref(null)，旧 turn 的 isConnected 仍为 true；
    // commit 后再清脱离节点，防止 elementsCache 与 ResizeObserver 滞留已卸载 DOM。
    pruneDisconnectedVirtualizerElements(virtualizer);
  }, [isEmptyRegion, mountedRowsKey, sessionKey, virtualizer]);
  useLayoutEffect(() => {
    const node = messageLayerRef.current;
    if (!node) return;
    // 冷切等待期间用 DOM inert 阻断焦点、键盘和点击穿透，配合 opacity 提示切换中。
    node.inert = switching;
    return () => {
      node.inert = false;
    };
  }, [switching, sessionKey, isEmptyRegion, messageLayerRef]);

  if (!switching && pendingRef.current === sessionKey && (virtualRows.length > 0 || liveUnitKey)) {
    const top = virtualizer.scrollOffset ?? 0;
    const height = virtualizer.scrollRect?.height ?? 0;
    const visibleKeys: string[] = [];
    if (height > 0) {
      const bottom = top + height;
      for (const row of virtualRows) {
        if (row.end > top && row.start < bottom) {
          const unit = virtualizedUnits[row.index];
          if (unit) visibleKeys.push(String(unit.key));
        }
      }
    }
    if (visibleKeys.length === 0) {
      // 首次挂载尚无 scrollRect 实测值时，优先错峰末尾可视候选（聊天默认贴底）。
      for (const row of virtualRows.slice(-6)) {
        const unit = virtualizedUnits[row.index];
        if (unit) visibleKeys.push(String(unit.key));
      }
    }
    delaysRef.current = {
      sessionKey,
      delays: resolveSessionSwitchStaggerDelays(visibleKeys, liveUnitKey),
    };
    pendingRef.current = null;
  }
  const activeDelays =
    delaysRef.current?.sessionKey === sessionKey ? delaysRef.current.delays : null;
  return {
    layoutTransitionClassName: suppressLayoutTransition ? undefined : LAYOUT_TRANSITION_CLASS,
    messageLayerClassName: switching
      ? "relative w-full flex-1 transition-opacity duration-150 [mask-repeat:no-repeat] [-webkit-mask-repeat:no-repeat] pointer-events-none opacity-45"
      : "relative w-full flex-1 transition-opacity duration-150 [mask-repeat:no-repeat] [-webkit-mask-repeat:no-repeat]",
    getEnterProps: (unitKey) => {
      const delayMs = activeDelays?.get(String(unitKey));
      if (delayMs === undefined) return {};
      return {
        "data-session-switch-enter": "true",
        className: "lcode-session-block-rise",
        style: { "--lcode-session-switch-delay": `${delayMs}ms` } as CSSProperties,
      };
    },
  };
}
