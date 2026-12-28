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
