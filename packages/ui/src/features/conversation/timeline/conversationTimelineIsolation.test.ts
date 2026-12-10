import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTimelineVirtualItemKey,
  measureTimelineRowHeight,
  nextSessionScopedHeaderSlotMetrics,
  observeTimelineHeaderSlotHeight,
  pruneDisconnectedVirtualizerElements,
  resolveMatchedImportedShare,
  resolveTimelineRegionKeys,
} from "./conversationTimelineIsolation.js";

test("resolveTimelineRegionKeys 为空态、消息层与虚拟历史列提供互不碰撞的分支与会话键", () => {
  const draftKeys = resolveTimelineRegionKeys("draft");
  const sessionAKeys = resolveTimelineRegionKeys("sess-a");
  const sessionBKeys = resolveTimelineRegionKeys("sess-b");

  assert.notEqual(draftKeys.emptyRegionKey, draftKeys.messageLayerKey);
  assert.notEqual(sessionAKeys.emptyRegionKey, sessionAKeys.messageLayerKey);
  assert.notEqual(sessionAKeys.messageLayerKey, sessionBKeys.messageLayerKey);
  assert.notEqual(sessionAKeys.virtualHistoryKey, sessionBKeys.virtualHistoryKey);
  assert.notEqual(sessionAKeys.messageLayerKey, draftKeys.emptyRegionKey);
  assert.notEqual(sessionAKeys.virtualHistoryKey, "draft-empty-state");
});

test("buildTimelineVirtualItemKey 在不同会话（如 fork 会话共享 turnId）下生成独立虚拟项键", () => {
  assert.equal(buildTimelineVirtualItemKey("sess-a", "turn-1"), "sess-a:turn-1");
  assert.equal(buildTimelineVirtualItemKey("sess-b", "turn-1"), "sess-b:turn-1");
  assert.notEqual(
    buildTimelineVirtualItemKey("sess-a", "turn-1"),
    buildTimelineVirtualItemKey("sess-b", "turn-1"),
  );
  assert.equal(buildTimelineVirtualItemKey("draft", 0), "draft:0");
});

test("pruneDisconnectedVirtualizerElements 通过公开 measureElement(null) 清理已脱离 DOM", () => {
  const calls: Array<Element | null> = [];
  pruneDisconnectedVirtualizerElements({
    measureElement: (node) => {
      calls.push(node);
    },
  });
  assert.deepEqual(calls, [null]);
});

test("nextSessionScopedHeaderSlotMetrics 与 observeTimelineHeaderSlotHeight 按会话隔离高度且卸载清零", () => {
  const initial = { sessionKey: "sess-a", height: 120 };
  // 同会话小于 0.5px 抖动保持引用稳定
  assert.equal(nextSessionScopedHeaderSlotMetrics(initial, "sess-a", 120.3), initial);
  // 同会话明显变化更新高度
  assert.deepEqual(nextSessionScopedHeaderSlotMetrics(initial, "sess-a", 180), {
    sessionKey: "sess-a",
    height: 180,
  });
  // 切换会话立即更新为新会话归属
  assert.deepEqual(nextSessionScopedHeaderSlotMetrics(initial, "sess-b", 120), {
    sessionKey: "sess-b",
    height: 120,
  });

  const observed: number[] = [];
  const noopCleanup = observeTimelineHeaderSlotHeight(null, (h) => observed.push(h));
  assert.equal(noopCleanup, undefined);
  assert.deepEqual(observed, [0]);

  assert.equal(
    measureTimelineRowHeight(
      { getBoundingClientRect: () => ({ height: 84.6 }) } as unknown as Element,
      undefined,
    ),
    85,
  );
  assert.equal(
    measureTimelineRowHeight(
      { getBoundingClientRect: () => ({ height: 10 }) } as unknown as Element,
      { borderBoxSize: [{ blockSize: 132.4 }] } as unknown as ResizeObserverEntry,
    ),
    132,
  );
});

test("resolveMatchedImportedShare 在草稿态、无预期 contextId、不匹配或空副本时一律屏蔽", () => {
  const share = {
    contextId: "ctx-a",
    rows: [{ rowId: 1 }],
    unsupportedRowCount: 0,
  };
  const unsupportedOnlyShare = {
    contextId: "ctx-a",
    rows: [],
    unsupportedRowCount: 2,
  };
  const emptyShare = {
    contextId: "ctx-a",
    rows: [],
    unsupportedRowCount: 0,
  };

  assert.equal(
    resolveMatchedImportedShare({
      isDraft: true,
      expectedContextId: "ctx-a",
      importedShare: share,
    }),
    null,
  );
  assert.equal(
    resolveMatchedImportedShare({
      isDraft: false,
      expectedContextId: null,
      importedShare: share,
    }),
    null,
  );
  assert.equal(
    resolveMatchedImportedShare({
      isDraft: false,
      expectedContextId: "ctx-b",
      importedShare: share,
    }),
    null,
  );
  assert.equal(
    resolveMatchedImportedShare({
      isDraft: false,
      expectedContextId: "ctx-a",
      importedShare: emptyShare,
    }),
    null,
  );
  assert.equal(
    resolveMatchedImportedShare({
      isDraft: false,
      expectedContextId: "ctx-a",
      importedShare: share,
    }),
    share,
  );
  assert.equal(
    resolveMatchedImportedShare({
      isDraft: false,
      expectedContextId: "ctx-a",
      importedShare: unsupportedOnlyShare,
    }),
    unsupportedOnlyShare,
  );
});
