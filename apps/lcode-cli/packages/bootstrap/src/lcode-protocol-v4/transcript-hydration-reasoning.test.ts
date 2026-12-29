import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type MessageWithParts,
  type ModelStreamingPayload,
} from "@lcode/contracts";
import { synthesizeEventsFromMessages } from "./transcript-hydration.js";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";

function transcript(parts: unknown[]): MessageWithParts[] {
  return [
    {
      info: {
        id: "user-one",
        role: "user",
        time: { created: 100 },
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        anchor: { turnId: "turn-one" },
      },
      parts: [{ type: "text", id: "input", text: "hi" }],
    },
    {
      info: {
        id: "assistant-one",
        role: "assistant",
        parentID: "user-one",
        time: { created: 200, completed: 400 },
        anchor: { turnId: "turn-one" },
      },
      parts,
    },
  ] as unknown as MessageWithParts[];
}

function reasoningPayloads(messages: MessageWithParts[]) {
  return synthesizeEventsFromMessages(messages, { sessionId: "fixture", baseTimestampMs: 1_000 })
    .filter((event) => event.type === SessionEventType.ModelStreaming)
    .map((event) => event.payload as ModelStreamingPayload)
    .filter((payload) => payload.kind?.startsWith("reasoning_"));
}

test("twenty thousand word fragments produce three recovery events without losing text or signatures", () => {
  const texts = Array.from({ length: 20_000 }, (_, i) => ["A", " ", "中", "\n", "🙂", "."][i % 6]!);
  const parts = [
    { type: "reasoning", id: "empty-first", text: "" },
    ...texts.map((text, i) => ({
      type: "reasoning",
      id: `part-${i}`,
      text,
      metadata: { signature: `opaque-${i}` },
    })),
    { type: "text", id: "answer", text: "answer" },
  ];
  const messages = transcript(parts);
  const before = structuredClone(messages);
  const events = synthesizeEventsFromMessages(messages, { sessionId: "fixture" });
  const payloads = reasoningPayloads(messages);
  assert.equal(payloads.length, 3);
  assert.deepEqual(
    payloads.map((payload) => payload.kind),
    ["reasoning_start", "reasoning_delta", "reasoning_end"],
  );
  assert.equal(payloads[0]!.partId, "part-0");
  assert.equal(payloads[1]!.delta, texts.join(""));
  assert.ok(events.length < 20, "recovery event count must follow visible groups, not word count");
  assert.deepEqual(
    events.map((event) => event.sequenceNumber),
    events.map((_, i) => i + 1),
  );
  assert.deepEqual(messages, before);
});

test("text, tool, other part and assistant message boundaries preserve separate recovery groups", () => {
  const messages = transcript([
    { type: "reasoning", id: "r-one", text: "first" },
    { type: "reasoning", id: "r-space", text: " " },
    { type: "text", id: "body", text: "body" },
    { type: "reasoning", id: "r-two", text: "second" },
    { type: "reasoning", id: "r-empty", text: "" },
    {
      type: "tool",
      id: "tool-part",
      tool: "Read",
      callID: "read-one",
      state: {
        status: "completed",
        input: { path: "fixture.ts" },
        output: "fixture",
        time: { start: 220, end: 230 },
      },
    },
    { type: "reasoning", id: "r-three", text: "third" },
    { type: "step-start", id: "step-part" },
    { type: "reasoning", id: "r-four", text: "fourth" },
  ]);
  messages.push({
    info: {
      id: "assistant-two",
      role: "assistant",
      parentID: "user-one",
      time: { created: 300, completed: 400 },
      anchor: { turnId: "turn-one" },
    },
    parts: [{ type: "reasoning", id: "r-five", text: "fifth" }],
  } as unknown as MessageWithParts);
  const payloads = reasoningPayloads(messages);
  assert.deepEqual(
    payloads.filter((p) => p.kind === "reasoning_delta").map((p) => p.delta),
    ["first ", "second", "third", "fourth", "fifth"],
  );
  assert.deepEqual(
    payloads.filter((p) => p.kind === "reasoning_start").map((p) => p.assistantMessageId),
    ["assistant-one", "assistant-one", "assistant-one", "assistant-one", "assistant-two"],
  );
});

