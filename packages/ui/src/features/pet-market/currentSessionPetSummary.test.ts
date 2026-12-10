import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSnapshot, ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import { currentSessionPetSummary } from "./currentSessionPetSummary.js";

function snapshot(rows: unknown[], patch: Partial<ConversationSnapshot> = {}) {
  return {
    sessionId: "current",
    meta: { title: "Current task" },
    config: { provider: "fixture", model: "demo" },
    control: { phase: "running" },
    pendingInteractions: [],
    rows: { window: rows as ConversationRow[], totalCount: rows.length, firstRowId: null },
    plan: null,
    ...patch,
  } as ConversationSnapshot;
}
function summary(value: ConversationSnapshot) {
  return currentSessionPetSummary("current", { status: "live", snapshot: value });
}
const header = {
  kind: "turnHeader",
  rowId: 2,
  turnId: "current-turn",
  state: "running",
  startedAt: 1000,
};
const tool = {
  kind: "toolCall",
  rowId: 3,
  turnId: "current-turn",
  toolName: "Read",
  toolCallId: "read",
  status: "success",
  input: { file_path: "src/main.ts" },
};

test("桌宠摘要只含当前回合的最近操作，不展示思考和回复正文", () => {
  const result = summary(
    snapshot([
      { ...tool, rowId: 1, turnId: "old-turn", toolName: "old-secret" },
      header,
      tool,
      {
        kind: "reasoning",
        rowId: 4,
        turnId: "current-turn",
        state: "complete",
        text: "private reasoning",
      },
      { ...tool, rowId: 5, toolName: "Bash", input: { command: "pnpm test" } },
      {
        kind: "assistantText",
        rowId: 6,
        turnId: "current-turn",
        state: "streaming",
        text: "private answer",
      },
    ]),
  );
  assert.equal(result.status, "running");
  assert.equal(result.details?.stage, "replying");
  assert.equal(result.details?.visibleStepCount, 2);
  assert.equal(result.details?.recent.length, 3);
  assert.equal(result.details?.recent[0]?.detail, "src/main.ts");
  assert.doesNotMatch(JSON.stringify(result), /private|old-secret/);
});

test("计划来自真实投影，缺席不产生百分比；无 header 的截断窗口仍可摘要操作", () => {
  const value = snapshot([{ ...tool, status: "running" }], {
    plan: {
      updatedAt: 1,
      items: [
        { id: "a", content: "done", status: "completed" },
        { id: "b", content: "working", status: "inProgress" },
        { id: "c", content: "later", status: "pending" },
      ],
    },
  });
  assert.deepEqual(summary(value).details?.plan, { completed: 1, total: 3 });
  assert.equal(summary(value).details?.stage, "tool");
  assert.equal(summary(value).details?.turn, undefined);
  assert.equal(summary(snapshot([])).details?.plan, undefined);
});

test("工具详情限长，只用结构化路径或命令，不转储 prompt、输出或 inputText", () => {
  const result = summary(
    snapshot([
      header,
      {
        ...tool,
        input: { path: "x".repeat(1000), prompt: "hidden prompt" },
        inputText: "hidden input",
        output: "hidden output",
      },
    ]),
  );
  assert.ok(result.details!.recent[0]!.detail!.length <= 160);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  const withoutPath = summary(snapshot([header, { ...tool, input: { prompt: "hidden prompt" } }]));
  assert.equal(withoutPath.details?.recent[0]?.detail, undefined);
});

test("等待输入覆盖流式阶段；新一轮尚未产生 header 时不复用旧轮动作", () => {
  const pending = snapshot([header, tool], {
    pendingInteractions: [{ kind: "permission" }] as ConversationSnapshot["pendingInteractions"],
  });
  assert.equal(summary(pending).details?.stage, "needsInput");
  const next = summary(snapshot([{ ...header, state: "completedSuccess" }, tool]));
  assert.equal(next.details?.recent.length, 0);
  assert.equal(next.details?.turn, undefined);
  assert.equal(
    summary(
      snapshot([
        header,
        { kind: "reasoning", rowId: 4, turnId: "current-turn", state: "streaming" },
      ]),
    ).details?.stage,
    "thinking",
  );
});

test("草稿、换会话和断线立即清除旧气泡详情", () => {
  const value = snapshot([header, tool]);
  for (const sessionId of [null, "other"])
    assert.equal(
      currentSessionPetSummary(sessionId, { status: "live", snapshot: value }).details,
      null,
    );
  assert.deepEqual(currentSessionPetSummary("current", { status: "connecting", snapshot: value }), {
    status: "offline",
    details: null,
  });
});
