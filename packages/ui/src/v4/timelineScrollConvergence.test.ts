import assert from "node:assert/strict";
import test from "node:test";
import { Virtualizer } from "@tanstack/virtual-core";
import {
  createStickToBottomConvergenceState,
  isProgrammaticTimelineScroll,
  resetStickToBottomConvergence,
  shouldAllowMountedRowsStickToBottom,
  shouldDispatchScrollObserverSync,
  type StickToBottomEpoch,
} from "./timelineScrollConvergence.js";

test("同纪元内 mountedRowsKey 重复回访会被立即阻断，测高或内容变化开启新纪元后恢复贴底", () => {
  const state = createStickToBottomConvergenceState();
  const rowsA = [{ rowId: 1 }];
  const epoch1: StickToBottomEpoch = {
    sessionKey: "sess-1",
    rows: rowsA,
    rowCount: 34,
    totalSize: 2448,
    headerSlotHeight: 0,
    pendingGuideKey: "",
  };

  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch1, "23:..:33"), true);
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch1, "22:..:33"), true);
  // 震荡回访 A -> B -> A 必须立即阻断
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch1, "23:..:33"), false);
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch1, "22:..:33"), false);

  // ResizeObserver 落入真实高度推进 totalSize 后，开启新纪元允许最终贴底
  const epoch2: StickToBottomEpoch = { ...epoch1, totalSize: 3120 };
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch2, "23:..:33"), true);
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch2, "23:..:33"), false);

  // 显式重置（会话切换 / 用户手动滚动 / 点回到底部）后恢复允许
  resetStickToBottomConvergence(state);
  assert.equal(shouldAllowMountedRowsStickToBottom(state, epoch2, "23:..:33"), true);
});

test("仅当 virtualizer scrollOffset 缺失或与真实 scrollTop 偏差 >= 1px 时补发观察者同步", () => {
  assert.equal(shouldDispatchScrollObserverSync(null, 0), true);
  assert.equal(shouldDispatchScrollObserverSync(100, 100.4), false);
  assert.equal(shouldDispatchScrollObserverSync(100, 101), true);
  assert.equal(shouldDispatchScrollObserverSync(100, 99), true);
  assert.equal(shouldDispatchScrollObserverSync(100, Number.NaN), false);
});

test("合成观察者同步 scroll 在 markProgrammaticScroll rAF 已先清空时仍归类为 programmatic，真实用户移动则优先归类为 user", () => {
  assert.equal(
    isProgrammaticTimelineScroll({
      hasProgrammaticFrame: false,
      dispatchingObserverSync: true,
      actualScrollTop: 1200,
      lastObservedScrollTop: 1200.4,
    }),
    true,
  );
  assert.equal(
    isProgrammaticTimelineScroll({
      hasProgrammaticFrame: false,
      dispatchingObserverSync: true,
      actualScrollTop: 1180,
      lastObservedScrollTop: 1200,
    }),
    false,
  );
  assert.equal(
    isProgrammaticTimelineScroll({
      hasProgrammaticFrame: true,
      dispatchingObserverSync: false,
      actualScrollTop: 500,
      lastObservedScrollTop: 500,
    }),
    true,
  );
  assert.equal(
    isProgrammaticTimelineScroll({
      hasProgrammaticFrame: false,
      dispatchingObserverSync: false,
      actualScrollTop: 500,
      lastObservedScrollTop: 500,
    }),
    false,
  );
});

