import assert from "node:assert/strict";
import test from "node:test";
import type {
  ConversationRow,
  ConversationTopicWireCandidate,
  PlanState,
} from "@lcode/shared/lcode-protocol-v4";
import {
  createDesktopAssistantSessionProjection,
  type ProjectedSessionProgressUpdate,
} from "./desktopAssistantSessionProjection.js";
import { progressFrames, runningControl } from "./testing/progressFrames.js";

const row = { turnId: "turn-1", createdAt: 1, createdAtSeq: 1 };
const assistant = {
  ...row,
  kind: "assistantText",
  rowId: 3,
  text: "已",
  state: "streaming",
} as const;
const tool = {
  ...row,
  kind: "toolCall",
  rowId: 2,
  toolName: "ComputerUse",
  toolCallId: "tc",
  status: "running",
  inputText: "private-input",
} as const;
const plan: PlanState = {
  items: [
    { id: "a", content: "等待", status: "pending" },
    { id: "b", content: "下一步", status: "inProgress" },
  ],
  updatedAt: 1,
};
function fixture(rows: ConversationRow[] = [tool, assistant]) {
  const updates: ProjectedSessionProgressUpdate[] = [];
  const listeners: ((wire: ConversationTopicWireCandidate) => void)[] = [];
  const streams: ReturnType<typeof progressFrames>[] = [];
  const projection = createDesktopAssistantSessionProjection({
    agentService: {
      onDynamicConversationFrame: () => (cb: (wire: ConversationTopicWireCandidate) => void) => {
        listeners.push(cb);
        return { dispose() {} };
      },
      async subscribeConversationV4({ sessionId }: { sessionId: string }) {
        const subscriptionId = "sub-" + streams.length;
        const stream = progressFrames(listeners.at(-1)!, sessionId, subscriptionId, 960);
        streams.push(stream);
        const wires = stream.snapshot(
          streams.length === 1 ? rows : [],
          streams.length === 1 ? plan : null,
        );
        assert.ok(wires.length > 1);
        if (streams.length === 1)
          assert.equal(updates.length, 0, "initial frames must wait for the subscription ACK");
        return { ack: { subscriptionId } };
      },
    } as never,
    onUpdate: (update) => updates.push(update),
  });
  return { updates, projection, listeners, streams };
}
const target = {
  workspacePath: "/workspace",
  workspaceIdentity: "local-1",
  sessionId: "session-a",
};

test("drops stale approvals and replaces broken streams from a fresh snapshot on a sequence gap", async (t) => {
  const { updates, projection, streams, listeners } = fixture();
  t.after(() => projection.stop());
  await projection.watch(target);
  streams[0]!.deltas({
    op: "state.updated",
    patch: {
      pendingInteractions: [
        {
          interactionId: "i",
          kind: "permission",
          createdAt: 1,
          anchorRowId: 2,
          payload: {
            kind: "permission",
            toolName: "ComputerUse",
            toolCallId: "tc",
            summary: "打开页面",
            detail: {},
            options: [{ kind: "allowOnce", label: "允许一次", optionId: "yes" }],
          },
        },
      ],
    },
  });
  assert.equal(projection.getPendingApproval()?.allowOnceOptionId, "yes");
  assert.equal(projection.getPendingApproval(target)?.allowOnceOptionId, "yes");
  assert.equal(
    projection.getPendingApproval({ ...target, workspaceIdentity: "local-2" }),
    undefined,
  );
  assert.equal(projection.getPendingApproval({ ...target, sessionId: "session-b" }), undefined);
  const previous = updates.at(-1);
  const priorCount = updates.length;
  await projection.watch(target);
  assert.equal(streams.length, 1);
  assert.equal(updates.length, priorCount + 1);
  assert.deepEqual(updates.at(-1), previous);
  const topic = "conversation/session-a";
  listeners[0]!({
    wireVersion: 3,
    kind: "complete",
    topic,
    subscriptionId: "sub-0",
    deliveryKind: "online",
    logicalFrameId: "gap",
    logicalFrameOrdinal: 4,
    frame: {
      topic,
      subscriptionId: "sub-0",
      sentAt: 4,
      fromSeq: 3,
      toSeq: 4,
      payload: {
        kind: "deltas",
        deltas: [{ op: "row.delta", rowId: 3, path: "text", append: "private-gap" }],
      },
    },
  });
  assert.equal(updates.at(-1)?.phase, "disconnected");
  assert.equal(projection.getPendingApproval(), undefined);
  await Promise.resolve();
  assert.equal(streams.length, 2);
  assert.equal(updates.at(-1)?.phase, "running");
  assert.equal(updates.at(-1)?.replySummary, undefined);
  assert.doesNotMatch(JSON.stringify(updates), /private-gap/);
});

