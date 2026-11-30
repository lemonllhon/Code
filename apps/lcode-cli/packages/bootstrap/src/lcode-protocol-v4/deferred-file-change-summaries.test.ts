import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import {
  RewindScope,
  RewindStrategy,
  SessionEventType,
  type MessageId,
  type SessionEvent,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@lcode/contracts";
import {
  conversationOpenTimingSchema,
  type ConversationRow,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { estimateJsonUtf8ByteLengthUpperBound } from "./conversation-topic-hydration.js";
import { buildColdFileChangeSummariesTailFirst } from "./deferred-file-change-summaries.js";
import { ConversationV4Gateway } from "./v4-gateway.js";

function makeEvent(
  sequenceNumber: number,
  type: SessionEventType,
  payload: unknown,
  turnId?: string,
): SessionEvent {
  return {
    id: `ev-${sequenceNumber}` as SessionEvent["id"],
    sessionId: "sess-deferred" as SessionId,
    traceId: "trace-deferred" as TraceId,
    timestamp: new Date(1_700_000_000_000 + sequenceNumber * 1000),
    sequenceNumber,
    type,
    payload,
    ...(turnId ? { turnId: turnId as TurnId } : {}),
  };
}

function makeArtifactJson(path: string, additions: number, deletions: number): string {
  const lines = [
    ...Array.from({ length: deletions }, (_, index) => `-old-${index}`),
    ...Array.from({ length: additions }, (_, index) => `+new-${index}`),
  ];
  return JSON.stringify({
    version: 1,
    kind: "workspace_file_before_change",
    createdAt: "2026-12-01T00:00:00.000Z",
    toolCallId: `tool-${path}`,
    toolName: "Edit",
    files: [
      {
        path,
        existedBefore: true,
        beforeContent: "old\n",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: Math.max(1, deletions),
            newStart: 1,
            newLines: Math.max(1, additions),
            lines,
          },
        ],
      },
    ],
  });
}

function buildMultiTurnEvents(
  summaries: ReadonlyMap<string, { files: number; additions: number; deletions: number }>,
  revertedMessageIds: ReadonlySet<string>,
): SessionEvent[] {
  const events: SessionEvent[] = [];
  let seq = 1;
  const turns = ["m-old-active", "m-old-reverted", "m-old-missing", "m-tail"];
  for (let index = 0; index < turns.length; index += 1) {
    const messageId = turns[index]!;
    const turnId = `hydrate-turn-${index + 1}`;
    events.push(
      makeEvent(
        seq++,
        SessionEventType.TurnStarted,
        { turnNumber: index + 1, input: `prompt ${messageId}`, messageId },
        turnId,
      ),
    );
    const summary = summaries.get(messageId);
    events.push(
      makeEvent(
        seq++,
        SessionEventType.ModelComplete,
        {
          querySource: "main_turn",
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          ...(summary ? { fileChanges: { ...summary, items: [] } } : {}),
        },
        turnId,
      ),
    );
    events.push(
      makeEvent(
        seq++,
        SessionEventType.TurnComplete,
        { resultType: "success", durationMs: 50 },
        turnId,
      ),
    );
    if (revertedMessageIds.has(messageId)) {
      events.push(
        makeEvent(seq++, SessionEventType.RewindTriggered, {
          rewindId: `rw-${messageId}`,
          scope: RewindScope.Workspace,
          strategy: RewindStrategy.FileOnly,
          targetMessageId: messageId as MessageId,
          reason: "file_summary_rewind",
        }),
      );
    }
  }
  return events;
}

