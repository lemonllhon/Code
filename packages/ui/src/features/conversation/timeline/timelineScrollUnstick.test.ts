import assert from "node:assert/strict";
import test from "node:test";
import { resolveFollowingAfterScroll } from "./timelineScrollAnchor.js";

test("X03 physical upward scroll unsticks following even inside 48px bottom tolerance with unknown/none intent", () => {
  // 位于底部（contentHeight 2000, viewportHeight 600 => bottom scrollTop = 1400）
  // 用户拖拽原生滚动条向上 15px（scrollTop = 1385，距底 15px <= 48px 容差，意图为 unknown）
  const unstuck = resolveFollowingAfterScroll({
    following: true,
    source: "user",
    userScrollIntent: "unknown",
    previousScrollTop: 1400,
    metrics: { scrollTop: 1385, viewportHeight: 600, contentHeight: 2000 },
  });
  assert.equal(unstuck, false);

  // 向下滚回底部恢复跟底
  const reattached = resolveFollowingAfterScroll({
    following: false,
    source: "user",
    userScrollIntent: "towardBottom",
    previousScrollTop: 1385,
    metrics: { scrollTop: 1396, viewportHeight: 600, contentHeight: 2000 },
  });
  assert.equal(reattached, true);

  // 亚像素抖动（<= 2px）不误解除跟底
  const jitter = resolveFollowingAfterScroll({
    following: true,
    source: "user",
    userScrollIntent: "none",
    previousScrollTop: 1400,
    metrics: { scrollTop: 1399, viewportHeight: 600, contentHeight: 2000 },
  });
  assert.equal(jitter, true);
});
