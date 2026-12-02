import assert from "node:assert/strict";
import test from "node:test";
import {
  createMessageId,
  createPartId,
  createProjectId,
  createTurnId,
  RewindStrategy,
} from "../deps.js";
import type {
  CompactionPart,
  MessageId,
  MessageInfo,
  MessageWithParts,
  SessionInfo,
  SessionStorePort,
} from "../deps.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { rewindConversationToMessage } from "./rewind-message.js";

function buildSessionFixture(sessionId: SessionInfo["id"]) {
  const m1 = createMessageId();
  const m2 = createMessageId();
  const m3 = createMessageId();
  const m4 = createMessageId();
  const m5 = createMessageId();
  const m6 = createMessageId();
  const m7 = createMessageId();
  const turn1 = createTurnId();
  const turn2 = createTurnId();
  const turn3 = createTurnId();

  const user = (
    id: MessageId,
    text: string,
    created: number,
    turnId = turn1,
  ): MessageWithParts => ({
    info: {
      id,
      sessionID: sessionId,
      role: "user",
      time: { created },
      anchor: { turnId },
    },
    parts: [
      {
        id: createPartId(),
        messageID: id,
        sessionID: sessionId,
        type: "text",
        text,
      },
    ],
  });

  const assistant = (
    id: MessageId,
    parentID: MessageId,
    text: string,
    created: number,
    turnId: ReturnType<typeof createTurnId>,
    tokens: { input: number; cacheRead: number },
  ): MessageWithParts => ({
    info: {
      id,
      sessionID: sessionId,
      parentID,
      role: "assistant",
      mode: "build",
      providerID: "test-provider",
      modelID: "test-model",
      cost: 0,
      tokens: {
        total: tokens.input + 10,
        input: tokens.input,
        output: 10,
        reasoning: 0,
        cache: { read: tokens.cacheRead, write: 0 },
      },
      time: { created, completed: created + 1 },
      anchor: { turnId },
    },
    parts: [
      {
        id: createPartId(),
        messageID: id,
        sessionID: sessionId,
        type: "text",
        text,
      },
    ],
  });

  const compactionPart: CompactionPart = {
    id: createPartId(),
    messageID: m3,
    sessionID: sessionId,
    type: "compaction",
    auto: true,
    compactBoundary: {
      boundaryId: "boundary-1",
      preCompactTokenCount: 10_000,
      summarizedMessageCount: 2,
      traceId: "trace-compact-1",
      trigger: "auto",
      preservedSegment: {
        anchorMessageId: m3,
        headMessageId: m2,
        tailMessageId: m2,
      },
    },
  };

  const compactSummary: MessageWithParts = {
    info: {
      id: m3,
      sessionID: sessionId,
      role: "user",
      summary: { title: "summary", diffs: [] },
      time: { created: 3 },
    },
    parts: [
      compactionPart,
      {
        id: createPartId(),
        messageID: m3,
        sessionID: sessionId,
        type: "text",
        text: "compacted summary body",
      },
    ],
  };

  const allMessages: MessageWithParts[] = [
    user(m1, "very old pre-compaction prompt", 1, turn1),
    assistant(m2, m1, "preserved pre-compaction reply", 2, turn1, { input: 50, cacheRead: 20 }),
    compactSummary,
    user(m4, "post-compaction prompt 1", 4, turn2),
    assistant(m5, m4, "post-compaction reply 1", 5, turn2, { input: 100, cacheRead: 80 }),
    user(m6, "edited prompt to rewind", 6, turn3),
    assistant(m7, m6, "stale reply being cut", 7, turn3, { input: 200, cacheRead: 10 }),
  ];

  const session: SessionInfo = {
    id: sessionId,
    projectID: createProjectId(),
    slug: "long-session",
    title: "Long session",
    directory: "/fixture",
    version: "test",
    time: { created: 1, updated: 7 },
  };

  return {
    allMessages,
    compactionPart,
    ids: { m1, m2, m3, m4, m5, m6, m7 },
    session,
  };
}