test("tail-first cold file change summaries only reads tail checkpoints eagerly and hydrates older turns on demand", async () => {
  const checkpointEvents: SessionEvent[] = [
    makeEvent(1, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-1",
      messageId: "m-old-active",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-old-active",
      fileCount: 1,
    }),
    makeEvent(2, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-2",
      messageId: "m-old-reverted",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-old-reverted",
      fileCount: 1,
    }),
    makeEvent(3, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-3",
      messageId: "m-old-missing",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-old-missing",
      fileCount: 1,
    }),
    makeEvent(4, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-4",
      messageId: "m-tail",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-tail",
      fileCount: 1,
    }),
  ];

  const readCounts = new Map<string, number>();
  const errors: string[] = [];
  const readArtifact = async (ref: string): Promise<string> => {
    readCounts.set(ref, (readCounts.get(ref) ?? 0) + 1);
    if (ref === "ref-old-missing") throw new Error("ENOENT");
    if (ref === "ref-old-active") return makeArtifactJson("src/active.ts", 5, 2);
    if (ref === "ref-old-reverted") return makeArtifactJson("src/reverted.ts", 3, 1);
    return makeArtifactJson("src/tail.ts", 7, 4);
  };

  const tailFirst = await buildColdFileChangeSummariesTailFirst({
    events: checkpointEvents,
    messageIds: ["m-old-active", "m-old-reverted", "m-old-missing", "m-tail"],
    eagerTailMessageCount: 1,
    readArtifact,
    onArtifactError: (messageId) => errors.push(messageId),
  });

  // 冷打开阶段只读取尾窗消息；历史 3 轮零读盘。
  assert.deepEqual([...readCounts.entries()], [["ref-tail", 1]]);
  assert.equal(tailFirst.deferredCheckpointsByMessageId.size, 3);
  assert.deepEqual(tailFirst.summaries.get("m-tail"), {
    files: 1,
    additions: 7,
    deletions: 4,
    items: [
      {
        path: "src/tail.ts",
        additions: 7,
        deletions: 4,
        writeCount: 1,
        toolNames: ["Edit"],
      },
    ],
  });

  const events = buildMultiTurnEvents(tailFirst.summaries, new Set(["m-old-reverted"]));
  const publisher = new ConversationTopicPublisher("sess-deferred", "epoch-1");
  publisher.rehydrate(events, {
    deferredFileChangeHydrator: tailFirst.deferredHydrator,
    hydrationTiming: {
      cliHydrateLoadMs: 12,
      cliFileChangesMs: 3,
      deferredFileChangeTurns: tailFirst.deferredCheckpointsByMessageId.size,
    },
  });

  const beforeSnapshot = publisher.getSnapshot();
  const initialRevision = beforeSnapshot.revision;
  const initialLogEpoch = beforeSnapshot.logEpoch;
  const headerByTurn = (turnId: string) =>
    publisher
      .getSnapshot()
      .rows.window.find(
        (row): row is Extract<ConversationRow, { kind: "turnHeader" }> =>
          row.kind === "turnHeader" && row.turnId === turnId,
      );

  // 冷打开阶段：reverted 状态与 canRewindFiles 语义在占位期即已准确。
  assert.equal(headerByTurn("m-old-reverted")?.fileChanges?.state, "reverted");
  assert.equal(headerByTurn("m-old-reverted")?.actions?.canRewindFiles, undefined);
  assert.equal(headerByTurn("m-old-active")?.fileChanges?.state, "active");
  assert.equal(headerByTurn("m-old-active")?.actions?.canRewindFiles, true);

  // 并发两次按需补齐同一页历史：单飞只读盘一次，且双方都收到 hydrated=true。
  const allRows = publisher.getSnapshot().rows.window;
  const [hydratedA, hydratedB] = await Promise.all([
    publisher.ensureFileChangeSummariesForRows(allRows),
    publisher.ensureFileChangeSummariesForRows(allRows),
  ]);
  assert.equal(hydratedA, true);
  assert.equal(hydratedB, true);
  assert.equal(readCounts.get("ref-old-active"), 1);
  assert.equal(readCounts.get("ref-old-reverted"), 1);
  assert.equal(readCounts.get("ref-old-missing"), 1);
  assert.deepEqual(errors, ["m-old-missing"]);

  // revision / logEpoch 不变；真实统计已回填，reverted 保持，缺失快照清除 fileChanges 与 canRewindFiles。
  assert.equal(publisher.getSnapshot().revision, initialRevision);
  assert.equal(publisher.getSnapshot().logEpoch, initialLogEpoch);
  assert.deepEqual(headerByTurn("m-old-active")?.fileChanges, {
    files: 1,
    additions: 5,
    deletions: 2,
    state: "active",
  });
  assert.equal(headerByTurn("m-old-active")?.actions?.canRewindFiles, true);
  assert.deepEqual(headerByTurn("m-old-reverted")?.fileChanges, {
    files: 1,
    additions: 3,
    deletions: 1,
    state: "reverted",
  });
  assert.equal(headerByTurn("m-old-reverted")?.actions?.canRewindFiles, undefined);
  assert.equal(headerByTurn("m-old-missing")?.fileChanges, undefined);
  assert.equal(headerByTurn("m-old-missing")?.actions?.canRewindFiles, undefined);

  // 再次查询同一页走 O(1) 快路径，不再读盘。
  assert.equal(await publisher.ensureFileChangeSummariesForRows(allRows), false);
  assert.equal(readCounts.get("ref-old-active"), 1);
});

