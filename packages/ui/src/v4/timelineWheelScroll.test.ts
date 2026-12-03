import assert from "node:assert/strict";
import test from "node:test";
import {
  canScrollElementInDirection,
  resolveDampedTimelineWheelDelta,
  TimelineWheelDampingController,
} from "./timelineWheelScroll.js";

test("离散鼠标滚轮单格（48–360px 或 DOM_DELTA_LINE）按 0.55 阻尼收敛，触控板与超大跳转保持原生", () => {
  // Windows 默认鼠标单格 100px / 120px / 200px
  assert.equal(
    resolveDampedTimelineWheelDelta({
      deltaY: 100,
      deltaX: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    }),
    55,
  );
  assert.equal(
    resolveDampedTimelineWheelDelta({
      deltaY: -120,
      deltaX: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    }),
    -66,
  );
  assert.equal(
    resolveDampedTimelineWheelDelta({
      deltaY: 200,
      deltaX: 0,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    }),
    110,
  );

  // DOM_DELTA_LINE（3 行 × 32px × 0.55 = 52.8px）
  assert.ok(
    Math.abs(
      (resolveDampedTimelineWheelDelta({
        deltaY: 3,
        deltaX: 0,
        deltaMode: 1,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      }) ?? 0) - 52.8,
    ) < 0.01,
  );

  // 触控板精细增量（< 48px）与大跨度跳转（> 360px / DOM_DELTA_PAGE）保持原生
  for (const input of [
    { deltaY: 12, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false },
    { deltaY: -47, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false },
    { deltaY: 520, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false },
    { deltaY: -100_000, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false },
    { deltaY: 1, deltaX: 0, deltaMode: 2, ctrlKey: false, metaKey: false, shiftKey: false },
    { deltaY: 100, deltaX: 0, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false },
    { deltaY: 100, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: true, shiftKey: false },
    { deltaY: 100, deltaX: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: true },
    { deltaY: 60, deltaX: 120, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false },
  ]) {
    assert.equal(resolveDampedTimelineWheelDelta(input), null, JSON.stringify(input));
  }
});

test("canScrollElementInDirection 在顶/底边界放行原生事件，平滑控制器准确收敛且支持即时打断与反向清零", () => {
  assert.equal(
    canScrollElementInDirection({ scrollTop: 0, clientHeight: 800, scrollHeight: 2000 }, -55),
    false,
  );
  assert.equal(
    canScrollElementInDirection({ scrollTop: 1200, clientHeight: 800, scrollHeight: 2000 }, 55),
    false,
  );
  assert.equal(
    canScrollElementInDirection({ scrollTop: 300, clientHeight: 800, scrollHeight: 2000 }, -55),
    true,
  );

  let nowMs = 0;
  let nextId = 1;
  const frames = new Map<number, (now: number) => void>();
  const controller = new TimelineWheelDampingController({
    requestFrame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    now: () => nowMs,
  });

  // 模拟 100% DPI 整数像素取整的滚动容器
  let rawTop = 500;
  const element = {
    clientHeight: 800,
    scrollHeight: 3000,
    get scrollTop() {
      return rawTop;
    },
    set scrollTop(value: number) {
      rawTop = Math.round(Math.max(0, Math.min(2200, value)));
    },
  };

  controller.apply(element, 55, false);
  for (let tick = 0; tick < 30 && frames.size > 0; tick += 1) {
    nowMs += 16;
    const nextEntry = frames.entries().next().value;
    assert.ok(nextEntry);
    const [id, cb] = nextEntry;
    frames.delete(id);
    cb(nowMs);
  }
  assert.equal(frames.size, 0, "收敛后必须停止 rAF，空闲零消耗");
  assert.ok(Math.abs(element.scrollTop - 555) <= 2, `预期到达 ~555px，实际 ${element.scrollTop}`);

  // 反向拨轮立即清零旧余量；cancel 立即停止挂起帧
  controller.apply(element, 110, false);
  controller.apply(element, -55, false);
  nowMs += 16;
  const revEntry = frames.entries().next().value;
  assert.ok(revEntry);
  const [revId, revCb] = revEntry;
  frames.delete(revId);
  revCb(nowMs);
  assert.ok(element.scrollTop < 555, "反向拨轮首帧即向反方向滚动");
  controller.cancel();
  assert.equal(frames.size, 0);

  // prefers-reduced-motion 单步直写且不调度 rAF
  const beforeReduced = element.scrollTop;
  controller.apply(element, 55, true);
  assert.equal(frames.size, 0);
  assert.equal(element.scrollTop, beforeReduced + 55);
});
