import test from "node:test";
import assert from "node:assert/strict";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import {
  conversationWorkOverview,
  conversationWorkPhases,
  conversationLiveWorkAction,
} from "./conversationWorkOverview.js";

const tool = (rowId: number, status: ToolCallRow["status"], description: string): ToolCallRow => ({
  kind: "toolCall",
  rowId,
  createdAt: rowId,
  createdAtSeq: rowId,
  turnId: "turn",
  entityId: String(rowId),
  toolCallId: String(rowId),
  status,
  toolName: "Bash",
  inputText: "",
  input: { description },
});

test("live and historical overview retains scoped failure while another operation proceeds", () => {
  const failure = tool(1, "error", "Release checks");
  const running = tool(2, "running", "Verify remote tag");
  const current = conversationWorkOverview([failure, running]);
  assert.equal(current?.action, "Verify remote tag");
  assert.equal(current?.failure, "Release checks");
  assert.equal(current?.status, "running");
  assert.equal(
    conversationWorkOverview([failure, { ...running, status: "success" }])?.status,
    "success",
  );
  assert.equal(conversationWorkOverview([tool(3, "success", "Only operation")]), undefined);
});

test("approval remains actionable and a background checklist never takes over the status", () => {
  const approved = tool(1, "pendingApproval", "Write file");
  const todo = { ...tool(3, "running", "Planning"), toolName: "TodoWrite" };
  assert.equal(conversationWorkOverview([approved, todo])?.requiresAttention, true);
  assert.equal(conversationWorkOverview([tool(2, "success", "Build"), todo])?.action, "Build");
});

test("phase boundaries follow explicit plan changes and preserve every source row in order", () => {
  const plan = (id: number, title: string): ToolCallRow => ({
    ...tool(id, "success", ""),
    toolName: "TodoWrite",
    input: { todos: [{ content: title, status: "in_progress" }] },
  });
  const rows = [
    tool(1, "success", "Original"),
    plan(2, "Baseline"),
    tool(3, "success", "Check"),
    plan(4, "Baseline"),
    plan(5, "Publish"),
    tool(6, "error", "Verify tag"),
  ];
  const phases = conversationWorkPhases(rows);
  assert.deepEqual(
    phases.map((p) => p.title),
    [undefined, "Baseline", "Publish"],
  );
  assert.deepEqual(
    phases.flatMap((p) => p.rows),
    rows,
  );
  assert.deepEqual(
    conversationWorkPhases([...rows, tool(7, "success", "Check")]).map((p) => p.rows[0]?.rowId),
    [1, 2, 5],
  );
});

test("a compound tool may succeed while a named child reports a nonzero exit", () => {
  const check = {
    ...tool(1, "success", "Primary worktree checks"),
    output: { text: "test:release exit: 1\nverify:pre-push exit: 0" },
  };
  assert.deepEqual(
    conversationWorkOverview([check, tool(2, "success", "Verify clean tree")])?.reportedExit,
    { name: "test:release", code: "1", source: "Primary worktree checks" },
  );
  assert.equal(
    conversationWorkOverview([
      { ...check, output: { text: 'Write-Output "test:release exit: 1"' } },
      tool(2, "success", "Verify clean tree"),
    ])?.reportedExit,
    undefined,
  );
});

test("anonymous or split exit codes never borrow a label from the preceding output line", () => {
  for (const separator of ["\n", "\r\n"]) {
    for (const lines of [
      ["Finished in 100ms.", "exit: 1"],
      ["Build exit:", "1"],
      ["Build exit", ": 1"],
    ]) {
      const check = { ...tool(1, "success", "Probe"), output: { text: lines.join(separator) } };
      assert.equal(
        conversationWorkOverview([check, tool(2, "running", "Next step")])?.reportedExit,
        undefined,
      );
    }
  }
});

test("directory rule deferral keeps the retry separate from genuine failures", () => {
  const edit = {
    ...tool(2, "error", ""),
    toolName: "Edit",
    error: { code: "directory_instructions_deferred", message: "Rules loaded" },
  };
  const earlier = tool(1, "error", "Build failed");
  const current = conversationWorkOverview([earlier, edit]);
  assert.equal(current?.status, "deferred");
  assert.equal(current?.failure, "Build failed");
  const retry = { ...edit, status: "running" as const, error: undefined };
  assert.equal(conversationWorkOverview([edit, retry])?.status, "running");
  assert.equal(conversationWorkOverview([edit, retry])?.failure, undefined);
  const message =
    "The target directory instructions have just been loaded. Review them in the next request before deciding whether to call this tool again.";
  for (const code of ["fault.runtime.toolFailed", "tool_execution_failed"]) {
    assert.equal(
      conversationWorkOverview([{ ...edit, error: { code, message } }, retry])?.failure,
      undefined,
    );
    assert.equal(
      conversationWorkOverview([
        { ...edit, error: { code, message: "File changed since read" } },
        retry,
      ])?.failure,
      "Edit",
    );
    assert.equal(
      conversationWorkOverview([{ ...edit, toolName: "Custom", error: { code, message } }, retry])
        ?.failure,
      "Custom",
    );
  }
});

test("live work prioritizes an active foreground action and never exposes command bodies", () => {
  const completed = tool(2, "success", "Completed recent check");
  const blank = { ...tool(1, "running", " "), input: { command: "private command" } };
  const background = { ...tool(3, "running", "Background job"), backgrounded: true as const };
  const streaming = tool(4, "inputStreaming", "Still reading arguments");
  assert.deepEqual(conversationLiveWorkAction([blank, completed, background, streaming]), {
    name: "Bash",
    running: true,
  });
  assert.deepEqual(conversationLiveWorkAction([completed, background, streaming]), {
    name: "Completed recent check",
    running: false,
  });
  assert.equal(
    conversationLiveWorkAction([tool(1, "cancelled", "Cancelled"), background, streaming]),
    undefined,
  );
});