test("compaction keeps legacy row identities and source timestamps after discarded synthetic events", () => {
  const messages = transcript([
    ...["Alpha", " ", "beta.", ""].map((text, i) => ({ type: "reasoning", id: `r-${i}`, text })),
    { type: "text", id: "body", text: "answer" },
    ...["After", "\n"].map((text, i) => ({ type: "reasoning", id: `a-${i}`, text })),
    { type: "text", id: "tail", text: "done" },
  ]);
  const publisher = new ConversationTopicPublisher("fixture", "epoch");
  publisher.rehydrate(
    synthesizeEventsFromMessages(messages, { sessionId: "fixture", baseTimestampMs: 1_000 }),
  );
  assert.deepEqual(
    publisher.getSnapshot().rows.window.map((row) => [row.kind, row.rowId, row.createdAt]),
    [
      ["turnHeader", 1, 100],
      ["userInput", 2, 100],
      ["reasoning", 3, 1_004],
      ["assistantText", 4, 200],
      ["reasoning", 5, 1_016],
      ["assistantText", 6, 200],
    ],
  );
  assert.equal(publisher.isLatestEditableUserRow(2), true);
});

test("empty reasoning groups emit nothing and never mutate source parts", () => {
  const messages = transcript([
    { type: "reasoning", id: "empty", text: "" },
    { type: "text", id: "body", text: "answer" },
  ]);
  const before = structuredClone(messages);
  assert.deepEqual(reasoningPayloads(messages), []);
  assert.deepEqual(messages, before);
});

test("compacted and per-part histories preserve every row and target except recovery sequence", () => {
  const messages = transcript([
    ...Array.from({ length: 24 }, (_, i) => ({
      type: "reasoning",
      id: `r-${i}`,
      text: ["word", " ", "中", "\n", "🙂", "."][i % 6],
    })),
    { type: "text", id: "body", text: "answer" },
    {
      type: "tool",
      id: "tool",
      tool: "Read",
      callID: "read-one",
      state: {
        status: "completed",
        input: { path: "fixture.ts" },
        output: "fixture",
        time: { start: 250, end: 300 },
      },
    },
    { type: "reasoning", id: "tail-one", text: "after" },
    { type: "reasoning", id: "tail-two", text: " tool" },
    { type: "text", id: "tail", text: "done" },
  ]);
  messages.push({
    info: {
      id: "user-two",
      role: "user",
      time: {},
      modelSelection: { providerId: "fixture", modelId: "fixture" },
      anchor: { turnId: "turn-two" },
    },
    parts: [{ type: "text", id: "input-two", text: "next" }],
  } as unknown as MessageWithParts);
  // 空正文不产事件也不建行，但会打断合成分组，复现修复前逐 part 的恢复流。
  const unfolded = messages.map((message) => ({
    ...message,
    parts: message.parts.flatMap<MessageWithParts["parts"][number]>((part) =>
      part.type === "reasoning" ? [part, { ...part, type: "text" as const, text: "" }] : [part],
    ),
  }));
  const publishers = [messages, unfolded].map((source) => {
    const publisher = new ConversationTopicPublisher("fixture", "epoch");
    publisher.rehydrate(
      synthesizeEventsFromMessages(source, { sessionId: "fixture", baseTimestampMs: 1_000 }),
    );
    return publisher;
  });
  const visibleRows = (publisher: ConversationTopicPublisher) =>
    publisher.getSnapshot().rows.window.map(({ createdAtSeq: _recoverySequence, ...row }) => row);
  assert.deepEqual(visibleRows(publishers[0]!), visibleRows(publishers[1]!));
  const targets = (publisher: ConversationTopicPublisher) =>
    publisher.getSnapshot().rows.window.map((row) => ({
      turnId: publisher.getTurnIdForRow(row.rowId),
      messages: publisher.getMessageIdsForTurnRow(row.rowId),
      fork: publisher.resolveStableForkCandidate(row.rowId),
      editable: publisher.isLatestEditableUserRow(row.rowId),
    }));
  assert.deepEqual(targets(publishers[0]!), targets(publishers[1]!));
  const snapshot = publishers[0]!.getSnapshot();
  assert.ok(
    snapshot.rows.window.every(
      (row, i, rows) =>
        row.createdAtSeq <= snapshot.seq &&
        (i === 0 || row.createdAtSeq >= rows[i - 1]!.createdAtSeq),
    ),
  );
});

