import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantTextRow, ReasoningRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { buildAssistantWorkRenderItems } from "./conversationAssistantWorkItems.js";

const base = (rowId: number, responseId: string) => ({
  rowId,
  createdAt: rowId * 1000,
  createdAtSeq: rowId,
  turnId: "turn-1",
  entityId: `row-${rowId}`,
  assistantResponseId: responseId,
});

const reasoning = (
  rowId: number,
  responseId: string,
  state: ReasoningRow["state"] = "complete",
): ReasoningRow => ({
  ...base(rowId, responseId),
  kind: "reasoning",
  state,
  text: `thought-${rowId}`,
  durationMs: 4200,
});

const text = (rowId: number, responseId: string, value: string): AssistantTextRow => ({
  ...base(rowId, responseId),
  kind: "assistantText",
  state: "complete",
  text: value,
});

const tool = (rowId: number, responseId: string, toolName: string): ToolCallRow => ({
  ...base(rowId, responseId),
  kind: "toolCall",
  toolCallId: `call-${rowId}`,
  toolName,
  status: "success",
  inputText: "",
  input: toolName === "Bash" ? { command: "pnpm test", description: "Run tests" } : {},
});

test("hides completed bare transition reasoning between tools while keeping narrated, first, streaming, interrupted and CUA reasoning", () => {
  const rows = [
    reasoning(1, "resp-1"),
    tool(2, "resp-1", "Bash"),
    reasoning(3, "resp-2"),
    text(4, "resp-2", "继续执行门禁。"),
    tool(5, "resp-2", "Bash"),
    reasoning(6, "resp-3"),
    tool(7, "resp-3", "Bash"),
    reasoning(8, "resp-4"),
    tool(9, "resp-4", "TodoWrite"),
    tool(10, "resp-4", "Edit"),
    reasoning(11, "resp-5", "interrupted"),
    tool(12, "resp-5", "Bash"),
    reasoning(13, "resp-6"),
    tool(14, "resp-6", "mcp__computer-use__screenshot"),
    reasoning(15, "resp-7", "streaming"),
    tool(16, "resp-7", "Bash"),
  ];

  const items = buildAssistantWorkRenderItems(rows, {
    messageStreamShowReasoning: true,
    messageStreamFirstReasoningRowId: 1,
  });

  const renderedReasoningIds = items.flatMap((item) => {
    if (item.kind === "row" && item.row.kind === "reasoning") return [item.row.rowId];
    if (item.kind === "cuaGroup") {
      return item.events.flatMap((event) => (event.kind === "reasoning" ? [event.row.rowId] : []));
    }
    return [];
  });

  assert.deepEqual(renderedReasoningIds, [1, 3, 11, 13, 15]);
});

test("hides cross-phase and trailing bare reasoning when settled, and skips hidden TodoWrite before grouping", () => {
  const allRows = [
    reasoning(1, "resp-1"),
    text(2, "resp-1", "开始检查。"),
    tool(3, "resp-1", "Bash"),
    reasoning(4, "resp-2"), // 跨阶段前的空过渡思考（后接 TodoWrite 与下一阶段 Bash）
    tool(5, "resp-3", "TodoWrite"),
    tool(6, "resp-3", "Bash"),
    reasoning(7, "resp-4"), // 末尾孤立无旁白思考
    tool(8, "resp-5", "TodoWrite"),
    reasoning(9, "resp-5"), // 末尾第二条孤立无旁白思考
  ];

  // Phase 1 切片内看不到 row 6，但通过 reasoningContextRows 可识别 row 4 属于跨阶段过渡思考。
  const phase1Items = buildAssistantWorkRenderItems(
    allRows.slice(0, 4),
    { messageStreamShowReasoning: true, messageStreamFirstReasoningRowId: 1 },
    { showTodoToolCalls: false, reasoningContextRows: allRows },
  );
  assert.deepEqual(
    phase1Items.flatMap((it) =>
      it.kind === "row" && it.row.kind === "reasoning" ? [it.row.rowId] : [],
    ),
    [1],
  );

  // 已收口状态下，末尾孤立无旁白思考 row 7、row 9 一并隐藏；且隐藏 TodoWrite 不打断 row 3 与 row 6 的 executeGroup。
  const fullSettled = buildAssistantWorkRenderItems(
    allRows,
    { messageStreamShowReasoning: true, messageStreamFirstReasoningRowId: 1 },
    { showTodoToolCalls: false, reasoningContextRows: allRows, stageTailIsRunning: false },
  );
  assert.deepEqual(
    fullSettled.flatMap((it) =>
      it.kind === "row" && it.row.kind === "reasoning" ? [it.row.rowId] : [],
    ),
    [1],
  );
  assert.equal(
    fullSettled.some(
      (it) => it.kind === "executeGroup" && it.rows.map((r) => r.rowId).join(",") === "3,6",
    ),
    true,
  );

  // 运行中尾部暂不隐藏刚完成的孤立思考，防止正文尚未到达前短暂闪烁。
  const tailRunning = buildAssistantWorkRenderItems(
    [reasoning(1, "resp-1"), tool(2, "resp-1", "Bash"), reasoning(3, "resp-2")],
    { messageStreamShowReasoning: true, messageStreamFirstReasoningRowId: 1 },
    { stageTailIsRunning: true },
  );
  assert.deepEqual(
    tailRunning.flatMap((it) =>
      it.kind === "row" && it.row.kind === "reasoning" ? [it.row.rowId] : [],
    ),
    [1, 3],
  );

  // 纯思考无工具段即使已完成也保留。
  const pureReasoning = buildAssistantWorkRenderItems(
    [reasoning(1, "resp-1"), reasoning(2, "resp-2")],
    { messageStreamShowReasoning: true, messageStreamFirstReasoningRowId: 1 },
    { stageTailIsRunning: false },
  );
  assert.deepEqual(
    pureReasoning.flatMap((it) =>
      it.kind === "row" && it.row.kind === "reasoning" ? [it.row.rowId] : [],
    ),
    [1, 2],
  );
});
