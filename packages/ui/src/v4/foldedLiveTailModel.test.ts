import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantTextRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import {
  advanceFoldedLiveTailHighWater,
  EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER,
  resolveFoldedLiveTailState,
  shouldHoistFoldedTextToLiveTail,
} from "./foldedLiveTailModel.js";

function makeAssistantText(rowId: number, text: string): AssistantTextRow {
  return {
    kind: "assistantText",
    rowId,
    turnId: "turn-1",
    visibility: "visible",
    createdAt: rowId * 1_000,
    createdAtSeq: rowId,
    text,
    state: "complete",
  };
}

function makeTool(rowId: number): ToolCallRow {
  return {
    kind: "toolCall",
    rowId,
    turnId: "turn-1",
    visibility: "visible",
    createdAt: rowId * 1_000,
    createdAtSeq: rowId,
    toolCallId: `call-${rowId}`,
    toolName: "Bash",
    status: "running",
    input: { command: "git status" },
    inputText: '{"command":"git status"}',
  };
}

test("L09: advanceFoldedLiveTailHighWater locks monotonic height per running scope, resets on width change and terminal/expanded states", () => {
  const s1 = advanceFoldedLiveTailHighWater(EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER, {
    scopeKey: "turn-1",
    active: true,
    widthPx: 720,
    heightPx: 71.2,
  });
  assert.deepEqual(s1, { scopeKey: "turn-1", widthPx: 720, highWaterPx: 72 });

  // 旁白增至 3 行 -> 高水位抬升至 118px
  const s2 = advanceFoldedLiveTailHighWater(s1, {
    scopeKey: "turn-1",
    active: true,
    widthPx: 720,
    heightPx: 118,
  });
  assert.equal(s2.highWaterPx, 118);

  // 旁白换回 1 行、进展行暂隐或 Bash 末行消失 -> 高水位严格不回缩且返回原引用避免多余渲染
  const s3 = advanceFoldedLiveTailHighWater(s2, {
    scopeKey: "turn-1",
    active: true,
    widthPx: 720,
    heightPx: 48,
  });
  assert.strictEqual(s3, s2);
  assert.equal(s3.highWaterPx, 118);

  const s4 = advanceFoldedLiveTailHighWater(s3, {
    scopeKey: "turn-1",
    active: true,
    widthPx: 720,
    heightPx: 0,
  });
  assert.strictEqual(s4, s2);

  // 容器宽度变化 > 1px（窗口缩放/分屏）-> 按新宽度实测重算，避免窄屏高水位残留
  const resized = advanceFoldedLiveTailHighWater(s4, {
    scopeKey: "turn-1",
    active: true,
    widthPx: 960,
    heightPx: 64,
  });
  assert.deepEqual(resized, { scopeKey: "turn-1", widthPx: 960, highWaterPx: 64 });

  // 切换到新 work segment -> 独立起步不继承旧轮次高水位
  const nextTurn = advanceFoldedLiveTailHighWater(resized, {
    scopeKey: "turn-2",
    active: true,
    widthPx: 960,
    heightPx: 24,
  });
  assert.deepEqual(nextTurn, { scopeKey: "turn-2", widthPx: 960, highWaterPx: 24 });

  // 终态或展开历史（active=false）-> 立即归零释放，不留多余空白
  const released = advanceFoldedLiveTailHighWater(nextTurn, {
    scopeKey: "turn-2",
    active: false,
    widthPx: 960,
    heightPx: 24,
  });
  assert.deepEqual(released, { scopeKey: "turn-2", widthPx: 0, highWaterPx: 0 });

  // 非法 NaN / 负值测量安全归零不污染状态
  const invalid = advanceFoldedLiveTailHighWater(EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER, {
    scopeKey: "turn-3",
    active: true,
    widthPx: Number.NaN,
    heightPx: -10,
  });
  assert.deepEqual(invalid, { scopeKey: "turn-3", widthPx: 0, highWaterPx: 0 });
});

test("L09: resolveFoldedLiveTailState ignores whitespace-only text_start shells and hoists narration only when history is tail", () => {
  const prevNarration = makeAssistantText(1, "Checking release tags across remotes.");
  const emptyOpening = makeAssistantText(2, "   \n");
  const tool = makeTool(3);
  const trailingReply = makeAssistantText(4, "Final answer");

  const normalFolded = resolveFoldedLiveTailState(
    {
      workStatus: { state: "running" },
      overview: { action: "Bash" },
      assistantHistoryRows: [prevNarration, emptyOpening, tool],
      flowItems: [{ kind: "assistantHistory", rows: [prevNarration, emptyOpening, tool] }],
    },
    false,
    false,
  );
  assert.equal(normalFolded.foldedText, prevNarration);
  assert.equal(normalFolded.active, true);
  assert.equal(normalFolded.hoistFoldedText, true);

  // 若历史区之后存在外置可见正文项，不得把历史内旁白挪到外置正文之后
  assert.equal(
    shouldHoistFoldedTextToLiveTail(
      [
        { kind: "assistantHistory", rows: [prevNarration, tool] },
        { kind: "assistantText", row: trailingReply, latest: true },
      ],
      prevNarration,
      true,
    ),
    false,
  );

  // 展开历史或终态时关闭高水位锁
  const expanded = resolveFoldedLiveTailState(
    {
      workStatus: { state: "running" },
      overview: { action: "Bash" },
      assistantHistoryRows: [prevNarration, tool],
      flowItems: [{ kind: "assistantHistory", rows: [prevNarration, tool] }],
    },
    true,
    false,
  );
  assert.equal(expanded.active, false);
  assert.equal(expanded.hoistFoldedText, false);
  assert.equal(expanded.foldedText, prevNarration);
});