for (const deliveryProfile of ["continuous", "replayable"] as const) {
  test(`${deliveryProfile} rehydrates a compacted history through the same subscription and recovery boundary`, () => {
    const publisher = new ConversationTopicPublisher("fixture", "epoch");
    const initial = publisher.subscribe({ connectionId: "connection-one", deliveryProfile });
    const messages = transcript([
      ...Array.from({ length: 1_000 }, (_, i) => ({
        type: "reasoning",
        id: `r-${i}`,
        text: "word ",
      })),
      { type: "text", id: "body", text: "answer" },
    ]);
    publisher.rehydrate(synthesizeEventsFromMessages(messages, { sessionId: "fixture" }));
    assert.equal(publisher.hasSubscription(initial.ack.subscriptionId, "connection-one"), true);
    const recovery = publisher.reserveFlush(initial.ack.subscriptionId);
    assert.equal(recovery?.frame.payload.kind, "snapshot");
    assert.equal(recovery?.commit(), true);
    const rows = publisher.getRowsRange({ limit: 60 }, deliveryProfile).rows;
    const reasoning = rows.filter((row) => row.kind === "reasoning");
    assert.equal(reasoning.length, 1);
    assert.equal(reasoning[0]!.text, "word ".repeat(1_000));
    assert.equal(publisher.getSnapshot().control.phase, "completedSuccess");
  });
}

test("wire tails and cursor pages read bounded rows in both delivery profiles", async () => {
  const { getRowsRange, getWireSnapshotForProfile } =
    await import("./conversation-topic-queries.js");
  const { DELIVERY_PROFILES, PROTOCOL_V4_LIMITS } = await import("@lcode/shared/lcode-protocol-v4");
  const publisher = new ConversationTopicPublisher("fixture", "epoch");
  publisher.rehydrate(
    synthesizeEventsFromMessages(transcript([{ type: "text", id: "answer", text: "done" }]), {
      sessionId: "fixture",
      baseTimestampMs: 1_000,
    }),
  );
  const base = publisher.getSnapshot();
  let rowReads = 0;
  const source = Array.from({ length: 10_262 }, (_, i) => ({
    ...base.rows.window[0]!,
    rowId: i * 2 + 1,
  }));
  const window = new Proxy(source, {
    get(rows, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) rowReads++;
      return Reflect.get(rows, key, receiver);
    },
  });
  const snapshot = { ...base, rows: { window, totalCount: window.length, firstRowId: 1 } };
  const state = { logEpoch: "epoch", projection: { getSnapshot: () => snapshot } } as Parameters<
    typeof getRowsRange
  >[0];
  for (const profile of ["continuous", "replayable"] as const) {
    rowReads = 0;
    const tail = getWireSnapshotForProfile(state, DELIVERY_PROFILES[profile]);
    assert.equal(tail.rows.window.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
    assert.equal(tail.rows.firstRowId, 1);
    assert.equal(tail.rows.totalCount, source.length);
    assert.ok(rowReads <= tail.rows.window.length + 2, "tail copied unused history");
    for (const [cursor, ids, hasMore] of [
      [1, [], false],
      [3, [1], false],
      [5, [1, 3], false],
      [6, [3, 5], true],
      [undefined, [20521, 20523], true],
    ] as const) {
      rowReads = 0;
      const page = getRowsRange(state, { beforeRowId: cursor, limit: 2 }, profile);
      assert.deepEqual(
        page.rows.map((row) => row.rowId),
        ids,
      );
      assert.equal(page.hasMore, hasMore);
      assert.ok(rowReads < 24, "page scanned unused history");
    }
  }
});

