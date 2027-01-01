import assert from "node:assert/strict";
import test from "node:test";
import {
  VIEWPORT_BACKFILL_MAX_PAGES,
  VIEWPORT_BACKFILL_MAX_WINDOW_ROWS,
} from "./conversationWindowBudget.js";
import {
  VIEWPORT_BACKFILL_SLACK_PX,
  shouldRequestViewportHistoryBackfill,
  type ViewportHistoryBackfillDecisionInput,
} from "./useTimelineViewportHistoryBackfill.js";

function baseInput(
  overrides: Partial<ViewportHistoryBackfillDecisionInput> = {},
): ViewportHistoryBackfillDecisionInput {
  return {
    canLoadOlder: true,
    loadingOlder: false,
    switching: false,
    backgroundScrollLocked: false,
    centeredEmptyLayout: false,
    following: true,
    hasPendingDetachedRestore: false,
    rowCount: 1,
    windowRowLength: 220,
    viewportHeight: 820,
    contentHeight: 820,
    pagesRequested: 0,
    firstRowId: 301,
    lastRequestedFirstRowId: null,
    ...overrides,
  };
}

test("L16: shouldRequestViewportHistoryBackfill triggers only when pinned to bottom with underfilled viewport and remaining budget", () => {
  assert.equal(shouldRequestViewportHistoryBackfill(baseInput()), true);
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ contentHeight: 820 + VIEWPORT_BACKFILL_SLACK_PX }),
    ),
    true,
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ contentHeight: 820 + VIEWPORT_BACKFILL_SLACK_PX + 1 }),
    ),
    false,
    "内容已撑满视口时不得触发额外历史拉取",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(baseInput({ canLoadOlder: false })),
    false,
    "纯单轮会话无更早历史时不得请求",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(baseInput({ following: false })),
    false,
    "离底阅读态不得抢占滚动权",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(baseInput({ hasPendingDetachedRestore: true })),
    false,
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ pagesRequested: VIEWPORT_BACKFILL_MAX_PAGES }),
    ),
    false,
    "达到单会话补齐页数上限即停止",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ windowRowLength: VIEWPORT_BACKFILL_MAX_WINDOW_ROWS }),
    ),
    false,
    "达到窗口行数上限即停止",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ firstRowId: 301, lastRequestedFirstRowId: 301 }),
    ),
    false,
    "上次补齐未前移 firstRowId 时立即收敛防死循环",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(
      baseInput({ firstRowId: 151, lastRequestedFirstRowId: 301 }),
    ),
    true,
    "firstRowId 前移后允许继续补齐下一受控页",
  );
  assert.equal(
    shouldRequestViewportHistoryBackfill(baseInput({ viewportHeight: 0 })),
    false,
    "隐藏容器 clientHeight=0 不得误触发",
  );
  for (const field of [
    { loadingOlder: true },
    { switching: true },
    { backgroundScrollLocked: true },
    { centeredEmptyLayout: true },
    { rowCount: 0 },
  ] as const) {
    assert.equal(shouldRequestViewportHistoryBackfill(baseInput(field)), false);
  }
});
