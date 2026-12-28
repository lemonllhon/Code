import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
} from "@lcode/contracts";
import {
  MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
  memoryRecallItemSchema,
  parseCommandEnvelope,
  type MemoryRecallItem,
} from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";
import { mergeMemoryRecallItems } from "./product-projection-memory.js";
import {
  loadPersistedConversationMaterialization,
  mergeColdConversationEvents,
} from "./cold-event-merge.js";
import { memoryRecallHandlers } from "./commands/handlers/memory-recall.js";
import { V4CommandNoopError } from "./v4-gateway.js";
import type { V4CommandCoreHost } from "./commands/types.js";
import { isChildExecutionCommand } from "../lcode-protocol/child-session-policy.js";

function makeEvent(
  sequenceNumber: number,
  type: SessionEvent["type"],
  payload: unknown,
  turnId = "runtime-turn-1",
): SessionEvent {
  return {
    id: `event-${sequenceNumber}` as SessionEvent["id"],
    sessionId: "session-1" as SessionEvent["sessionId"],
    turnId: turnId as SessionEvent["turnId"],
    traceId: "trace-1" as SessionEvent["traceId"],
    timestamp: new Date(1000 + sequenceNumber),
    sequenceNumber,
    type,
    payload,
  };
}

const SAMPLE_RECALL_ITEMS: MemoryRecallItem[] = [
  {
    filename: "user_style.md",
    injected: false,
    title: "Prefer concise Chinese responses",
    type: "user",
  },
  {
    filename: "project_arch.md",
    injected: true,
    title: "Enforce architecture governance",
    description: "Always run pnpm architecture:check --changed before committing",
    type: "project",
  },
];

test("memory recall accepts legacy metadata, validates injection and folds flag-only changes once", () => {
  const legacy = { filename: "guide.md", title: "Guide" };
  const candidate = { ...legacy, injected: false };
  const injected = { ...legacy, injected: true };
  assert.deepEqual(memoryRecallItemSchema.parse(legacy), legacy);
  assert.equal(memoryRecallItemSchema.safeParse({ ...legacy, injected: "false" }).success, false);
  assert.deepEqual(mergeMemoryRecallItems([legacy], [candidate]), [candidate]);
  assert.deepEqual(mergeMemoryRecallItems([candidate], [injected]), [injected]);
  assert.equal(mergeMemoryRecallItems([injected], [injected]), undefined);
});