for (const deliveryProfile of ["continuous", "replayable"] as const) {
  test(`${deliveryProfile} lifts legacy inverted reasoning and text before streamed tool parts without mutating source`, () => {
    const messages = transcript([
      { type: "step-start", id: "step-0" },
      {
        type: "tool",
        id: "tool-read",
        tool: "Read",
        callID: "call-read",
        state: {
          status: "completed",
          input: { file_path: "fixture.ts" },
          output: "content",
          time: { start: 500, end: 520 },
        },
      },
      {
        type: "reasoning",
        id: "r-inverted-1",
        text: "先思考",
        metadata: { signature: "sig-1" },
        time: { start: 200, end: 510 },
      },
      {
        type: "reasoning",
        id: "r-inverted-2",
        text: "再读取",
        metadata: { signature: "sig-2" },
        time: { start: 200, end: 510 },
      },
      {
        type: "text",
        id: "text-inverted",
        text: "开始检查 fixture.ts",
        time: { start: 200, end: 510 },
      },
      {
        type: "tool",
        id: "tool-write",
        tool: "Write",
        callID: "call-write",
        state: {
          status: "completed",
          input: { file_path: "out.ts" },
          output: "ok",
          time: { start: 600, end: 620 },
        },
      },
      {
        type: "reasoning",
        id: "r-legit-after",
        text: "工具之后的新思考",
        time: { start: 650, end: 660 },
      },
      { type: "step-finish", id: "step-end" },
    ]);
    const before = structuredClone(messages);
    const publisher = new ConversationTopicPublisher("fixture", "epoch");
    const sub = publisher.subscribe({ connectionId: "conn-legacy", deliveryProfile });
    publisher.rehydrate(
      synthesizeEventsFromMessages(messages, { sessionId: "fixture", baseTimestampMs: 1_000 }),
    );
    assert.deepEqual(messages, before);
    const flush = publisher.reserveFlush(sub.ack.subscriptionId);
    assert.equal(flush?.frame.payload.kind, "snapshot");
    assert.equal(flush?.commit(), true);
    const rows = publisher.getRowsRange({ limit: 60 }, deliveryProfile).rows;
    assert.deepEqual(
      rows.map((row) =>
        row.kind === "toolCall"
          ? `${row.kind}:${row.toolName}`
          : row.kind === "reasoning"
            ? `${row.kind}:${row.text}`
            : row.kind === "assistantText"
              ? `${row.kind}:${row.text}`
              : row.kind,
      ),
      [
        "turnHeader",
        "userInput",
        "reasoning:先思考再读取",
        "assistantText:开始检查 fixture.ts",
        "toolCall:Read",
        "toolCall:Write",
        "reasoning:工具之后的新思考",
      ],
    );
  });
}

