import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantTextRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import {
  advanceFoldedLiveTailHighWater,
  EMPTY_FOLDED_LIVE_TAIL_HIGH_WATER,
  FOLDED_NARRATION_FADE_MS,
  FOLDED_NARRATION_HOLD_BOTTOM_MS,
  FOLDED_NARRATION_HOLD_TOP_MS,
  FOLDED_NARRATION_ROLL_SPEED_PX_PER_SEC,
  IDLE_FOLDED_NARRATION_ROLL_STATE,
  resolveFoldedLiveTailState,
  shouldHoistFoldedTextToLiveTail,
  stepFoldedNarrationRoll,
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

test("L11: stepFoldedNarrationRoll keeps <=3-line narration idle, eases streaming follow, and cycles settled overflow with timer-backed holds", () => {
  // 未超 3 行（maxOffset <= 1）：空闲不调度任何 rAF 或定时器
  const fit = stepFoldedNarrationRoll(IDLE_FOLDED_NARRATION_ROLL_STATE, {
    dtMs: 16,
    maxOffsetPx: 0.8,
    streaming: false,
    reducedMotion: false,
  });
  assert.deepEqual(fit.state, IDLE_FOLDED_NARRATION_ROLL_STATE);
  assert.equal(fit.wakeAfterMs, null);

  // 流式超 3 行：指数平滑追底并在收敛后停止 rAF
  let streamState = IDLE_FOLDED_NARRATION_ROLL_STATE;
  let lastWake: number | null = 0;
  for (let frame = 0; frame < 60 && lastWake !== null; frame += 1) {
    const res = stepFoldedNarrationRoll(streamState, {
      dtMs: 16,
      maxOffsetPx: 80,
      streaming: true,
      reducedMotion: false,
    });
    assert.ok(res.state.offsetPx >= streamState.offsetPx);
    streamState = res.state;
    lastWake = res.wakeAfterMs;
  }
  assert.equal(streamState.phase, "streamingFollow");
  assert.equal(streamState.offsetPx, 80);
  assert.equal(lastWake, null);

  // 流式刚在底部结束：先在底部停留（单次 timer），不突跳回顶
  const settledFromBottom = stepFoldedNarrationRoll(streamState, {
    dtMs: 0,
    maxOffsetPx: 80,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(settledFromBottom.state.phase, "holdBottom");
  assert.equal(settledFromBottom.state.offsetPx, 80);
  assert.equal(settledFromBottom.wakeAfterMs, FOLDED_NARRATION_HOLD_BOTTOM_MS);

  // 已完成超 3 行完整循环：holdTop(timer) -> rollingDown(rAF) -> holdBottom(timer) -> fadingOut -> fadingIn -> holdTop
  const enterTop = stepFoldedNarrationRoll(IDLE_FOLDED_NARRATION_ROLL_STATE, {
    dtMs: 0,
    maxOffsetPx: 44,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(enterTop.state.phase, "holdTop");
  assert.equal(enterTop.wakeAfterMs, FOLDED_NARRATION_HOLD_TOP_MS);

  const midHoldTop = stepFoldedNarrationRoll(enterTop.state, {
    dtMs: 500,
    maxOffsetPx: 44,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(midHoldTop.state.phase, "holdTop");
  assert.equal(midHoldTop.wakeAfterMs, FOLDED_NARRATION_HOLD_TOP_MS - 500);

  const startRoll = stepFoldedNarrationRoll(midHoldTop.state, {
    dtMs: FOLDED_NARRATION_HOLD_TOP_MS - 500,
    maxOffsetPx: 44,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(startRoll.state.phase, "rollingDown");
  assert.equal(startRoll.wakeAfterMs, 0);

  // 按 22px/s 匀速滚过 44px（需 2000ms）；前 50ms 约推进 1.1px
  const firstStep = stepFoldedNarrationRoll(startRoll.state, {
    dtMs: 50,
    maxOffsetPx: 44,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(firstStep.state.phase, "rollingDown");
  assert.ok(
    Math.abs(firstStep.state.offsetPx - (FOLDED_NARRATION_ROLL_SPEED_PX_PER_SEC * 50) / 1000) <
      0.01,
  );

  let rollState = firstStep.state;
  let guard = 0;
  while (rollState.phase === "rollingDown" && guard < 100) {
    rollState = stepFoldedNarrationRoll(rollState, {
      dtMs: 50,
      maxOffsetPx: 44,
      streaming: false,
      reducedMotion: false,
    }).state;
    guard += 1;
  }
  assert.equal(rollState.phase, "holdBottom");
  assert.equal(rollState.offsetPx, 44);

  const enterFadeOut = stepFoldedNarrationRoll(rollState, {
    dtMs: FOLDED_NARRATION_HOLD_BOTTOM_MS,
    maxOffsetPx: 44,
    streaming: false,
    reducedMotion: false,
  });
  assert.equal(enterFadeOut.state.phase, "fadingOut");
  assert.equal(enterFadeOut.wakeAfterMs, 0);

  let fadeState = enterFadeOut.state;
  for (let i = 0; i < 6 && fadeState.phase === "fadingOut"; i += 1) {
    fadeState = stepFoldedNarrationRoll(fadeState, {
      dtMs: 50,
      maxOffsetPx: 44,
      streaming: false,
      reducedMotion: false,
    }).state;
  }
  assert.equal(fadeState.phase, "fadingIn");
  assert.equal(fadeState.offsetPx, 0);
  assert.equal(fadeState.opacity, 0);

  for (let i = 0; i < 6 && fadeState.phase === "fadingIn"; i += 1) {
    fadeState = stepFoldedNarrationRoll(fadeState, {
      dtMs: 50,
      maxOffsetPx: 44,
      streaming: false,
      reducedMotion: false,
    }).state;
  }
  assert.equal(fadeState.phase, "holdTop");
  assert.equal(fadeState.offsetPx, 0);
  assert.equal(fadeState.opacity, 1);
  assert.ok(FOLDED_NARRATION_FADE_MS > 0);

  // reduced-motion：零连续调度，流式直达底部，完成态停在顶部
  const reducedStream = stepFoldedNarrationRoll(IDLE_FOLDED_NARRATION_ROLL_STATE, {
    dtMs: 16,
    maxOffsetPx: 80,
    streaming: true,
    reducedMotion: true,
  });
  assert.equal(reducedStream.state.offsetPx, 80);
  assert.equal(reducedStream.wakeAfterMs, null);

  const reducedSettled = stepFoldedNarrationRoll(reducedStream.state, {
    dtMs: 16,
    maxOffsetPx: 80,
    streaming: false,
    reducedMotion: true,
  });
  assert.equal(reducedSettled.state.offsetPx, 0);
  assert.equal(reducedSettled.wakeAfterMs, null);
});