test("live desktop-continuous and cold web-remote-replayable projections produce identical memoryRecall and mutedMemoryFilenames", async () => {
  // 1. Live desktop-continuous projection
  const liveProjection = new ProductProjection("session-1", "epoch-live");
  const liveEvents: SessionEvent[] = [
    makeEvent(1, SessionEventType.SessionCreated, { mode: "build", contextWindow: 200_000 }),
    makeEvent(2, SessionEventType.TurnStarted, {
      turnNumber: 1,
      input: "check architecture",
      messageId: "user-1",
    }),
    makeEvent(3, SessionEventType.ModelRequest, {
      messages: [],
      providerId: "anthropic",
      modelId: "claude-sonnet",
      memoryRecallItems: SAMPLE_RECALL_ITEMS,
      querySource: "main_turn",
      toolCount: 0,
      iteration: 0,
    }),
    makeEvent(4, SessionEventType.ModelComplete, {
      content: "done",
      stopReason: "end_turn",
      querySource: "main_turn",
      toolCallCount: 0,
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }),
    makeEvent(5, SessionEventType.TurnComplete, {
      response: "done",
      tokenCount: 120,
      toolCallCount: 0,
      historyRoundCount: 1,
      duration: 500,
      resultType: "success",
    }),
    makeEvent(6, SessionEventType.MemoryRecallMuteChanged, {
      mutedFilenames: ["user_style.md"],
    }),
  ];
  for (const event of liveEvents) {
    liveProjection.applyEvent(event);
  }
  const liveSnapshot = liveProjection.getSnapshot();
  const liveHeader = liveSnapshot.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(liveHeader?.kind, "turnHeader");
  assert.deepEqual(liveHeader?.memoryRecall, SAMPLE_RECALL_ITEMS);
  assert.deepEqual(liveSnapshot.config.mutedMemoryFilenames, ["user_style.md"]);

  // 2. Cold web-remote-replayable projection from persisted transcript + session_entry
  const persistedMessages: MessageWithParts[] = [
    {
      info: {
        id: "user-1",
        role: "user",
        time: { created: 1000 },
        modelSelection: { providerId: "anthropic", modelId: "claude-sonnet" },
        anchor: { turnId: "runtime-turn-1", sourceCommandId: "cmd-1" },
      },
      parts: [{ type: "text", id: "p-user", text: "check architecture" }],
    },
    {
      info: {
        id: "assistant-1",
        role: "assistant",
        parentID: "user-1",
        time: { created: 1100, completed: 1500 },
        anchor: { turnId: "runtime-turn-1", historyRoundCount: 1 },
      },
      parts: [
        {
          type: "step-start",
          id: "p-step",
          sessionID: "session-1",
          messageID: "assistant-1",
          memoryRecallItems: SAMPLE_RECALL_ITEMS,
        },
        { type: "text", id: "p-text", text: "done" },
      ],
    },
  ] as unknown as MessageWithParts[];

  const persistedEntries: SessionEntryInfo[] = [
    {
      id: `session-1:${MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE}`,
      sessionID: "session-1" as SessionEntryInfo["sessionID"],
      type: MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE,
      time: { created: 1600, updated: 1600 },
      data: { version: 1, filenames: ["user_style.md"] },
    },
  ];

  const source = await loadPersistedConversationMaterialization({
    memoryEvents: [],
    sessionId: "session-1",
    store: {
      messages: async () => persistedMessages,
      readTarget: async () => null,
      sessionEntries: async () => persistedEntries,
    },
  });
  assert.deepEqual(source.mutedMemoryFilenames, ["user_style.md"]);

  const merged = mergeColdConversationEvents({
    sessionId: "session-1",
    contextWindow: 200_000,
    memoryEvents: source.memoryEvents,
    messages: source.messages,
    mutedMemoryFilenames: source.mutedMemoryFilenames,
    goalVerificationEntries: source.goalVerificationEntries,
    target: source.target,
  });
  const coldProjection = new ProductProjection("session-1", "epoch-cold");
  coldProjection.beginHydrationReplay();
  for (const event of merged.events) {
    coldProjection.applyHydrationEvent(event);
  }
  coldProjection.completeHydrationReplay();
  const coldSnapshot = coldProjection.getSnapshot();
  const coldHeader = coldSnapshot.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(coldHeader?.kind, "turnHeader");
  assert.deepEqual(coldHeader?.memoryRecall, liveHeader?.memoryRecall);
  assert.deepEqual(
    coldSnapshot.config.mutedMemoryFilenames,
    liveSnapshot.config.mutedMemoryFilenames,
  );

  // 3. In-process reconnect where a newer live MemoryRecallMuteChanged unmuted back to []
  const reconnectedMerge = mergeColdConversationEvents({
    sessionId: "session-1",
    contextWindow: 200_000,
    memoryEvents: [
      makeEvent(10, SessionEventType.MemoryRecallMuteChanged, {
        mutedFilenames: ["user_style.md"],
      }),
      makeEvent(11, SessionEventType.MemoryRecallMuteChanged, { mutedFilenames: [] }),
    ],
    messages: source.messages,
    mutedMemoryFilenames: source.mutedMemoryFilenames,
    goalVerificationEntries: source.goalVerificationEntries,
    target: source.target,
  });
  assert.equal(
    reconnectedMerge.diagnostics.some((d) => d.code === "cold_merge.unclassified_event_preserved"),
    false,
  );
  const reconnectedProjection = new ProductProjection("session-1", "epoch-reconnect");
  reconnectedProjection.beginHydrationReplay();
  for (const event of reconnectedMerge.events) {
    reconnectedProjection.applyHydrationEvent(event);
  }
  reconnectedProjection.completeHydrationReplay();
  assert.deepEqual(reconnectedProjection.getSnapshot().config.mutedMemoryFilenames, []);
  assert.deepEqual(
    reconnectedProjection.getSnapshot().rows.window.find((row) => row.kind === "turnHeader")
      ?.memoryRecall,
    SAMPLE_RECALL_ITEMS,
  );
});

test("setMutedMemoryRecall envelope validation, handler noop semantics, and child session guard", async () => {
  const invalidEnvelope = parseCommandEnvelope({
    commandId: "cmd-bad",
    clientId: "client-1",
    sessionId: "session-1",
    type: "setMutedMemoryRecall",
    payload: { filename: "../escape.md", muted: true },
    issuedAt: 1000,
  });
  assert.equal(invalidEnvelope.ok, false);

  const validEnvelope = parseCommandEnvelope({
    commandId: "cmd-ok",
    clientId: "client-1",
    sessionId: "session-1",
    type: "setMutedMemoryRecall",
    payload: { filename: "user_style.md", muted: true },
    issuedAt: 1000,
  });
  assert.equal(validEnvelope.ok, true);

  let callCount = 0;
  const host = {
    getRecord: () => ({
      traceContext: { traceId: "trace-1" },
      app: {
        runtime: {
          setMutedMemoryRecall: async ({
            filename,
            muted,
          }: {
            filename: string;
            muted: boolean;
          }) => {
            callCount += 1;
            return {
              changed: callCount === 1,
              mutedFilenames: muted ? [filename] : [],
            };
          },
        },
      },
    }),
  } as unknown as V4CommandCoreHost;

  assert.equal(
    await memoryRecallHandlers.setMutedMemoryRecall(host, validEnvelope.envelope),
    undefined,
  );
  await assert.rejects(
    () => memoryRecallHandlers.setMutedMemoryRecall(host, validEnvelope.envelope),
    V4CommandNoopError,
  );

  // 只读子会话禁止执行记忆召回屏蔽切换
  assert.equal(isChildExecutionCommand("setMutedMemoryRecall"), true);
});