test("decodes fragmented V4 snapshot and coalesces only visible assistant text until completion", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { updates, projection, streams, listeners } = fixture([
    { ...row, kind: "reasoning", rowId: 1, text: "private-reasoning", state: "streaming" },
    tool,
    assistant,
  ]);
  t.after(() => projection.stop());
  await projection.watch(target);
  assert.equal(updates[0]?.workspaceKey, "local-1");
  assert.equal(updates[0]?.planSummary, "下一步");
  assert.match(updates[0]?.toolSummary ?? "", /ComputerUse/);
  assert.equal(updates[0]?.replySummary, "已");
  progressFrames(listeners[0]!, "session-b", "sub-0").snapshot();
  progressFrames(listeners[0]!, "session-a", "sub-other").snapshot();
  const stream = streams[0]!;
  stream.deltas(
    { op: "row.delta", rowId: 1, path: "text", append: "private-thought" },
    { op: "row.delta", rowId: 2, path: "inputText", append: "private-args" },
    { op: "row.delta", rowId: 2, path: "output.text", append: "private-output" },
  );
  stream.deltas({ op: "row.delta", rowId: 3, path: "text", append: "完" });
  const duplicate = stream.deltas({ op: "row.delta", rowId: 3, path: "text", append: "成" });
  duplicate.forEach(listeners[0]!);
  assert.equal(updates.length, 1);
  t.mock.timers.tick(120);
  assert.equal(updates.length, 2);
  assert.equal(updates.at(-1)?.replySummary, "已完成");
  stream.deltas({ op: "row.upserted", row: { ...tool, status: "success" } });
  assert.notEqual(updates[0]?.toolSummary, updates.at(-1)?.toolSummary);
  stream.deltas({ op: "row.delta", rowId: 3, path: "text", append: "。" });
  stream.deltas({
    op: "state.updated",
    patch: { control: { ...runningControl, phase: "completedSuccess", activeWorks: [] } },
  });
  assert.equal(updates.at(-1)?.phase, "completed");
  assert.equal(updates.at(-1)?.replySummary, "已完成。");
  t.mock.timers.tick(200);
  assert.equal(updates.length, 4);
  assert.doesNotMatch(JSON.stringify(updates), /private-/);
});

test("resets progress on a new turn, truncation and binding change; stale rows cannot restore previews", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { updates, projection, streams } = fixture();
  t.after(() => projection.stop());
  await projection.watch(target);
  const stream = streams[0]!;
  stream.deltas({
    op: "row.appended",
    row: { ...assistant, turnId: "turn-2", rowId: 4, text: "当前轮次" },
  });
  stream.deltas({ op: "row.upserted", row: { ...tool, status: "success" } });
  assert.equal(updates.at(-1)?.planSummary, undefined);
  assert.equal(updates.at(-1)?.toolSummary, undefined);
  assert.equal(updates.at(-1)?.replySummary, "当前轮次");
  stream.deltas({ op: "row.removed", fromRowId: 4 });
  stream.deltas({
    op: "row.upserted",
    row: { ...assistant, turnId: "turn-2", rowId: 4, text: "private-removed" },
  });
  assert.equal(updates.at(-1)?.replySummary, undefined);
  stream.deltas({ op: "row.appended", row: { ...assistant, turnId: "turn-2", rowId: 5 } });
  stream.deltas({ op: "row.delta", rowId: 5, path: "text", append: "private-delayed" });
  updates.length = 0;
  await projection.watch({ ...target, workspaceIdentity: "local-2" });
  stream.deltas({ op: "row.appended", row: { ...assistant, rowId: 6, text: "private-late" } });
  t.mock.timers.tick(250);
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.workspaceKey, "local-2");
  assert.equal(updates[0]?.replySummary, undefined);
  assert.equal(updates[0]?.toolSummary, undefined);
});

test("omits credential, reasoning markup and raw tool previews, caps untrusted display text", async (t) => {
  const { updates, projection, streams } = fixture([
    { ...tool, toolName: "shell(private-command)" },
    { ...assistant, text: "<think>private-thought</think>" },
  ]);
  t.after(() => projection.stop());
  await projection.watch(target);
  const stream = streams[0]!;
  stream.deltas({
    op: "state.updated",
    patch: {
      plan: {
        updatedAt: 2,
        items: [{ id: "x", status: "inProgress", content: "password=private-password" }],
      },
    },
  });
  stream.deltas({
    op: "row.upserted",
    row: { ...assistant, text: "Authorization: Bearer private-bearer" },
  });
  assert.doesNotMatch(JSON.stringify(updates), /private-/);
  stream.deltas({ op: "row.upserted", row: { ...assistant, text: "🙂".repeat(514) } });
  const text = updates.at(-1)?.replySummary;
  assert.ok(text && text.length <= 512 && text.isWellFormed());
  stream.deltas({ op: "row.upserted", row: { ...assistant, text: "好\ud83d" } });
  stream.deltas({ op: "row.delta", rowId: assistant.rowId, path: "text", append: "\ude42" });
  stream.deltas({
    op: "state.updated",
    patch: { control: { ...runningControl, phase: "completedSuccess", activeWorks: [] } },
  });
  assert.equal(updates.at(-1)?.replySummary, "好🙂");
});