test("rewindConversationToMessage uses messageInfos + readCompactionParts + messagesByIds without reading full messages()", async () => {
  const { runtime } = createMockRuntime();
  const fixture = buildSessionFixture(runtime.sessionId);
  let infoCalls = 0;
  let compactionCalls = 0;
  let hydratedBatches: MessageId[][] = [];
  let savedRevert: SessionInfo["revert"] | undefined;
  const byId = new Map(fixture.allMessages.map((message) => [message.info.id, message]));

  runtime.sessionStore = {
    getSession: async () => fixture.session,
    setRevert: async (input: { revert?: SessionInfo["revert"] }) => {
      savedRevert = input.revert;
      return { ...fixture.session, revert: input.revert };
    },
    messages: async () => {
      throw new Error("rewind must not call full sessionStore.messages() when tail methods exist");
    },
    messageInfos: async (): Promise<MessageInfo[]> => {
      infoCalls += 1;
      return fixture.allMessages.map((message) => message.info);
    },
    readCompactionParts: async (): Promise<CompactionPart[]> => {
      compactionCalls += 1;
      return [fixture.compactionPart];
    },
    messagesByIds: async (input: { messageIDs: readonly MessageId[] }) => {
      hydratedBatches.push([...input.messageIDs]);
      return input.messageIDs
        .map((id) => byId.get(id))
        .filter((message): message is MessageWithParts => Boolean(message));
    },
  } as unknown as SessionStorePort;

  // 模拟 v4 editUserQuery：用 assistant 锚点 m7 回溯到所属 turn 的 user prompt m6。
  const events: Parameters<typeof rewindConversationToMessage>[0]["events"] = [];
  const result = await rewindConversationToMessage.call(runtime, {
    events,
    targetMessageId: fixture.ids.m7,
    traceContext: runtime.rootTraceContext,
  });

  assert.equal(result.strategy, RewindStrategy.ActiveChain);
  assert.equal(result.keptMessageCount, 5);
  assert.equal(events.length, 1);
  assert.equal(infoCalls, 1);
  assert.equal(compactionCalls, 1);
  assert.equal(hydratedBatches.length, 1);

  const hydratedIds = new Set(hydratedBatches[0]);
  // 活跃尾段 m3/m4/m5 及 preservedSegment m2 必须按需补齐；m1（compact 之前）与 m6/m7（已裁掉）绝不加载 parts。
  assert.deepEqual(
    hydratedIds,
    new Set([fixture.ids.m2, fixture.ids.m3, fixture.ids.m4, fixture.ids.m5]),
  );
  assert.equal(savedRevert?.keptMessageIDs?.length, 5);
  assert.equal(runtime.latestConversationMessageId, fixture.ids.m5);
  assert.equal(runtime.turnNumber, 1);
  // mainTurnCacheHitAggregate 包含活跃区内的 m2（preserved）和 m5 的原始持久化 token 统计。
  assert.equal(runtime.mainTurnCacheHitAggregate.requestCount, 2);
  assert.equal(runtime.mainTurnCacheHitAggregate.totalInputTokens, 150);
  assert.equal(runtime.mainTurnCacheHitAggregate.totalCacheReadTokens, 100);

  const historyText = JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
  assert.match(historyText, /compacted summary body/);
  assert.match(historyText, /preserved pre-compaction reply/);
  assert.match(historyText, /post-compaction reply 1/);
  assert.doesNotMatch(
    historyText,
    /very old pre-compaction prompt|edited prompt to rewind|stale reply being cut/,
  );
});

test("rewindConversationToMessage falls back cleanly to sessionStore.messages() when optional light-read methods are absent", async () => {
  const { runtime } = createMockRuntime();
  const fixture = buildSessionFixture(runtime.sessionId);
  let fullReadCalls = 0;

  runtime.sessionStore = {
    getSession: async () => fixture.session,
    setRevert: async (input: { revert?: SessionInfo["revert"] }) => ({
      ...fixture.session,
      revert: input.revert,
    }),
    messages: async () => {
      fullReadCalls += 1;
      return fixture.allMessages;
    },
  } as unknown as SessionStorePort;

  const result = await rewindConversationToMessage.call(runtime, {
    events: [],
    targetMessageId: fixture.ids.m6,
    traceContext: runtime.rootTraceContext,
  });

  assert.equal(result.strategy, RewindStrategy.ActiveChain);
  assert.equal(result.keptMessageCount, 5);
  assert.equal(fullReadCalls, 1);
  assert.equal(runtime.latestConversationMessageId, fixture.ids.m5);
});
