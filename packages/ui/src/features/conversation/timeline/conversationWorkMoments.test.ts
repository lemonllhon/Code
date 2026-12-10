import assert from "node:assert/strict";
import test from "node:test";
import type { ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import {
  buildConversationWorkMoments,
  hasConversationWorkMoments,
  latestConversationActivityRowId,
  resolvePinnedMomentRows,
  conversationMomentTitle,
} from "./conversationWorkMoments.js";
import type { ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";
import { prepareCuaGroupFlowItems } from "./conversationCuaGroups.js";

const base = (rowId: number) => ({
  rowId,
  createdAt: 100_000 + 1000 * rowId,
  createdAtSeq: rowId,
  turnId: "t",
});
const bash = (rowId: number): ToolCallRow => ({
  ...base(rowId),
  kind: "toolCall",
  toolName: "Bash",
  status: "success",
  toolCallId: String(rowId),
  inputText: "",
  input: { command: "hidden command", description: "Check release" },
});
const task = (rowId: number, content: string): ToolCallRow => ({
  ...bash(rowId),
  toolName: "TodoWrite",
  input: { todos: [{ content, status: "in_progress" }] },
});
const reasoning = (n: number) => ({
  ...base(n),
  kind: "reasoning" as const,
  text: "private reasoning",
  state: "complete" as const,
});
const labels = {
  readDocs: "Review project documentation",
  read: "Explore project files",
  editDocs: "Update project documentation",
  edit: "Update project files",
  execute: "Run command",
  failed: (action: string) => action + " failed",
};

test("named moments follow explicit phase boundaries and keep a stable selection across later rows", () => {
  const history = (last: number): ConversationTurnFlowItem[] => [
    {
      kind: "assistantHistory",
      rows: [
        bash(1),
        task(24, "Baseline"),
        bash(25),
        task(27, "Baseline"),
        task(58, "Check"),
        bash(59),
        bash(last),
      ],
    },
  ];
  const moments = buildConversationWorkMoments(history(70), 100_000, {}, labels);
  assert.deepEqual(
    moments.map((m) => [m.title, m.time, m.rows.map((row) => row.rowId)]),
    [
      ["Check release", "00:01", [1]],
      ["Baseline", "00:24", [25]],
      ["Check", "00:58", [59, 70]],
    ],
  );
  const replay = buildConversationWorkMoments(history(75), 100_000, {}, labels);
  assert.deepEqual(
    replay.map((m) => m.id),
    moments.map((m) => m.id),
  );
  assert.deepEqual(
    moments.at(-1)?.rows.map((row) => row.rowId),
    [59, 70],
  );
});

test("filters invisible, child, background and approval work without exposing reasoning or raw commands in names", () => {
  const excluded: ConversationTurnFlowItem[] = [
    {
      kind: "assistantHistory",
      rows: [
        reasoning(1),
        { ...bash(2), input: { source: "subagent" } },
        { ...bash(3), backgrounded: true },
        { ...bash(4), status: "pendingApproval" },
        { ...bash(5), toolName: "AskUserQuestion" },
        { ...bash(6), toolName: "ExitPlanMode" },
      ],
    },
    {
      kind: "assistantText",
      latest: true,
      row: { ...base(7), kind: "assistantText", text: "final answer", state: "complete" },
    },
  ];
  assert.equal(hasConversationWorkMoments(excluded, {}), false);
  const flows: ConversationTurnFlowItem[] = [
    ...excluded,
    { kind: "assistantHistory", rows: [{ ...bash(8), input: { command: "hidden command" } }] },
  ];
  const visibility = { messageStreamFirstReasoningRowId: 1 };
  assert.equal(hasConversationWorkMoments(flows, visibility), false);
  assert.deepEqual(
    buildConversationWorkMoments(flows, undefined, visibility, labels).map((m) => [
      m.title,
      m.time,
      m.rows.map((row) => row.rowId),
    ]),
    [],
  );
});

test("unknown timestamps omit elapsed time; repeated work after a different task is distinct", () => {
  const flows: ConversationTurnFlowItem[] = [
    {
      kind: "assistantHistory",
      rows: [{ ...bash(1), createdAt: 0 }, { ...bash(2), toolName: "Edit" }, bash(3)],
    },
  ];
  const moments = buildConversationWorkMoments(flows, 200_000, {}, labels);
  assert.equal(moments[0]?.time, undefined);
  assert.equal(moments[1]?.time, undefined);
  assert.equal(moments.length, 3);
  assert.notEqual(moments[0]?.id, moments[2]?.id);
});

test("a shell still waiting for its command does not open an empty moment", () => {
  const shell = { ...bash(8), status: "running" as const, input: {} };
  const items: ConversationTurnFlowItem[] = [{ kind: "assistantHistory", rows: [shell] }];
  assert.equal(hasConversationWorkMoments(items, {}), false);
  assert.equal(buildConversationWorkMoments(items, 100_000, {}, labels).length, 0);
});

test("operation names distinguish files while office mode and reasoning expose no raw detail", () => {
  const items: ConversationTurnFlowItem[] = [
    {
      kind: "assistantHistory",
      rows: [
        { ...bash(1), toolName: "Read", input: { file_path: "/private/deep/a.ts" } },
        {
          ...bash(2),
          toolName: "Edit",
          input: { filePath: "C:\\private\\b.ts", new_string: "secret replacement" },
        },
        { ...base(3), kind: "assistantText", state: "complete", text: "::internal-protocol" },
        bash(4),
      ],
    },
  ];
  const moments = buildConversationWorkMoments(items, 100_000, {}, labels);
  assert.deepEqual(
    moments.map((m) => conversationMomentTitle(m, false)),
    [labels.read, labels.edit, "Check release"],
  );
  assert.deepEqual(
    moments.map((m) => conversationMomentTitle(m, true)),
    [labels.read, labels.edit, labels.execute],
  );
});

test("unplanned release history groups documentation work and preserves each selected detail", () => {
  const doc = (id: number, toolName: string, file_path: string) => ({
    ...bash(id),
    toolName,
    input: { file_path },
  });
  const items: ConversationTurnFlowItem[] = [
    {
      kind: "assistantHistory",
      rows: [
        reasoning(1),
        bash(2),
        reasoning(3),
        doc(4, "Read", "README.md"),
        doc(5, "Read", "README_zh.md"),
        reasoning(6),
        doc(7, "Edit", "AGENTS.md"),
        doc(8, "Edit", "README.md"),
        doc(9, "Edit", "README_zh.md"),
        bash(10),
        { ...base(11), kind: "assistantText", state: "complete", text: "Follow-up progress." },
      ],
    },
  ];
  const options = { messageStreamShowReasoning: true };
  const moments = buildConversationWorkMoments(items, 100_000, options, labels);
  assert.deepEqual(
    moments.map((m) => [m.time, m.title, m.rows.map((row) => row.rowId)]),
    [
      ["00:02", "Check release", [2]],
      ["00:04", labels.readDocs, [4, 5]],
      ["00:07", labels.editDocs, [7, 8, 9]],
      ["00:10", "Check release", [10, 11]],
    ],
  );
  assert.deepEqual(
    resolvePinnedMomentRows(moments[2]!, items, options).map((row) => row.rowId),
    [7, 8, 9],
  );
});

test("a failed check and its successful retry can be reviewed separately", () => {
  const rows = [bash(1), { ...bash(2), status: "error" as const }, bash(3)];
  const moments = buildConversationWorkMoments(
    [{ kind: "assistantHistory", rows }],
    100_000,
    {},
    labels,
  );
  assert.deepEqual(
    moments.map((m) => m.title),
    ["Check release", "Check release failed", "Check release"],
  );
});

test("read watermark survives a frozen selection and notices a new final answer", () => {
  const items: ConversationTurnFlowItem[] = [
    { kind: "assistantHistory", rows: [bash(1), reasoning(2)] },
  ];
  const watermark = latestConversationActivityRowId(items, {});
  assert.equal(watermark, 1);
  assert.equal(latestConversationActivityRowId(items, {}, watermark), undefined);
  const completed: ConversationTurnFlowItem[] = [
    ...items,
    {
      kind: "assistantText",
      latest: true,
      row: { ...base(3), kind: "assistantText", state: "complete", text: "Done." },
    },
  ];
  assert.equal(latestConversationActivityRowId(completed, {}, watermark), 3);
  assert.equal(latestConversationActivityRowId(completed, {}, 3), undefined);
});

test("pinned rows keep original values only for current eligible history identities", () => {
  const original = { ...bash(4), entityId: "original", status: "running" as const };
  const replaced = { ...bash(5), entityId: "gone" };
  const thought = reasoning(6);
  const child = bash(7);
  const old = { id: "phase", title: "Checks", rows: [bash(3), original, replaced, thought, child] };
  const flow: ConversationTurnFlowItem[] = [
    {
      kind: "assistantHistory",
      rows: [
        { ...original, status: "success" },
        { ...replaced, entityId: "new" },
        thought,
        { ...child, input: { source: "subagent" } },
      ],
    },
  ];
  const resolved = resolvePinnedMomentRows(old, flow, {});
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0], original);
  assert.deepEqual(resolvePinnedMomentRows(old, flow, { messageStreamShowReasoning: true }), [
    original,
  ]);
});