test("sqlite before_tool_parts write path hydrates identically to live stream across both delivery profiles", async () => {
  const { createSqliteSessionStore } = await import("@lcode/adapters/storage");
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  const sessionID = "sess-stream-order" as never;
  const userMsgId = "msg-user-1" as never;
  const assistantMsgId = "msg-asst-1" as never;
  try {
    await store.createSession({
      id: sessionID,
      projectID: "proj" as never,
      slug: "stream-order",
      version: "fixture",
      directory: "/fixture",
      title: "stream-order",
    });
    await store.saveMessage({
      id: userMsgId,
      sessionID,
      role: "user",
      agent: "fixture",
      anchor: { turnId: "turn-1" as never },
      time: { created: 100 },
    });
    await store.savePart({
      id: "part-user-text" as never,
      sessionID,
      messageID: userMsgId,
      type: "text",
      text: "check file",
    });
    await store.saveMessage({
      id: assistantMsgId,
      sessionID,
      role: "assistant",
      parentID: userMsgId,
      anchor: { turnId: "turn-1" as never },
      time: { created: 200, completed: 400 },
    } as never);
    await store.savePart({
      id: "part-step-start" as never,
      sessionID,
      messageID: assistantMsgId,
      type: "step-start",
    });
    // 模拟流式只读工具 Read 在 stream 结束前提前落盘。
    await store.savePart({
      id: "part-tool-read" as never,
      sessionID,
      messageID: assistantMsgId,
      type: "tool",
      callID: "call-read" as never,
      declarationIndex: 0,
      tool: "Read",
      state: { status: "pending", input: { file_path: "a.ts" }, raw: "{}" },
    });
    // 模拟流结束后通过 before_tool_parts 批量提交 reasoning + text。
    await store.saveParts({
      sessionID,
      messageID: assistantMsgId,
      placement: "before_tool_parts",
      parts: [
        {
          id: "part-reasoning" as never,
          sessionID,
          messageID: assistantMsgId,
          type: "reasoning",
          text: "先分析目标文件",
          time: { start: 200, end: 240 },
        },
        {
          id: "part-text" as never,
          sessionID,
          messageID: assistantMsgId,
          type: "text",
          text: "读取 a.ts",
          time: { start: 200, end: 240 },
        },
      ],
    });
    // 模拟已移位工具完成更新。
    await store.savePart({
      id: "part-tool-read" as never,
      sessionID,
      messageID: assistantMsgId,
      type: "tool",
      callID: "call-read" as never,
      declarationIndex: 0,
      tool: "Read",
      state: {
        status: "completed",
        input: { file_path: "a.ts" },
        output: "file body",
        title: "Read",
        metadata: {},
        time: { start: 250, end: 260 },
      },
    });

    const stored = await store.messages({ sessionID });
    assert.deepEqual(
      stored[1]!.parts.map((part) => part.type),
      ["step-start", "reasoning", "text", "tool"],
    );
    for (const deliveryProfile of ["continuous", "replayable"] as const) {
      const publisher = new ConversationTopicPublisher(String(sessionID), "epoch");
      const sub = publisher.subscribe({ connectionId: `conn-${deliveryProfile}`, deliveryProfile });
      publisher.rehydrate(synthesizeEventsFromMessages(stored, { sessionId: String(sessionID) }));
      const flush = publisher.reserveFlush(sub.ack.subscriptionId);
      assert.equal(flush?.frame.payload.kind, "snapshot");
      assert.equal(flush?.commit(), true);
      const rows = publisher.getRowsRange({ limit: 60 }, deliveryProfile).rows;
      assert.deepEqual(
        rows.map((row) => (row.kind === "toolCall" ? `toolCall:${row.toolName}` : row.kind)),
        ["turnHeader", "userInput", "reasoning", "assistantText", "toolCall:Read"],
      );
    }
  } finally {
    store.close();
  }
});

test("L15: reasoning durationMs is projected identically across live streaming and cold hydration", async () => {
  const { ProductProjection } = await import("./product-projection.js");
  const messages = transcript([
    { type: "reasoning", id: "r-1", text: "first ", time: { start: 1_000, end: 3_500 } },
    { type: "reasoning", id: "r-2", text: "second", time: { start: 3_500, end: 7_200 } },
    { type: "text", id: "body", text: "done" },
  ]);
  for (const deliveryProfile of ["continuous", "replayable"] as const) {
    const publisher = new ConversationTopicPublisher("fixture-dur", "epoch");
    const sub = publisher.subscribe({ connectionId: `conn-${deliveryProfile}`, deliveryProfile });
    publisher.rehydrate(
      synthesizeEventsFromMessages(messages, { sessionId: "fixture-dur", baseTimestampMs: 500 }),
    );
    const flush = publisher.reserveFlush(sub.ack.subscriptionId);
    assert.equal(flush?.frame.payload.kind, "snapshot");
    assert.equal(flush?.commit(), true);
    const reasoning = publisher
      .getRowsRange({ limit: 20 }, deliveryProfile)
      .rows.filter((row) => row.kind === "reasoning");
    assert.equal(reasoning.length, 1);
    assert.equal(reasoning[0]!.createdAt, 1_000);
    assert.equal(reasoning[0]!.durationMs, 6_200);
  }

  // 直接验证实时事件流闭环同样按事件时间差写入 durationMs（无时间戳缺省时保留原行为）。
  const live = new ProductProjection("fixture-live-dur", "observed");
  let seq = 0;
  const emit = (type: SessionEventType, payload: unknown, timestampMs: number) => {
    live.applyEvent({
      id: `live-${++seq}` as never,
      sessionId: "fixture-live-dur" as never,
      turnId: "turn-1" as never,
      traceId: "trace" as never,
      sequenceNumber: seq,
      timestamp: new Date(timestampMs),
      type,
      payload,
    });
  };
  emit(
    SessionEventType.TurnStarted,
    { turnNumber: 1, input: "hi", messageId: "user-1" },
    1_000,
  );
  emit(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_start", delta: "", done: false, assistantMessageId: "asst-1", partId: "p1" },
    1_000,
  );
  emit(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_delta", delta: "checking", done: false, partId: "p1" },
    2_000,
  );
  emit(
    SessionEventType.ModelStreaming,
    { kind: "reasoning_end", delta: "", done: false, partId: "p1" },
    7_200,
  );
  const liveReasoning = live
    .getSnapshot()
    .rows.window.filter((row) => row.kind === "reasoning");
  assert.equal(liveReasoning.length, 1);
  assert.equal(liveReasoning[0]!.createdAt, 1_000);
  assert.equal(liveReasoning[0]!.durationMs, 6_200);
});

