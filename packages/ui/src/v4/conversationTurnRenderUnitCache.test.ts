import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import { buildConversationTurnRenderUnits } from "./conversationTurnRenderUnits.js";
import { ConversationTurnRenderUnitCache } from "./conversationTurnRenderUnitCache.js";

function makeTurn(turnId: string, startRowId: number, state: "completedSuccess" | "running") {
  const rows: ConversationRow[] = [
    {
      rowId: startRowId,
      createdAt: startRowId * 1000,
      createdAtSeq: startRowId,
      turnId,
      entityId: turnId,
      kind: "turnHeader",
      origin: "userInput",
      executionKind: "agent",
      state,
      startedAt: startRowId * 1000,
      ...(state === "completedSuccess" ? { endedAt: startRowId * 1000 + 2000 } : {}),
    },
    {
      rowId: startRowId + 1,
      createdAt: (startRowId + 1) * 1000,
      createdAtSeq: startRowId + 1,
      turnId,
      entityId: `user-${turnId}`,
      kind: "userInput",
      origin: "realUser",
      text: `Question ${turnId}`,
    },
    {
      rowId: startRowId + 2,
      createdAt: (startRowId + 2) * 1000,
      createdAtSeq: startRowId + 2,
      turnId,
      entityId: `assistant-${turnId}`,
      kind: "assistantText",
      text: `Answer ${turnId}`,
      state: state === "running" ? "streaming" : "complete",
    },
  ];
  return rows;
}

test("ConversationTurnRenderUnitCache reuses completed historical turn references across liveNowMs ticks and streaming deltas", () => {
  const cache = new ConversationTurnRenderUnitCache("sess-1");
  const turn1 = makeTurn("turn-1", 1, "completedSuccess");
  const turn2 = makeTurn("turn-2", 10, "completedSuccess");
  const turn3 = makeTurn("turn-3", 20, "running");

  const initialRows = [...turn1, ...turn2, ...turn3];
  const first = buildConversationTurnRenderUnits(initialRows, {
    nowMs: 30_000,
    sessionPhase: "running",
    cache,
  });
  assert.equal(first.length, 3);

  // 1 秒计时器推进 liveNowMs：已完成历史轮次必须直接复用原引用，仅运行中轮次更新。
  const afterTick = buildConversationTurnRenderUnits(initialRows, {
    nowMs: 31_000,
    sessionPhase: "running",
    cache,
  });
  assert.equal(afterTick[0], first[0]);
  assert.equal(afterTick[1], first[1]);
  assert.notEqual(afterTick[2], first[2]);

  // 流式 delta 更新最后一行：历史轮次继续保持引用稳定。
  const streamedLastRow: ConversationRow = {
    ...turn3[2]!,
    kind: "assistantText",
    text: "Answer turn-3 streaming chunk",
    state: "streaming",
  };
  const afterDelta = buildConversationTurnRenderUnits(
    [...turn1, ...turn2, turn3[0]!, turn3[1]!, streamedLastRow],
    { nowMs: 31_000, sessionPhase: "running", cache },
  );
  assert.equal(afterDelta[0], first[0]);
  assert.equal(afterDelta[1], first[1]);
  assert.notEqual(afterDelta[2], afterTick[2]);

  // 头部裁剪掉 turn-1 后，剩余已完成 turn-2 依然复用，旧 turn-1 从缓存中淘汰。
  const afterTrim = buildConversationTurnRenderUnits(
    [...turn2, turn3[0]!, turn3[1]!, streamedLastRow],
    {
      nowMs: 31_000,
      sessionPhase: "running",
      cache,
    },
  );
  assert.equal(afterTrim.length, 2);
  assert.equal(afterTrim[0], first[1]);
});
