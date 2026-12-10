import assert from "node:assert/strict";
import test from "node:test";
import {
  historyPrefetchTriggerPx,
  reconcileFollowingForContentAnchor,
  resolveFollowingAfterScroll,
  resolveUserScrollIntentAction,
  shouldDetachFollowingOnUserIntent,
  shouldRestoreFollowingOnUserIntent,
  shouldTriggerLoadOlderOnUserIntent,
  timelineWheelScrollIntent,
} from "./timelineScrollAnchor.js";

test("平滑滚轮上滚首帧仍落在 48px 底部容差内时，scroll 事件保持解除跟随", () => {
  const following = resolveFollowingAfterScroll({
    following: false,
    source: "user",
    userScrollIntent: "awayFromBottom",
    metrics: {
      scrollTop: 1180,
      viewportHeight: 800,
      contentHeight: 2000, // distanceToBottom = 20px <= 48px
    },
  });
  assert.equal(following, false);
});

test("用户主动向下滚回底部容差内时恢复跟随；布局/程序化 scroll 不改变跟随态", () => {
  const restored = resolveFollowingAfterScroll({
    following: false,
    source: "user",
    userScrollIntent: "towardBottom",
    metrics: {
      scrollTop: 1180,
      viewportHeight: 800,
      contentHeight: 2000,
    },
  });
  assert.equal(restored, true);

  const layoutPreserved = resolveFollowingAfterScroll({
    following: false,
    source: "layout",
    userScrollIntent: "towardBottom",
    metrics: {
      scrollTop: 1200,
      viewportHeight: 800,
      contentHeight: 2000,
    },
  });
  assert.equal(layoutPreserved, false);
});

test("当前窗口无垂直溢出但仍有更早历史时，向上滚轮意图直接解除跟随并触发 loadOlder", () => {
  const metrics = {
    scrollTop: 0,
    viewportHeight: 800,
    contentHeight: 800,
  };
  const action = resolveUserScrollIntentAction({
    intent: "awayFromBottom",
    metrics,
    canLoadOlder: true,
    loadingOlder: false,
    triggerPx: historyPrefetchTriggerPx(metrics.viewportHeight),
  });
  assert.deepEqual(action, {
    nextFollowing: false,
    triggerLoadOlder: true,
  });
});

test("当前窗口无垂直溢出且没有更早历史时，向上意图不误解除跟随也不触发 loadOlder", () => {
  const metrics = {
    scrollTop: 0,
    viewportHeight: 800,
    contentHeight: 720,
  };
  assert.equal(
    shouldDetachFollowingOnUserIntent({
      intent: "awayFromBottom",
      metrics,
      canLoadOlder: false,
    }),
    false,
  );
  assert.equal(
    shouldTriggerLoadOlderOnUserIntent({
      intent: "awayFromBottom",
      metrics,
      canLoadOlder: false,
      loadingOlder: false,
    }),
    false,
  );
});

test("已停留在 scrollTop=0 且仍有更早历史时，再次向上滚轮直接补页；在途时单飞不重复触发", () => {
  const metrics = {
    scrollTop: 0,
    viewportHeight: 800,
    contentHeight: 2400,
  };
  assert.equal(
    shouldTriggerLoadOlderOnUserIntent({
      intent: "awayFromBottom",
      metrics,
      canLoadOlder: true,
      loadingOlder: false,
      triggerPx: historyPrefetchTriggerPx(metrics.viewportHeight),
    }),
    true,
  );
  assert.equal(
    shouldTriggerLoadOlderOnUserIntent({
      intent: "awayFromBottom",
      metrics,
      canLoadOlder: true,
      loadingOlder: true,
      triggerPx: historyPrefetchTriggerPx(metrics.viewportHeight),
    }),
    false,
  );
});

test("分享选择锁滚动（backgroundScrollLocked）时屏蔽用户滚动意图", () => {
  const metrics = {
    scrollTop: 0,
    viewportHeight: 800,
    contentHeight: 800,
  };
  assert.deepEqual(
    resolveUserScrollIntentAction({
      intent: "awayFromBottom",
      backgroundScrollLocked: true,
      metrics,
      canLoadOlder: true,
      loadingOlder: false,
    }),
    { nextFollowing: null, triggerLoadOlder: false },
  );
  assert.equal(
    shouldRestoreFollowingOnUserIntent({
      intent: "towardBottom",
      backgroundScrollLocked: true,
      metrics,
    }),
    false,
  );
});

test("已在底部且无新 scroll 事件时，向下滚轮意图可恢复跟随；横向滑动不计入纵轴", () => {
  assert.equal(
    shouldRestoreFollowingOnUserIntent({
      intent: "towardBottom",
      metrics: { scrollTop: 0, viewportHeight: 800, contentHeight: 800 },
    }),
    true,
  );
  assert.equal(
    shouldRestoreFollowingOnUserIntent({
      intent: "towardBottom",
      metrics: { scrollTop: 100, viewportHeight: 800, contentHeight: 2000 },
    }),
    false,
  );
  assert.equal(timelineWheelScrollIntent(-4, 40), "none");
  assert.equal(timelineWheelScrollIntent(-40, 4), "awayFromBottom");
  assert.equal(timelineWheelScrollIntent(40, 4), "towardBottom");
});

test("保存滚动记忆时传入活跃向上意图，避免在 48px 容差内误记为贴底", () => {
  const pinned = reconcileFollowingForContentAnchor({
    following: false,
    metrics: { scrollTop: 1180, viewportHeight: 800, contentHeight: 2000 },
    lastObservedScrollTop: 1200,
    userScrollIntent: "awayFromBottom",
  });
  assert.equal(pinned, false);
});
