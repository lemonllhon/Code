import test from "node:test";
import assert from "node:assert/strict";
import type { AssistantTextRow, ReasoningRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import type { AssistantWorkRow } from "./conversationTurnFlowItems.js";
import { buildConversationWorkCollapsibleSections } from "./conversationWorkCollapsibleSections.js";

const labels = {
  readDocs: "查阅项目文档",
  read: "查阅项目文件",
  editDocs: "更新项目文档",
  edit: "更新项目文件",
  execute: "执行命令",
  failed: (action: string) => `${action}失败`,
};

const base = (rowId: number) => ({
  rowId,
  createdAt: rowId * 1000,
  createdAtSeq: rowId,
  turnId: "turn-1",
  entityId: `row-${rowId}`,
});

const reasoning = (rowId: number, text: string): ReasoningRow => ({
  ...base(rowId),
  kind: "reasoning",
  state: "complete",
  text,
});

const prose = (rowId: number, text: string): AssistantTextRow => ({
  ...base(rowId),
  kind: "assistantText",
  state: "complete",
  text,
});

const tool = (
  rowId: number,
  toolName: string,
  input: Record<string, unknown>,
  status: ToolCallRow["status"] = "success",
): ToolCallRow => ({
  ...base(rowId),
  kind: "toolCall",
  toolCallId: `call-${rowId}`,
  toolName,
  status,
  inputText: "",
  input,
});

const todo = (rowId: number, activeTitle: string | null): ToolCallRow =>
  tool(rowId, "TodoWrite", {
    todos: activeTitle
      ? [{ content: activeTitle, status: "in_progress" }]
      : [{ content: "Done", status: "completed" }],
  });

test("folds both TodoWrite phases and subsequent unnamed action moments while absorbing opening preamble", () => {
  const rows: AssistantWorkRow[] = [
    reasoning(1, "先思考"),
    prose(2, "我会先确认当前分支和 tag 状态。"),
    todo(3, "确认基线、v5.4.0 tag 与远端 tag 状态"),
    tool(4, "Bash", { description: "检查基线" }),
    todo(5, "在隔离发行线生成 v5.4.1 提交与附注 tag"),
    tool(6, "Bash", { description: "生成隔离发行线" }),
    todo(7, null),
    reasoning(8, "继续跑回归"),
    tool(9, "Bash", { description: "运行发行回归测试套件" }),
    prose(10, "发行回归 232 通过，现在提交文件。"),
    tool(11, "Bash", { description: "提交发行文件并创建 v5.4.1 附注 tag" }),
    tool(12, "Grep", { path: "scripts" }),
    tool(13, "Read", { file_path: "package.json" }),
    tool(14, "Git", { command: "push" }, "error"),
  ];

  const sections = buildConversationWorkCollapsibleSections(
    rows,
    { messageStreamShowReasoning: true },
    labels,
    false,
  );

  assert.deepEqual(
    sections.map((section) => (section.kind === "collapsible" ? section.title : null)),
    [
      "确认基线、v5.4.0 tag 与远端 tag 状态",
      "在隔离发行线生成 v5.4.1 提交与附注 tag",
      "运行发行回归测试套件",
      "提交发行文件并创建 v5.4.1 附注 tag",
      "查阅项目文件",
    ],
  );
  // 首位纯开场白归入首个折叠时刻，同时锚点 key 仍绑定 TodoWrite 所在行不漂移。
  assert.equal(sections[0]?.key, "row-3");
  assert.deepEqual(
    sections.flatMap((section) => section.rows.map((row) => row.rowId)),
    rows.map((row) => row.rowId),
  );
});

test("unplanned turns fold each work moment into collapsible sections matching moment menu labels", () => {
  const rows: AssistantWorkRow[] = [
    prose(1, "先读取文档再修改配置"),
    tool(2, "Read", { file_path: "README.md" }),
    tool(3, "Read", { file_path: "AGENTS.md" }),
    tool(4, "Edit", { file_path: "src/app.ts" }),
    tool(5, "Bash", { description: "执行单测" }, "error"),
  ];

  const devSections = buildConversationWorkCollapsibleSections(rows, {}, labels, false);
  assert.deepEqual(
    devSections.map((section) => (section.kind === "collapsible" ? section.title : null)),
    ["查阅项目文档", "更新项目文件", "执行单测失败"],
  );

  const officeSections = buildConversationWorkCollapsibleSections(rows, {}, labels, true);
  assert.deepEqual(
    officeSections.map((section) => (section.kind === "collapsible" ? section.title : null)),
    ["查阅项目文档", "更新项目文件", "执行命令失败"],
  );
  assert.deepEqual(
    devSections.flatMap((section) => section.rows.map((row) => row.rowId)),
    [1, 2, 3, 4, 5],
  );
});

test("keeps pure narration without actionable work unfolded as plain section", () => {
  const rows: AssistantWorkRow[] = [reasoning(1, "思考"), prose(2, "普通说明")];
  const sections = buildConversationWorkCollapsibleSections(rows, {}, labels, false);
  assert.equal(sections.length, 1);
  assert.equal(sections[0]?.kind, "plain");
});

test("absorbs completed trailing pure reasoning into final collapsible phase while preserving live streaming reasoning", () => {
  const completedRows: AssistantWorkRow[] = [
    todo(1, "推送代码到 git.lemon.vin 并回查所有远端与哈希一致性"),
    tool(2, "Git", { action: "push", remote: "origin", refs: ["L-GO:refs/heads/main"] }),
    todo(3, null),
    reasoning(4, "汇总发行结果"),
  ];
  const completedSections = buildConversationWorkCollapsibleSections(
    completedRows,
    { messageStreamShowReasoning: true },
    labels,
    false,
  );
  assert.equal(completedSections.length, 1);
  assert.equal(completedSections[0]?.kind, "collapsible");
  assert.deepEqual(
    completedSections[0]?.rows.map((row) => row.rowId),
    [1, 2, 3, 4],
  );

  const streamingRows: AssistantWorkRow[] = [
    todo(1, "推送代码到 git.lemon.vin"),
    tool(2, "Git", { action: "push" }),
    todo(3, null),
    { ...reasoning(4, "仍在思考"), state: "streaming" },
  ];
  const streamingSections = buildConversationWorkCollapsibleSections(
    streamingRows,
    { messageStreamShowReasoning: true },
    labels,
    false,
  );
  assert.equal(streamingSections.length, 2);
  assert.equal(streamingSections[1]?.kind, "plain");
});