test("thinking statuses never name a moment, enter its details or advance its watermark", () => {
  const options = { messageStreamShowReasoning: true, messageStreamShowTodos: true };
  const note = {
    ...base(4),
    kind: "assistantText" as const,
    state: "complete" as const,
    text: "Thinking…",
  };
  const history = [
    task(1, "正在思考…"),
    reasoning(2),
    { ...bash(3), input: { command: "echo ok", description: "Reasoning" } },
    note,
  ];
  const items: ConversationTurnFlowItem[] = [{ kind: "assistantHistory", rows: history }];
  assert.equal(hasConversationWorkMoments(items, options), false);
  assert.deepEqual(buildConversationWorkMoments(items, 100_000, options, labels), []);
  assert.equal(
    latestConversationActivityRowId(
      [...items, { kind: "assistantText", latest: true, row: note }],
      options,
    ),
    undefined,
  );
  const work = {
    kind: "assistantHistory" as const,
    rows: [...history, bash(5), task(6, "修复思考面板"), bash(7)],
  };
  assert.deepEqual(
    buildConversationWorkMoments([work], 100_000, options, labels).map((m) => [
      m.title,
      m.rows.map((r) => r.rowId),
    ]),
    [
      ["Check release", [5]],
      ["修复思考面板", [6, 7]],
    ],
  );
});

test("streamed reasoning later grouped under computer use cannot leak from an old snapshot", () => {
  const thought = { ...reasoning(1), assistantResponseId: "r" };
  const cua = { ...bash(2), assistantResponseId: "r", toolName: "mcp__computer-use__click" };
  const flow = prepareCuaGroupFlowItems([{ kind: "assistantHistory", rows: [thought, cua] }], {
    enabled: true,
    stageTailIsRunning: true,
  });
  assert.equal(flow[0]?.kind, "cuaGroup");
  assert.deepEqual(
    resolvePinnedMomentRows({ id: "1", title: "Thought", rows: [thought] }, flow, {
      messageStreamShowReasoning: true,
    }),
    [],
  );
});