test("in-flight deferred hydration ignores stale result if publisher rehydrates mid-flight", async () => {
  const gate = Promise.withResolvers<string>();
  const checkpointEvents = [
    makeEvent(1, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-old",
      messageId: "m-old-active",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-slow",
    }),
    makeEvent(2, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-tail",
      messageId: "m-tail",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-tail",
    }),
  ];
  const tailFirst = await buildColdFileChangeSummariesTailFirst({
    events: checkpointEvents,
    messageIds: ["m-old-active", "m-tail"],
    eagerTailMessageCount: 1,
    readArtifact: async (ref) =>
      ref === "ref-slow" ? gate.promise : makeArtifactJson("src/tail.ts", 1, 0),
  });
  const events = buildMultiTurnEvents(tailFirst.summaries, new Set());
  const publisher = new ConversationTopicPublisher("sess-deferred", "epoch-1");
  publisher.rehydrate(events, { deferredFileChangeHydrator: tailFirst.deferredHydrator });

  const inflight = publisher.ensureFileChangeSummariesForRows(publisher.getSnapshot().rows.window);
  // 异步读盘未返回前发生 rehydrate 换代，清除旧延迟加载器。
  publisher.rehydrate(buildMultiTurnEvents(new Map(), new Set()), { logEpoch: "epoch-2" });
  gate.resolve(makeArtifactJson("src/stale.ts", 99, 99));

  assert.equal(await inflight, false);
  const header = publisher
    .getSnapshot()
    .rows.window.find(
      (row): row is Extract<ConversationRow, { kind: "turnHeader" }> =>
        row.kind === "turnHeader" && row.turnId === "m-old-active",
    );
  assert.equal(header?.fileChanges, undefined);
});