test("projects multi-line replyFull up to 8192 chars while redacting secrets and stripping reasoning tags", async (t) => {
  const { updates, projection, streams } = fixture();
  t.after(() => projection.stop());
  await projection.watch(target);
  const stream = streams[0]!;
  const multiLineReply = [
    "<think>internal-secret-thought</think>没有关掉，抱歉。Chrome 里目前有 3 个标签页：",
    "1. 当前选中的 AList 文档：https://alist.nn.ci/zh/",
    "2. 另一个文档页：C:\\Users\\demo\\notes.md",
    "3. 调试页（token=secret-token-value）",
    "",
    "说明：".padEnd(640, "详"),
  ].join("\n");
  stream.deltas({ op: "row.upserted", row: { ...assistant, text: multiLineReply } });
  const latest = updates.at(-1);
  assert.ok(latest?.replyFull);
  assert.ok(latest.replyFull.length > 512, "replyFull must exceed 512-char summary cap");
  assert.match(latest.replyFull, /Chrome 里目前有 3 个标签页/);
  assert.match(latest.replyFull, /https:\/\/alist\.nn\.ci\/zh\//);
  assert.match(latest.replyFull, /\n1\. 当前选中的 AList 文档/);
  assert.doesNotMatch(latest.replyFull, /internal-secret-thought/);
  assert.doesNotMatch(latest.replyFull, /secret-token-value/);
  assert.match(latest.replyFull, /\[已脱敏\]/);
});

test("灵动岛隐藏 DSML 和 XML 伪工具摘要，仅保留调用块外的正文", async (t) => {
  const { updates, projection, streams } = fixture();
  t.after(() => projection.stop());
  await projection.watch(target);
  const setReply = (text: string) => {
    streams[0]!.deltas({ op: "row.upserted", row: { ...assistant, text } });
    return updates.at(-1)!;
  };
  const blocks = [
    '<｜DSML｜ calls><｜DSML｜ invoke name="mock">private-script</｜DSML｜ invoke></｜DSML｜ calls>',
    '<｜｜DSML｜｜ invoke name="mock">private-script</｜｜DSML｜｜ invoke>',
    "<|DSML|function_calls><|DSML|invoke>private-script</|DSML|invoke>private-tail</|DSML|function_calls>",
    '<function_calls><invoke name="mock">private-script</invoke>private-tail<invoke>private-second</invoke></function_calls>',
    '<antml:invoke name="mock"><antml:parameter>private-script</antml:parameter></antml:invoke>',
    '<parameter name="code">private-script</parameter>',
    "<tool_call>private-script</tool_call>",
  ];
  for (const block of blocks) {
    const hidden = setReply(block);
    assert.equal(hidden.replySummary, undefined);
    assert.equal(hidden.replyFull, undefined);
    const mixed = setReply("前文。" + block + "后文。");
    assert.equal(mixed.replySummary, undefined);
    assert.equal(mixed.replyFull, "前文。后文。");
  }
  for (const block of [
    "<｜DSML｜ calls>private-script",
    '<invoke name="private-script',
    "<｜｜DSML｜｜ inv",
    "<function_calls><invoke>private-script</invoke>private-tail",
    "<｜｜DS",
    "<antml:inv",
  ]) {
    const result = setReply("摘要。" + block);
    assert.equal(result.replySummary, undefined);
    assert.equal(result.replyFull, "摘要。");
  }
  assert.equal(setReply("文".repeat(560) + blocks[0]).replySummary, undefined);
  assert.equal(setReply("<div>普通内容</div>").replyFull, "<div>普通内容</div>");
  assert.doesNotMatch(JSON.stringify(updates), /private-|DSML|<invoke|<function_calls/);
});

test("associates a stop only with the current V4 turn header and primary execution", async (t) => {
  const header = {
    ...row,
    rowId: 1,
    kind: "turnHeader",
    origin: "userInput",
    state: "running",
    startedAt: 1,
    sourceCommandId: "command-1",
  } as const;
  const { updates, projection, streams } = fixture([header]);
  t.after(() => projection.stop());
  await projection.watch(target);
  assert.equal(updates.at(-1)?.activeSourceCommandId, "command-1");
  assert.equal(updates.at(-1)?.activeForegroundExecutionId, "exec-42");
  streams[0]!.deltas({
    op: "state.updated",
    patch: {
      control: {
        ...runningControl,
        phase: "completedInterrupted",
        lastSettledInputCommandId: "command-1",
        activeWorks: [],
      },
    },
  });
  assert.equal(updates.at(-1)?.activeSourceCommandId, undefined);
  assert.equal(updates.at(-1)?.lastSettledInputCommandId, "command-1");
  streams[0]!.deltas({ op: "state.updated", patch: { control: runningControl } });
  assert.equal(updates.at(-1)?.activeSourceCommandId, undefined);
  streams[0]!.deltas({
    op: "row.appended",
    row: { ...header, rowId: 2, turnId: "turn-2", sourceCommandId: "command-2" },
  });
  assert.equal(updates.at(-1)?.activeSourceCommandId, "command-2");
  streams[0]!.deltas({
    op: "state.updated",
    patch: {
      control: {
        ...runningControl,
        activeWorks: [{ kind: "primaryTurn", foregroundExecutionId: "exec-43", startedAt: 2 }],
      },
    },
  });
  assert.equal(updates.at(-1)?.activeSourceCommandId, undefined);
});
