import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TOKEN_USAGE_STATUS_BAR } from "@lcode/shared";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import {
  hasStatusBarConversation,
  readStatusBarRequest,
  readStatusBarTotals,
  shouldReserveTokenUsageStatusBarSlot,
} from "./tokenUsageStatusBarModel.js";

test("新草稿和缺失快照隐藏状态栏，首次请求与分页空窗不误判为新会话", () => {
  assert.equal(hasStatusBarConversation(null, false), false);
  const snapshot = {
    control: { phase: "draft" },
    rows: { window: [], totalCount: 0 },
  } as unknown as ConversationSnapshot;
  assert.equal(hasStatusBarConversation(snapshot, false), false);
  for (const phase of [
    "prewarming",
    "running",
    "completedSuccess",
    "completedInterrupted",
    "error",
  ] as const) {
    snapshot.control.phase = phase;
    assert.equal(hasStatusBarConversation(snapshot, false), true);
    assert.equal(hasStatusBarConversation(snapshot, true), false);
  }
});

test("主/子会话合计不重复加缓存，未知主用量不伪装成完整总量", () => {
  assert.deepEqual(
    readStatusBarTotals(
      { inputTokens: 100, outputTokens: 20, cacheReadTokens: 80, cacheWriteTokens: 10 },
      { inputTokens: 10, outputTokens: 5, unknownCount: 1 },
      50,
    ),
    { own: 120, children: 15, total: 135, partial: true },
  );
  assert.deepEqual(
    readStatusBarTotals(
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 10, outputTokens: 5, unknownCount: 0 },
      50,
    ),
    { own: null, children: 15, total: 15, partial: true },
  );
  assert.equal(readStatusBarTotals(undefined, undefined, 0).total, null);
});

test("最近请求必须属于快照当前轮次，非法用量与时长不可展示", () => {
  const snapshot = {
    rows: { window: [{ turnId: "turn-two" }] },
    usage: {
      modelOutput: {
        turnId: "turn-one",
        activeRequestId: null,
        lastRequest: {
          requestId: "request-one",
          outputTokens: 100,
          durationMs: 2000,
          completedAt: 1,
        },
      },
    },
  } as ConversationSnapshot;
  assert.equal(readStatusBarRequest(snapshot), null);
  snapshot.usage.modelOutput!.turnId = "turn-two";
  assert.equal(readStatusBarRequest(snapshot)?.outputTokens, 100);
  snapshot.usage.modelOutput!.lastRequest!.durationMs = 0;
  assert.equal(readStatusBarRequest(snapshot), null);
});

test("已有会话且启用常驻用量指标时预留状态栏槽高，草稿与停用态不占位", () => {
  // 已有会话在 snapshot 尚未到达前即预留高度，防止首帧 0px → 26px 纵向顶动
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(DEFAULT_TOKEN_USAGE_STATUS_BAR, false, "sess-1", null),
    true,
  );
  // 草稿、无 sessionId 或关闭状态栏不占位
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(DEFAULT_TOKEN_USAGE_STATUS_BAR, true, "sess-1", null),
    false,
  );
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(DEFAULT_TOKEN_USAGE_STATUS_BAR, false, null, null),
    false,
  );
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(
      { ...DEFAULT_TOKEN_USAGE_STATUS_BAR, enabled: false },
      false,
      "sess-1",
      null,
    ),
    false,
  );
  // 仅勾选瞬态指标（无 session/context）时不预留，避免永久空行
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(
      {
        ...DEFAULT_TOKEN_USAGE_STATUS_BAR,
        session: false,
        context: false,
        speed: true,
        request: true,
      },
      false,
      "sess-1",
      null,
    ),
    false,
  );
  // 已知 snapshot 处于 draft 阶段时不占位
  const draftSnapshot = { control: { phase: "draft" } } as unknown as ConversationSnapshot;
  assert.equal(
    shouldReserveTokenUsageStatusBarSlot(
      DEFAULT_TOKEN_USAGE_STATUS_BAR,
      false,
      "sess-1",
      draftSnapshot,
    ),
    false,
  );
});