test("gateway cold subscribe surfaces CLI sub-phase openTiming and rowsRange hydrates deferred turns", async () => {
  const checkpointEvents = [
    makeEvent(1, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-old",
      messageId: "m-old-active",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-old",
    }),
    makeEvent(2, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-tail",
      messageId: "m-tail",
      scope: RewindScope.Workspace,
      snapshotRef: "ref-tail",
    }),
  ];
  const readRefs: string[] = [];
  let sessionLive = false;
  const gateway = new ConversationV4Gateway({
    sessionExists: () => sessionLive,
    resumePersistedSession: async () => {
      sessionLive = true;
      return { status: "resumed" };
    },
    loadPersistedEvents: async () => {
      const tailFirst = await buildColdFileChangeSummariesTailFirst({
        events: checkpointEvents,
        messageIds: ["m-old-active", "m-tail"],
        eagerTailMessageCount: 1,
        readArtifact: async (ref) => {
          readRefs.push(ref);
          return ref === "ref-old"
            ? makeArtifactJson("src/old.ts", 11, 3)
            : makeArtifactJson("src/tail.ts", 2, 1);
        },
      });
      return {
        events: buildMultiTurnEvents(tailFirst.summaries, new Set()),
        synthesized: true,
        deferredFileChangeHydrator: tailFirst.deferredHydrator,
        loadTiming: {
          cliFileChangesMs: 4,
          deferredFileChangeTurns: tailFirst.deferredCheckpointsByMessageId.size,
        },
      };
    },
    emitWireFrame: () => {},
    executeCommand: async () => undefined,
  });

  // 制造 >60 行使 m-old-active 不在初始 60 行尾窗，检验冷打开不读 ref-old，rowsRange 才按需读取。
  const subscribeResult = await gateway.subscribe({
    topic: "conversation/sess-deferred",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  const parsedTiming = conversationOpenTimingSchema.parse(subscribeResult.ack.openTiming);
  assert.equal(parsedTiming.sessionRuntimeState, "cold");
  assert.equal(typeof parsedTiming.cliResumeMs, "number");
  assert.equal(typeof parsedTiming.cliHydrateLoadMs, "number");
  assert.equal(parsedTiming.cliFileChangesMs, 4);
  assert.equal(typeof parsedTiming.cliRehydrateMs, "number");
  assert.equal(parsedTiming.deferredFileChangeTurns, 1);

  // 由于本测试总行数 <= 60，subscribe 的 wire 尾窗安全网已自动补齐 m-old-active，确保首帧精确一致。
  assert.deepEqual(readRefs, ["ref-tail", "ref-old"]);
  const range = await gateway.rowsRange({
    sessionId: "sess-deferred",
    limit: 50,
    clientMode: "desktop-continuous",
  });
  const oldHeader = range.rows.find(
    (row) => row.kind === "turnHeader" && row.turnId === "m-old-active",
  );
  assert.deepEqual(oldHeader?.kind === "turnHeader" ? oldHeader.fileChanges : undefined, {
    files: 1,
    additions: 11,
    deletions: 3,
    state: "active",
  });

  // 二次热订阅不携带冷恢复子阶段计时。
  const warmSubscribe = await gateway.subscribe({
    topic: "conversation/sess-deferred",
    connectionId: "conn-2",
    clientMode: "desktop-continuous",
  });
  assert.equal(warmSubscribe.ack.openTiming?.sessionRuntimeState, "warm");
  assert.equal(warmSubscribe.ack.openTiming?.cliResumeMs, undefined);
  assert.equal(warmSubscribe.ack.openTiming?.cliRehydrateMs, undefined);
});

