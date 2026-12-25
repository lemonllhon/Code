import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantTextRow, ToolCallRow, UserInputRow } from "@lcode/shared/lcode-protocol-v4";
import {
  conversationHistoryEnUS,
  conversationHistoryZhCN,
} from "@/shared/i18n/locales/conversationHistory.js";
import {
  buildConversationExecutionCardModel,
  formatSingleLineNarrationPreview,
  partitionWorkSegmentFlowItems,
} from "./conversationExecutionCardModel.js";

function makeTool(
  rowId: number,
  toolName: string,
  status: ToolCallRow["status"],
  input: unknown = {},
): ToolCallRow {
  return {
    kind: "toolCall",
    rowId,
    turnId: "turn-1",
    entityId: `tool-${rowId}`,
    createdAt: rowId * 1_000,
    createdAtSeq: rowId,
    toolCallId: `call-${rowId}`,
    toolName,
    status,
    input,
    inputText: JSON.stringify(input),
  };
}

test("LSP is counted as one semantic search in the main conversation", () => {
  const model = buildConversationExecutionCardModel([makeTool(1, "LSP", "success")]);
  assert.deepEqual(model.categories, [{ key: "search", count: 1 }]);
});

test("L13: buildConversationExecutionCardModel aggregates step counts, tool categories, and latest TodoWrite plan", () => {
  const rows = [
    makeTool(1, "TodoWrite", "success", {
      todos: [
        { id: "t1", content: "Inspect repository layout", status: "in_progress" },
        { id: "t2", content: "Implement unified card", status: "pending" },
      ],
    }),
    makeTool(2, "Read", "success", { file_path: "src/app.ts" }),
    makeTool(3, "Outline", "success", { file_path: "src/card.tsx" }),
    makeTool(4, "Grep", "success", { pattern: "ConversationExecutionCard" }),
    makeTool(5, "Bash", "success", { command: "git status" }),
    makeTool(6, "BashBatch", "running", { cmds: ["pnpm lint", "pnpm typecheck"] }),
    makeTool(7, "Edit", "success", { file_path: "src/card.tsx" }),
    makeTool(8, "Git", "success", { command: "status" }),
    makeTool(9, "Agent", "running", { prompt: "Review diff" }),
    // 子代理镜像的工具与 TodoWrite 不计入主代理卡片统计或主计划清单
    makeTool(10, "Bash", "success", { command: "echo child", source: "subagent" }),
    makeTool(11, "TodoWrite", "success", {
      source: "subagent",
      todos: [{ id: "child-1", content: "Child task", status: "in_progress" }],
    }),
    // 主代理更新清单进度
    makeTool(12, "TodoWrite", "success", {
      todos: [
        { id: "t1", content: "Inspect repository layout", status: "completed" },
        { id: "t2", content: "Implement unified card", status: "in_progress" },
      ],
    }),
  ];

  const model = buildConversationExecutionCardModel(rows);
  assert.equal(model.totalSteps, 8);
  assert.equal(model.completedSteps, 6);
  assert.deepEqual(model.categories, [
    { key: "search", count: 3 },
    { key: "command", count: 2 },
    { key: "edit", count: 1 },
    { key: "git", count: 1 },
    { key: "agent", count: 1 },
  ]);
  assert.equal(model.activePhaseTitle, "Implement unified card");
  assert.deepEqual(model.planSteps, [
    { id: "t1", title: "Inspect repository layout", status: "completed" },
    { id: "t2", title: "Implement unified card", status: "in_progress" },
  ]);
});

test("the checklist changes only on committed main-agent writes, including an explicit clear", () => {
  const rows = [
    makeTool(1, "TodoWrite", "success", {
      todos: [{ id: "last", content: "Check remote references", status: "in_progress" }],
    }),
  ];
  for (const status of [
    "running",
    "pendingApproval",
    "inputStreaming",
    "error",
    "cancelled",
  ] as const) {
    rows.push(makeTool(rows.length + 1, "TodoWrite", status, { todos: [] }));
    assert.equal(buildConversationExecutionCardModel(rows).planSteps[0]?.id, "last", status);
  }
  rows.push(
    makeTool(7, "TodoWrite", "success", { todos: [{ status: "completed" }] }),
    makeTool(8, "TodoWrite", "success", { source: "subagent", todos: [] }),
    makeTool(9, "TodoRead", "success", { todos: [] }),
  );
  assert.equal(buildConversationExecutionCardModel(rows).planSteps[0]?.id, "last");
  rows.push(makeTool(10, "TodoWrite", "success", { todos: [] }));
  assert.deepEqual(buildConversationExecutionCardModel(rows).planSteps, []);
});