test("真实 @tanstack/virtual-core 在未测量混合高度边界下不会进入微任务饥饿或无限震荡", async () => {
  // 复现真实会话结构：34 轮，尾部 25..33 多为紧凑轮次，上方 16..20 穿插高图文轮次；
  // estimateSize=72、overscan=8、viewport=1000 在旧实现（queueMicrotask + 无收敛守卫）下会形成
  // [23..33] <-> [22..33] 无限微任务死循环并彻底饿死 setTimeout 宏任务。
  const count = 34;
  const viewport = 1000;
  const actualHeights = Array.from({ length: count }, (_, index) => {
    if (index === 0) return 900;
    if (index === 2 || index === 4 || index === 7) return 520;
    if (index === 5) return 750;
    if (index === 8) return 500;
    if (index === 16 || index === 17) return 400;
    if (index === 18) return 780;
    if (index === 20) return 520;
    if (index === 28) return 380;
    if (index === 32 || index === 33) return 190;
    return 85;
  });

  let scrollTop = 0;
  let scrollHeight = 0;
  let mountedRowsKey = "";
  let lastTotalSize = -1;
  let scrollListeners: Array<() => void> = [];
  let pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let renderCount = 0;
  let stickToBottomCount = 0;
  const convergence = createStickToBottomConvergenceState();
  const rowsRef: readonly unknown[] = [];

  const fakeWindow = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0) as unknown as number,
    cancelAnimationFrame: (id: number) =>
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    performance: { now: () => Date.now() },
  };

  const element = {
    get offsetWidth() {
      return 900;
    },
    get offsetHeight() {
      return viewport;
    },
    get clientHeight() {
      return viewport;
    },
    get scrollHeight() {
      return scrollHeight;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      scrollTop = Math.max(0, Math.min(Math.max(0, scrollHeight - viewport), value));
    },
    ownerDocument: { defaultView: fakeWindow },
    addEventListener(type: string, listener: () => void) {
      if (type === "scroll") scrollListeners.push(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      scrollListeners = scrollListeners.filter((candidate) => candidate !== listener);
    },
    dispatchEvent(event: { type: string }) {
      if (event.type === "scroll") {
        for (const listener of scrollListeners.slice()) listener();
      }
    },
    scrollTo({ top }: { top?: number }) {
      if (typeof top === "number") element.scrollTop = top;
    },
  };

  const scrollElement = element as unknown as HTMLElement;
  let virtualizer!: Virtualizer<HTMLElement, Element>;
  const notifyScrollObserversAfterCommit = () => {
    if (pendingSyncTimer !== null) {
      clearTimeout(pendingSyncTimer);
    }
    // 模拟单实例合并的 requestAnimationFrame（宏任务/帧边界调度，不进入微任务闭环）。
    pendingSyncTimer = setTimeout(() => {
      pendingSyncTimer = null;
      if (!shouldDispatchScrollObserverSync(virtualizer.scrollOffset, element.scrollTop)) {
        return;
      }
      element.dispatchEvent({ type: "scroll" });
    }, 0);
  };

  const scrollToBottom = () => {
    stickToBottomCount += 1;
    element.scrollTop = element.scrollHeight;
    notifyScrollObserversAfterCommit();
  };

  const render = () => {
    renderCount += 1;
    const virtualRows = virtualizer.getVirtualItems();
    const totalSize = virtualizer.getTotalSize();
    const nextMountedRowsKey = virtualRows.map((row) => String(row.key)).join(":");
    const paddingTop = Math.max(0, virtualRows[0]?.start ?? 0);
    const paddingBottom = Math.max(0, totalSize - (virtualRows.at(-1)?.end ?? 0));
    scrollHeight =
      paddingTop +
      virtualRows.reduce((sum, row) => sum + actualHeights[row.index]!, 0) +
      paddingBottom +
      120;

    if (nextMountedRowsKey !== mountedRowsKey || totalSize !== lastTotalSize) {
      mountedRowsKey = nextMountedRowsKey;
      lastTotalSize = totalSize;
      if (
        shouldAllowMountedRowsStickToBottom(
          convergence,
          {
            sessionKey: "sess-mixed",
            rows: rowsRef,
            rowCount: count,
            totalSize,
            headerSlotHeight: 0,
            pendingGuideKey: "",
          },
          nextMountedRowsKey,
        )
      ) {
        scrollToBottom();
      }
    }
  };

  virtualizer = new Virtualizer<HTMLElement, Element>({
    count,
    getScrollElement: () => scrollElement,
    estimateSize: () => 72,
    overscan: 8,
    getItemKey: (index) => `turn-${index}`,
    observeElementRect: (_instance, cb) => {
      cb({ width: 900, height: viewport });
      return () => {};
    },
    observeElementOffset: (_instance, cb) => {
      const handler = () => cb(element.scrollTop, true);
      element.addEventListener("scroll", handler);
      return () => element.removeEventListener("scroll", handler);
    },
    scrollToFn: (offset, { adjustments = 0 }) => {
      element.scrollTop = offset + adjustments;
    },
    onChange: () => {
      // useFlushSync: false -> 通过异步重渲染落地，不在 scroll 事件里同步嵌套提交
      queueMicrotask(render);
    },
  });

  const unmount = virtualizer._didMount();
  virtualizer._willUpdate();
  render();
  virtualizer.measure();
  scrollToBottom();

  // 宏任务必须正常推进且在极少帧内收敛（旧实现会在此前永久卡死于微任务队列）
  let macrotaskHeartbeats = 0;
  for (let tick = 0; tick < 8; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    macrotaskHeartbeats += 1;
  }
  assert.equal(macrotaskHeartbeats, 8);
  assert.ok(renderCount <= 12, `预期在未测量态快速收敛，实际渲染次数=${renderCount}`);
  assert.ok(stickToBottomCount <= 6, `预期贴底次数有界，实际=${stickToBottomCount}`);

  // 随后启用 ResizeObserver 回报已挂载轮次的真实高度，最终应稳定贴底且不再震荡
  let resizeObserverEnabled = false;
  const flushResizeObserver = () => {
    if (!resizeObserverEnabled) return;
    for (const item of virtualizer.getVirtualItems()) {
      const realHeight = actualHeights[item.index]!;
      if (virtualizer.itemSizeCache.get(item.key) !== realHeight) {
        virtualizer.resizeItem(item.index, realHeight);
      }
    }
  };
  resizeObserverEnabled = true;
  for (let frame = 0; frame < 6; frame += 1) {
    flushResizeObserver();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const rendersAfterMeasure = renderCount;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(renderCount, rendersAfterMeasure, "测高收敛后不得继续震荡重渲染");
  assert.ok(
    Math.abs(element.scrollHeight - viewport - element.scrollTop) <= 1,
    `最终应稳定贴底: scrollTop=${element.scrollTop}, max=${element.scrollHeight - viewport}`,
  );
  if (pendingSyncTimer !== null) clearTimeout(pendingSyncTimer);
  unmount();
});