test("L15: multi-turn cold hydration preserves real tool part timestamps relative to the later turn start", () => {
  const sessionStart = 1_797_418_134_649;
  const laterTurnStart = 1_798_479_917_067;
  const messages = [
    {
      info: {
        id: "user-old",
        role: "user",
        time: { created: sessionStart },
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        anchor: { turnId: "turn-old" },
      },
      parts: [{ type: "text", id: "u-old", text: "old turn" }],
    },
    {
      info: {
        id: "assistant-old",
        role: "assistant",
        parentID: "user-old",
        time: { created: sessionStart + 100, completed: sessionStart + 200 },
        anchor: { turnId: "turn-old" },
      },
      parts: [{ type: "text", id: "a-old", text: "old reply" }],
    },
    {
      info: {
        id: "user-new",
        role: "user",
        time: { created: laterTurnStart },
        modelSelection: { providerId: "fixture", modelId: "fixture" },
        anchor: { turnId: "turn-new" },
      },
      parts: [{ type: "text", id: "u-new", text: "release v7.0.1" }],
    },
    {
      info: {
        id: "assistant-new",
        role: "assistant",
        parentID: "user-new",
        time: { created: laterTurnStart + 500, completed: laterTurnStart + 382_800 },
        anchor: { turnId: "turn-new" },
      },
      parts: [
        {
          type: "tool",
          id: "tool-bash",
          tool: "Bash",
          callID: "call-bash",
          state: {
            status: "completed",
            input: { command: "pnpm verify", description: "Verify release" },
            output: "ok",
            time: { start: laterTurnStart + 9_649, end: laterTurnStart + 16_089 },
          },
        },
        {
          type: "tool",
          id: "tool-todo",
          tool: "TodoWrite",
          callID: "call-todo",
          state: {
            status: "completed",
            input: { todos: [{ content: "Run gates", status: "in_progress" }] },
            output: "ok",
            time: { start: laterTurnStart + 20_796, end: laterTurnStart + 20_802 },
          },
        },
      ],
    },
  ] as unknown as MessageWithParts[];

  const publisher = new ConversationTopicPublisher("fixture-tool-ts", "epoch");
  publisher.rehydrate(
    synthesizeEventsFromMessages(messages, {
      sessionId: "fixture-tool-ts",
      baseTimestampMs: sessionStart,
    }),
  );
  const tools = publisher
    .getSnapshot()
    .rows.window.filter(
      (row): row is Extract<typeof row, { kind: "toolCall" }> =>
        row.kind === "toolCall" &&
        (row.toolCallId === "call-bash" || row.toolCallId === "call-todo"),
    );
  assert.equal(tools.length, 2);
  assert.equal(tools[0]!.createdAt, laterTurnStart + 9_649);
  assert.equal(tools[0]!.endedAt, laterTurnStart + 16_089);
  assert.equal(tools[1]!.createdAt, laterTurnStart + 20_796);
  assert.equal(tools[1]!.endedAt, laterTurnStart + 20_802);
});