test("a TodoWrite receipt overrides the proposed 5/6 checklist and can clear it", () => {
  const todos = Array.from({ length: 6 }, (_, i) => ({
    content: `Step ${i + 1}`,
    status: i === 5 ? "in_progress" : "completed",
  }));
  const row = makeTool(1, "TodoWrite", "success", { todos });
  const project = (text: string) =>
    buildConversationExecutionCardModel([{ ...row, output: { text } }]).planSteps;
  const committed = todos.map((step) => ({ ...step, status: "completed" }));
  const steps = project(JSON.stringify({ oldTodos: todos, todos: committed }));
  assert.equal(steps.filter((step) => step.status === "completed").length, 6);
  assert.deepEqual(project(JSON.stringify({ todos: [] })), []);
  const proposed = buildConversationExecutionCardModel([row]).planSteps;
  assert.equal(proposed.filter((step) => step.status === "completed").length, 5);
  assert.deepEqual(project("ok"), proposed);
  assert.deepEqual(project('{"todos":['), proposed);
});

test("L13: formatSingleLineNarrationPreview collapses multi-line markdown narration and locale keys are complete", () => {
  assert.equal(formatSingleLineNarrationPreview("   \n  "), undefined);
  assert.equal(
    formatSingleLineNarrationPreview("## Step 1\nChecking `tags` across **remotes**.\n\nLine 2."),
    "Step 1 Checking tags across remotes. Line 2.",
  );
  const long = "A".repeat(200);
  const clipped = formatSingleLineNarrationPreview(long, 30);
  assert.ok(clipped && clipped.length <= 30 && clipped.endsWith("…"));

  for (const key of [
    "chat.history.card.runningTitle",
    "chat.history.card.completedTitle",
    "chat.history.card.endedTitle",
    "chat.history.card.uncheckedTodo",
    "chat.history.card.stoppedTitle",
    "chat.history.card.stepsProgress",
    "chat.history.card.stepsTotal",
    "chat.history.card.duration",
    "chat.history.card.category.search",
    "chat.history.card.category.command",
    "chat.history.card.category.edit",
    "chat.history.card.category.git",
    "chat.history.card.category.agent",
    "chat.history.card.updatingStatus",
  ] as const) {
    assert.ok(conversationHistoryZhCN[key], `missing zh-CN key ${key}`);
    assert.ok(conversationHistoryEnUS[key], `missing en-US key ${key}`);
  }
});

test("L13: partitionWorkSegmentFlowItems separates leading user input, contiguous history, and trailing reply", () => {
  const user: UserInputRow = {
    kind: "userInput",
    origin: "realUser",
    rowId: 1,
    turnId: "turn-1",
    createdAt: 1_000,
    createdAtSeq: 1,
    text: "Run checks",
  };
  const reply: AssistantTextRow = {
    kind: "assistantText",
    rowId: 3,
    turnId: "turn-1",
    createdAt: 3_000,
    createdAtSeq: 3,
    text: "All done",
    state: "complete",
  };
  const tool = makeTool(2, "Read", "success");

  const partitioned = partitionWorkSegmentFlowItems([
    { kind: "userInput", row: user },
    { kind: "assistantHistory", rows: [tool] },
    { kind: "assistantText", row: reply, latest: true },
  ]);
  assert.equal(partitioned.leading.length, 1);
  assert.equal(partitioned.history.length, 1);
  assert.equal(partitioned.trailing.length, 1);
  assert.equal(partitioned.leading[0]?.index, 0);
  assert.equal(partitioned.history[0]?.index, 1);
  assert.equal(partitioned.trailing[0]?.index, 2);
});
