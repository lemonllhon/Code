import assert from "node:assert/strict";
import test from "node:test";
import type { SubagentRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { resolveEffectiveWaveMemberStatus } from "./ConversationAgentWaveGroup.js";
import { adaptToolCallRow } from "./toolCallRowAdapter.js";

const row: ToolCallRow = {
  rowId: 1,
  turnId: "turn",
  createdAt: 10,
  createdAtSeq: 1,
  kind: "toolCall",
  toolCallId: "job",
  toolName: "Agent",
  inputText: "{}",
  status: "error",
  startedAt: 10,
  endedAt: 20,
  error: { code: "previous-attempt", message: "previous-error" },
  output: { text: "previous-output" },
};
const child: SubagentRow = {
  rowId: 2,
  turnId: "turn",
  createdAt: 12,
  createdAtSeq: 2,
  kind: "subagent",
  parentToolCallId: "job",
  childSessionId: "child",
  orchestration: { id: "task", agentId: "agent", attempt: "second" },
  subagentType: "backend",
  status: "running",
  summaryText: "New attempt",
  backgrounded: true,
  startedAt: 30,
};

for (const status of ["running", "success"] as const) {
  test(
    "a resumed assignment displays the latest " + status + " attempt on its card and wave",
    () => {
      const subagentRow = { ...child, status, endedAt: status === "running" ? undefined : 44 };
      const { toolCall } = adaptToolCallRow(row, subagentRow);
      assert.equal(toolCall.status, status === "running" ? "in_progress" : "completed");
      assert.equal(toolCall.startedAt, subagentRow.startedAt);
      assert.equal(toolCall.endedAt, subagentRow.endedAt);
      assert.equal(toolCall.agentFailureMessageId, undefined);
      assert.equal(toolCall.output, undefined);
      assert.equal(toolCall.error, undefined);
      assert.doesNotMatch(JSON.stringify(toolCall), /previous-|failed/);
      assert.equal(
        resolveEffectiveWaveMemberStatus({ kind: "agentToolCall", key: "job", row, subagentRow }),
        status,
      );
      assert.equal(row.status, "error");
    },
  );
}

test("legacy or foreground running children retain the terminal parent fallback", () => {
  for (const subagentRow of [
    { ...child, backgrounded: undefined },
    { ...child, orchestration: undefined },
  ]) {
    assert.equal(adaptToolCallRow(row, subagentRow).toolCall.status, "failed");
    assert.equal(
      resolveEffectiveWaveMemberStatus({ kind: "agentToolCall", key: "job", row, subagentRow }),
      "failed",
    );
  }
});