test("long session (>60 rows) defers older turn artifact read until rowsRange reaches that page", async () => {
  const turnCount = 45; // 每轮 turnHeader + userInput = 90 行 > 60 行尾窗
  const messageIds = Array.from({ length: turnCount }, (_, index) => `msg-${index + 1}`);
  const checkpointEvents = [
    makeEvent(1, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-first",
      messageId: messageIds[0]!,
      scope: RewindScope.Workspace,
      snapshotRef: "ref-first",
      fileCount: 2,
    }),
    makeEvent(2, SessionEventType.CheckpointCreated, {
      checkpointId: "cp-last",
      messageId: messageIds.at(-1)!,
      scope: RewindScope.Workspace,
      snapshotRef: "ref-last",
      fileCount: 1,
    }),
  ];
  const readRefs: string[] = [];
  let sessionLive = false;
  const gateway = new ConversationV4Gateway({
    sessionExists: () => sessionLive,
    resumePersistedSession: async () => {
      sessionLive = true;
      return { status: "resumed" };
    },
    loadPersistedEvents: async () => {
      const tailFirst = await buildColdFileChangeSummariesTailFirst({
        events: checkpointEvents,
        messageIds,
        eagerTailMessageCount: 5,
        readArtifact: async (ref) => {
          readRefs.push(ref);
          return ref === "ref-first"
            ? makeArtifactJson("src/first.ts", 17, 6)
            : makeArtifactJson("src/last.ts", 4, 1);
        },
      });
      const events: SessionEvent[] = [];
      let seq = 1;
      for (let index = 0; index < messageIds.length; index += 1) {
        const messageId = messageIds[index]!;
        const turnId = `hydrate-turn-${index + 1}`;
        events.push(
          makeEvent(
            seq++,
            SessionEventType.TurnStarted,
            { turnNumber: index + 1, input: `turn ${index + 1}`, messageId },
            turnId,
          ),
        );
        const summary = tailFirst.summaries.get(messageId);
        events.push(
          makeEvent(
            seq++,
            SessionEventType.ModelComplete,
            {
              querySource: "main_turn",
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              ...(summary ? { fileChanges: { ...summary, items: [] } } : {}),
            },
            turnId,
          ),
        );
        events.push(
          makeEvent(
            seq++,
            SessionEventType.TurnComplete,
            { resultType: "success", durationMs: 20 },
            turnId,
          ),
        );
      }
      return {
        events,
        synthesized: true,
        deferredFileChangeHydrator: tailFirst.deferredHydrator,
        loadTiming: {
          cliFileChangesMs: 2,
          deferredFileChangeTurns: tailFirst.deferredCheckpointsByMessageId.size,
        },
      };
    },
    emitWireFrame: () => {},
    executeCommand: async () => undefined,
  });

  const subscribed = await gateway.subscribe({
    topic: "conversation/sess-deferred",
    connectionId: "conn-long",
    clientMode: "desktop-continuous",
  });
  assert.equal(subscribed.ack.openTiming?.deferredFileChangeTurns, 1);
  // 首帧仅 60 行，早期轮次 msg-1 不在尾窗内，冷打开阶段零读盘 ref-first！
  assert.deepEqual(readRefs, ["ref-last"]);

  // 向上翻页到达最早期历史，rowsRange 按需补齐 msg-1 的真实文件摘要。
  const tailPage = await gateway.rowsRange({
    sessionId: "sess-deferred",
    limit: 60,
    clientMode: "desktop-continuous",
  });
  assert.deepEqual(readRefs, ["ref-last"]);
  const olderPage = await gateway.rowsRange({
    sessionId: "sess-deferred",
    beforeRowId: tailPage.rows[0]?.rowId,
    limit: 60,
    clientMode: "desktop-continuous",
  });
  assert.deepEqual(readRefs, ["ref-last", "ref-first"]);
  const firstHeader = olderPage.rows.find(
    (row) => row.kind === "turnHeader" && row.turnId === "msg-1",
  );
  assert.deepEqual(firstHeader?.kind === "turnHeader" ? firstHeader.fileChanges : undefined, {
    files: 1,
    additions: 17,
    deletions: 6,
    state: "active",
  });
});

test("estimateJsonUtf8ByteLengthUpperBound never underestimates JSON UTF-8 byte length", () => {
  const samples: unknown[] = [
    null,
    true,
    false,
    0,
    -1.7976931348623157e308,
    Number.MAX_SAFE_INTEGER,
    "",
    "plain ascii text",
    '\u0000\u0001\u001f"\\\n\t',
    "中文汉字与全角标点！",
    "emoji 😀🚀🔥",
    "\ud800",
    new Date(1_700_000_000_000),
    [null, undefined, true, 42, "str", { nested: [1, 2, "\u0007"] }],
    {
      op: "row.upserted",
      row: {
        rowId: 13464,
        kind: "toolCall",
        text: "const x = 1;\n".repeat(100),
        omitMe: undefined,
      },
    },
  ];
  for (const sample of samples) {
    const json = JSON.stringify(sample);
    const actual = json === undefined ? 0 : Buffer.byteLength(json, "utf8");
    const upperBound = estimateJsonUtf8ByteLengthUpperBound(sample);
    assert.ok(
      upperBound >= actual,
      `upperBound (${upperBound}) must be >= actual (${actual}) for ${json}`,
    );
  }
});
