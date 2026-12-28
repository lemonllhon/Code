import test from "node:test";
import assert from "node:assert/strict";
import type { ReasoningRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { latestFoldedConversationProcessRow } from "./conversationLiveProcess.js";
import { buildAssistantWorkRenderItems } from "./conversationAssistantWorkItems.js";
import { toolCallRowToLegacyNode } from "./toolCallRowAdapter.js";
import { buildConversationExecutionCardModel } from "./conversationExecutionCardModel.js";
import { prepareCuaGroupFlowItems } from "./conversationCuaGroups.js";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import {
  conversationWorkOverview,
  conversationWorkPhases,
  shouldShowCollapsedWorkFailureWarning,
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
  assert.equal(conversationWorkOverview([approved])?.requiresAttention, true);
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

test("Robocopy status codes do not hide either a real copy failure or another command failure", () => {
  const rows = (output: string) => [
    { ...tool(1, "success", "Sync cfworker assets and run its checks"), output: { text: output } },
    tool(2, "success", "Verify release"),
  ];
  for (let code = 0; code < 8; code++) {
    assert.equal(
      conversationWorkOverview(rows("ROBOCOPY.EXE exit: " + code + "\r\ntest exit: 0"))
        ?.reportedExit,
      undefined,
    );
  }
  assert.equal(conversationWorkOverview(rows("robocopy exit: 8"))?.reportedExit?.code, "8");
  assert.equal(
    conversationWorkOverview(rows("test exit: 1\nrobocopy exit: 3"))?.reportedExit?.name,
    "test",
  );
});

test("tool input validation distinguishes rejected arguments from execution failure", () => {
  const rejected: ToolCallRow = {
    ...tool(1, "error", ""),
    toolName: "Git",
    error: {
      code: "fault.runtime.toolFailed",
      message:
        "InputValidationError: Git failed due to the following issue:\nAn unexpected parameter was provided",
    },
  };
  const next = tool(2, "success", "Verify published tag");
  assert.equal(conversationWorkOverview([rejected])?.status, "inputRejected");
  assert.equal(conversationWorkOverview([rejected, next])?.failureInputRejected, true);
  const failed = {
    ...rejected,
    error: { ...rejected.error!, message: "Git exited with code 128" },
  };
  assert.equal(conversationWorkOverview([failed])?.status, "error");
  assert.equal(conversationWorkOverview([failed, next])?.failureInputRejected, false);
  for (const code of ["fault.runtime.toolFailed", "tool_execution_failed"]) {
    const contextRead = {
      ...rejected,
      toolName: "ReadSessionContext",
      error: {
        code,
        message: "InputValidationError: ReadSessionContext failed due to an unexpected parameter.",
      },
    };
    assert.equal(conversationWorkOverview([contextRead])?.status, "inputRejected");
    assert.equal(
      conversationWorkOverview([
        contextRead,
        { ...contextRead, rowId: 2, status: "success", error: undefined },
      ])?.failureInputRejected,
      true,
    );
  }
  // 真实执行失败后紧跟无副作用的参数校验拒绝时，不能让后者覆盖真实执行失败。
  const realError = tool(1, "error", "Release checks");
  const laterRejected = { ...rejected, rowId: 2 };
  const recovered = tool(3, "success", "Verify tag");
  const overview = conversationWorkOverview([realError, laterRejected, recovered]);
  assert.equal(overview?.failure, "Release checks");
  assert.equal(overview?.failureInputRejected, false);

  // 折叠工作头告警降噪：仅先前参数校验被拒且已由后续成功调用自愈时不展示黄色叹号；
  // 当前最终步骤参数校验失败、或存在真实执行失败时仍展示告警。
  assert.equal(
    shouldShowCollapsedWorkFailureWarning(conversationWorkOverview([rejected, next])),
    false,
  );
  assert.equal(shouldShowCollapsedWorkFailureWarning(conversationWorkOverview([rejected])), true);
  assert.equal(
    shouldShowCollapsedWorkFailureWarning(conversationWorkOverview([failed, next])),
    true,
  );
  assert.equal(shouldShowCollapsedWorkFailureWarning(overview), true);
});

test("checklist-only refusals stay inspectable without inflating executed steps or hiding real failures", () => {
  const message =
    "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request.";
  const before = tool(1, "success", "Check inputs");
  const next = tool(3, "success", "Prepare release");
  const realFailure = tool(4, "error", "Verify build");
  for (const [code, detail, reason] of [
    ["todo_review_required", "localized diagnostic", "todoReview"],
    ["tool_not_found", message, "unavailable"],
    ["fault.runtime.toolFailed", message, "unavailable"],
  ] as const) {
    const blocked = { ...tool(2, "error", "Prepare release"), error: { code, message: detail } };
    const current = conversationWorkOverview([before, blocked]);
    assert.equal(conversationWorkOverview([blocked])?.nonExecutionReason, reason);
    assert.equal(current?.status, "deferred");
    assert.equal(current?.nonExecutionReason, reason);
    assert.equal(shouldShowCollapsedWorkFailureWarning(current), false);
    const node = toolCallRowToLegacyNode(blocked);
    assert.equal(node.toolCall.status, "deferred");
    assert.equal(node.toolCall.nonExecutionReason, reason);
    assert.deepEqual(node.toolCall.input, blocked.input);
    const rows = [before, blocked, next];
    assert.equal(buildAssistantWorkRenderItems(rows, {}).length, 3);
    assert.equal(conversationWorkOverview(rows)?.failure, undefined);
    assert.equal(shouldShowCollapsedWorkFailureWarning(conversationWorkOverview(rows)), false);
    const card = buildConversationExecutionCardModel(rows);
    assert.equal(card.totalSteps, 2);
    assert.equal(card.completedSteps, 2);
    assert.deepEqual(card.categories, [{ key: "command", count: 2 }]);
    const mixed = conversationWorkOverview([realFailure, blocked, next]);
    assert.equal(mixed?.failure, "Verify build");
    assert.equal(shouldShowCollapsedWorkFailureWarning(mixed), true);
    const cua = { ...blocked, toolName: "mcp__computer-use__click" };
    const cuaItems = buildAssistantWorkRenderItems([cua], {}, { enableCuaGrouping: true });
    assert.deepEqual(
      cuaItems.map((item) => item.kind),
      ["row"],
    );
  }
  for (const error of [
    { code: "fault.runtime.toolFailed", message: message + " extra" },
    { code: "outcome_unknown", message },
    { code: "permission_denied", message },
  ]) {
    assert.equal(
      conversationWorkOverview([{ ...realFailure, error }, next])?.failure,
      "Verify build",
    );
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

test("folded work follows the visible process order including thinking and later prose", () => {
  const latestConversationProcessRow = (
    rows: AssistantWorkRow[],
    context: Parameters<typeof latestFoldedConversationProcessRow>[1],
  ) => latestFoldedConversationProcessRow(rows, context, [{ kind: "assistantHistory", rows }]);
  const terminal = { ...tool(1, "running", "Benchmark"), input: { command: "node benchmark" } };
  const thought: ReasoningRow = {
    rowId: 2,
    turnId: "turn",
    createdAt: 2,
    createdAtSeq: 2,
    entityId: "r2",
    kind: "reasoning",
    state: "streaming",
    text: "Checking results",
  };
  const visible = { messageStreamShowReasoning: true };
  assert.equal(latestConversationProcessRow([terminal, thought], visible), thought);
  assert.equal(latestConversationProcessRow([terminal, thought], {}), terminal);
  assert.equal(
    latestConversationProcessRow([thought], { messageStreamFirstReasoningRowId: 2 }),
    thought,
  );
  const background = { ...terminal, rowId: 3, backgrounded: true as const };
  const pending = { ...terminal, rowId: 4, status: "inputStreaming" as const, input: {} };
  assert.equal(latestConversationProcessRow([terminal, background, pending], visible), terminal);
  assert.equal(
    latestConversationProcessRow([terminal, { ...thought, kind: "assistantText" }], visible),
    undefined,
  );
});

test("folded computer use resolves the group's last user-facing action without repeating an external group", () => {
  const click = {
    ...tool(10, "success", ""),
    toolName: "mcp__computer-use__left_click",
    assistantResponseId: "cu1",
  };
  const typeText = {
    ...tool(11, "running", ""),
    toolName: "mcp__computer-use__type",
    assistantResponseId: "cu1",
  };
  const message = {
    kind: "assistantText" as const,
    rowId: 12,
    turnId: "turn",
    entityId: "msg12",
    createdAt: 12,
    createdAtSeq: 12,
    text: "internal progress",
    state: "complete" as const,
    assistantResponseId: "cu1",
  };
  const rows = [click, typeText, message];
  for (const kind of ["assistantHistory", "assistantWork"] as const) {
    const flow = prepareCuaGroupFlowItems([{ kind, rows }], {
      enabled: true,
      stageTailIsRunning: true,
    });
    assert.equal(flow[0]?.kind, "cuaGroup");
    assert.equal(
      latestFoldedConversationProcessRow(rows, {}, flow),
      kind === "assistantHistory" ? typeText : undefined,
    );
  }
});
