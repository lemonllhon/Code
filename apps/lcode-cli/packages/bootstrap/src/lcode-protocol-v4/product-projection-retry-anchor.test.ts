import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { ProductProjection } from "./product-projection.js";

function replayBoth(events: readonly SessionEvent[]) {
  const live = new ProductProjection("sess-retry-anchor", "epoch-1");
  const cold = new ProductProjection("sess-retry-anchor", "epoch-1");
  cold.beginHydrationReplay();
  for (const event of events) {
    live.applyEvent(event);
    cold.applyHydrationEvent(event);
  }
  cold.completeHydrationReplay();
  assert.deepEqual(cold.getSnapshot(), live.getSnapshot());
  return live.getSnapshot();
}

function makeEventFactory() {
  let seq = 0;
  return (type: SessionEvent["type"], payload: unknown, turnId: string): SessionEvent => ({
    id: `ev-${++seq}` as SessionEvent["id"],
    sessionId: "sess-retry-anchor" as SessionEvent["sessionId"],
    traceId: "trace-1" as SessionEvent["traceId"],
    turnId: turnId as SessionEvent["turnId"],
    timestamp: new Date(100_000 + seq * 1_000),
    sequenceNumber: seq,
    type,
    payload,
  });
}

test("L07: mid-turn narration followed by tool calls and newer interrupted turns never grabs canRetry", () => {
  const ev = makeEventFactory();
  const events: SessionEvent[] = [
    // Turn 1：中途输出旁白，随后执行多个工具调用后中断（复现 sess_01a23a1a）
    ev(SessionEventType.TurnStarted, { turnNumber: 1, messageId: "u-1", input: "实施计划" }, "t-1"),
    ev(
      SessionEventType.ModelStreaming,
      {
        kind: "text_delta",
        delta: "现在把参数接入各个解析器：",
        done: false,
        assistantMessageId: "a-1",
      },
      "t-1",
    ),
    ev(
      SessionEventType.ModelStreaming,
      { kind: "text_end", delta: "", done: false, assistantMessageId: "a-1" },
      "t-1",
    ),
    ev(
      SessionEventType.ToolCallScheduled,
      { toolCallId: "tc-1", toolName: "Edit", input: { file_path: "src/parser.ts" } },
      "t-1",
    ),
    ev(
      SessionEventType.ToolCallResult,
      { toolCallId: "tc-1", result: { success: true, content: "ok" } },
      "t-1",
    ),
    ev(SessionEventType.TurnComplete, { resultType: "cancelled", duration: 5_000 }, "t-1"),
  ];

  // 即便只有 Turn 1，该中途旁白后紧跟 Edit 工具调用，也不应获得 canRetry
  const afterTurn1 = replayBoth(events);
  const turn1Assistant = afterTurn1.rows.window.find((row) => row.kind === "assistantText");
  assert.ok(turn1Assistant);
  assert.equal(turn1Assistant.actions?.canRetry, undefined);

  // 追加一个正常结束的 Turn 2 后，其轮尾回复获得 canRetry
  events.push(
    ev(SessionEventType.TurnStarted, { turnNumber: 2, messageId: "u-2", input: "继续" }, "t-2"),
    ev(
      SessionEventType.ModelStreaming,
      { kind: "text_delta", delta: "第一阶段完成。", done: false, assistantMessageId: "a-2" },
      "t-2",
    ),
    ev(
      SessionEventType.ModelStreaming,
      { kind: "text_end", delta: "", done: false, assistantMessageId: "a-2" },
      "t-2",
    ),
    ev(SessionEventType.TurnComplete, { resultType: "success", duration: 3_000 }, "t-2"),
  );
  const afterTurn2 = replayBoth(events);
  const turn2Assistant = afterTurn2.rows.window.find(
    (row) => row.kind === "assistantText" && row.text === "第一阶段完成。",
  );
  assert.equal(turn2Assistant?.actions?.canRetry, true);

  // 追加 Turn 3（仅跑工具后中断、无正文）：不得跨轮回退给 Turn 2 保留 canRetry
  events.push(
    ev(SessionEventType.TurnStarted, { turnNumber: 3, messageId: "u-3", input: "继续收尾" }, "t-3"),
    ev(
      SessionEventType.ToolCallScheduled,
      { toolCallId: "tc-3", toolName: "Read", input: { file_path: "README.md" } },
      "t-3",
    ),
    ev(
      SessionEventType.ToolCallResult,
      { toolCallId: "tc-3", result: { success: true, content: "ok" } },
      "t-3",
    ),
    ev(SessionEventType.TurnComplete, { resultType: "cancelled", duration: 4_000 }, "t-3"),
  );
  const afterTurn3 = replayBoth(events);
  const retryRows = afterTurn3.rows.window.filter(
    (row) => row.kind === "assistantText" && row.actions?.canRetry === true,
  );
  assert.deepEqual(retryRows, []);
});
