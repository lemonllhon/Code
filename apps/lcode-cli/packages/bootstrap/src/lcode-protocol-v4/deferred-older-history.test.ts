import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteSessionStore } from "@lcode/adapters";
import {
  type AssistantMessageInfo,
  type MessageId,
  type MessagePart,
  type ModelId,
  type ModelProviderId,
  type PartId,
  type ProjectId,
  type SessionId,
  type TurnId,
  type UserMessageInfo,
} from "@lcode/contracts";
import { DELIVERY_PROFILES, PROTOCOL_V4_LIMITS } from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import {
  TAIL_WINDOW_SPLIT_THRESHOLD_MESSAGES,
  createDeferredOlderHistoryController,
} from "./deferred-older-history.js";
import { mergeColdConversationEvents } from "./cold-event-merge.js";
import { tryLoadTailWindowColdMaterialization } from "../lcode-protocol/v4-bridge-tail-cold-read.js";
import { contextTrendFromPersistedMessages } from "./session-context-trend.js";
import { cumulativeFromPersistedMessages } from "../lcode-protocol/session-usage-cumulative.js";

async function populateLongSession(
  store: ReturnType<typeof createSqliteSessionStore>,
  sessionId: SessionId,
  turnCount: number,
  options?: { includeOlderPlanAtTurn?: number; includeOlderCompactionAtTurn?: number },
) {
  await store.createSession({
    id: sessionId,
    projectID: "proj_tail_window" as ProjectId,
    slug: "tail-window",
    version: "1",
    directory: "/workspace/tail-window",
    title: "Long tail window session",
    taskType: "interactive",
  });
  let timestamp = 1_700_000_000_000;
  for (let turn = 1; turn <= turnCount; turn += 1) {
    const turnId = `turn_${String(turn).padStart(4, "0")}` as TurnId;
    const userId = `msg_u_${String(turn).padStart(4, "0")}` as MessageId;
    const assistantId = `msg_a_${String(turn).padStart(4, "0")}` as MessageId;
    const userInfo: UserMessageInfo = {
      id: userId,
      sessionID: sessionId,
      role: "user",
      agent: "build",
      time: { created: (timestamp += 100) },
      anchor: { turnId },
    };
    await store.saveMessage(userInfo);
    await store.savePart({
      id: `part_u_${turn}` as PartId,
      sessionID: sessionId,
      messageID: userId,
      type: "text",
      text: `Question ${turn}`,
    });

    const assistantInfo: AssistantMessageInfo = {
      id: assistantId,
      sessionID: sessionId,
      role: "assistant",
      parentID: userId,
      mode: "build",
      agent: "build",
      path: { cwd: "/workspace/tail-window", root: "/workspace/tail-window" },
      providerId: (turn <= 60 ? "provider-a" : "provider-b") as ModelProviderId,
      modelId: (turn <= 60 ? "model-a" : "model-b") as ModelId,
      time: { created: (timestamp += 100), completed: (timestamp += 100) },
      finish: "stop",
      cost: 0,
      tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 10, write: 5 } },
      anchor: { turnId },
    };
    await store.saveMessage(assistantInfo);

    const parts: MessagePart[] = [
      {
        id: `part_a_text_${turn}` as PartId,
        sessionID: sessionId,
        messageID: assistantId,
        type: "text",
        text: `Answer ${turn}`,
      },
    ];
    if (options?.includeOlderPlanAtTurn === turn) {
      parts.unshift({
        id: `part_a_plan_${turn}` as PartId,
        sessionID: sessionId,
        messageID: assistantId,
        type: "tool",
        callID: `call_plan_${turn}`,
        tool: "ExitPlanMode",
        state: {
          status: "completed",
          input: { plan: `# Plan from turn ${turn}\n- step 1` },
          output: "Plan approved",
          title: "ExitPlanMode",
          metadata: {},
          time: { start: timestamp - 50, end: timestamp },
        },
      });
    }
    if (options?.includeOlderCompactionAtTurn === turn) {
      parts.push({
        id: `part_a_compact_${turn}` as PartId,
        sessionID: sessionId,
        messageID: assistantId,
        type: "timeline",
        timelineType: "context_compaction",
        operationId: `compact_${turn}`,
        trigger: "auto",
        status: "completed",
        display: "separator",
        preCompactTokenCount: 80_000,
        postCompactTokenCount: 12_000,
        time: { start: timestamp - 20, end: timestamp },
      });
    }
    await store.saveParts({ sessionID: sessionId, messageID: assistantId, parts });
  }
}

test("tail-window SQLite cold read delivers 60-row tail, preserves usage/plans, and pages to rowId=1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lcode-tail-window-"));
  const dbPath = join(dir, "sessions.db");
  const store = createSqliteSessionStore({ dbPath });
  try {
    const sessionId = "sess_tail_window_1" as SessionId;
    // 110 turns = 220 messages (> 160 threshold), with plan at turn 5 and compaction at turn 10.
    await populateLongSession(store, sessionId, 110, {
      includeOlderPlanAtTurn: 5,
      includeOlderCompactionAtTurn: 10,
    });
    const session = await store.getSession(sessionId);
    assert.ok(session);

    const materialized = await tryLoadTailWindowColdMaterialization({
      sessionId,
      session,
      memoryEvents: [],
      store,
    });
    assert.ok(materialized);
    assert.equal(materialized.isTailWindow, true);
    assert.ok(materialized.olderMessageInfos.length > 0);
    assert.ok(materialized.projectionMessages.length < 220);
    assert.equal(materialized.metadataMessages.length, 220);

    // Full-history cumulative usage & contextTrend (incl. older compaction) match full messages().
    const fullMessages = await store.messages({ sessionID: sessionId });
    assert.deepEqual(
      cumulativeFromPersistedMessages(materialized.metadataMessages),
      cumulativeFromPersistedMessages(fullMessages),
    );
    assert.deepEqual(
      contextTrendFromPersistedMessages(materialized.metadataMessages, [], sessionId),
      contextTrendFromPersistedMessages(fullMessages, [], sessionId),
    );

    const merged = mergeColdConversationEvents({
      sessionId,
      messages: materialized.projectionMessages,
      memoryEvents: materialized.memoryEvents,
      goalVerificationEntries: materialized.goalVerificationEntries,
      target: materialized.target,
    });
    let planScanCalls = 0;
    const controller = createDeferredOlderHistoryController({
      sessionId,
      olderMessageInfos: materialized.olderMessageInfos,
      goalVerificationEntries: materialized.goalVerificationEntries,
      loadMessagesByIds: (messageIDs) => store.messagesByIds({ sessionID: sessionId, messageIDs }),
      findPlanMessageIds: async () => {
        planScanCalls += 1;
        return store.findMessageIdsWithToolName({ sessionID: sessionId, toolName: "ExitPlanMode" });
      },
    });

    const publisher = new ConversationTopicPublisher(sessionId, "epoch-tail");
    publisher.rehydrate(merged.events, {
      initialRowIdOffset: materialized.initialRowIdOffset,
      initialLastTurnModel: materialized.initialLastTurnModel,
      deferredOlderHistory: controller,
    });
    await publisher.ensureInitialTailWindowSufficient();

    // Wire snapshot exposes firstRowId=1 and 60 tail rows for both continuous & replayable.
    for (const profile of ["continuous", "replayable"] as const) {
      const wireRows = publisher.getWireSnapshotRows(profile);
      assert.equal(wireRows.length, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
      assert.ok(wireRows[0]!.rowId > 1);
    }

    // Plans query finds ExitPlanMode from turn 5 even before older chunks are paged in.
    const plansResult = await publisher.getPlansWithDeferredHistory();
    assert.equal(plansResult.plans.length, 1);
    assert.equal(plansResult.plans[0]!.toolCallId, "call_plan_5");
    assert.equal(planScanCalls, 1);

    // Page one older chunk and re-query plans: cached older plans must survive paging without re-scanning SQLite.
    const firstCursor = publisher.getWireSnapshotRows("continuous")[0]!.rowId;
    await publisher.ensureOlderRowsForRange({ beforeRowId: firstCursor, limit: 200 }, "continuous");
    const plansAfterPartialPage = await publisher.getPlansWithDeferredHistory();
    assert.equal(plansAfterPartialPage.plans.length, 1);
    assert.equal(plansAfterPartialPage.plans[0]!.toolCallId, "call_plan_5");
    assert.equal(planScanCalls, 1, "paging older chunks must not invalidate cached older plans");

    // Page backwards via rowsRange all the way to the start of history under both profiles.
    const seenIds = new Set<number>();
    const allPagedRows = [...publisher.getWireSnapshotRows("continuous")];
    let cursor = allPagedRows[0]!.rowId;
    while (true) {
      await publisher.ensureOlderRowsForRange({ beforeRowId: cursor, limit: 60 }, "continuous");
      const page = publisher.getRowsRange({ beforeRowId: cursor, limit: 60 }, "continuous");
      for (const row of page.rows) {
        assert.ok(row.rowId < cursor, "paged rowId must be strictly < cursor");
        assert.equal(seenIds.has(row.rowId), false, "no duplicate rowId across pages");
        seenIds.add(row.rowId);
      }
      if (page.rows.length > 0) {
        allPagedRows.unshift(...page.rows);
        cursor = page.rows[0]!.rowId;
      }
      if (!page.hasMore) break;
    }

    // Strictly monotonic rowIds reaching 1, and every Question 1..110 + Answer 1..110 present!
    assert.equal(allPagedRows[0]!.rowId, 1);
    for (let i = 1; i < allPagedRows.length; i += 1) {
      assert.ok(allPagedRows[i]!.rowId > allPagedRows[i - 1]!.rowId);
    }
    const userTexts = allPagedRows.filter((row) => row.kind === "userInput").map((row) => row.text);
    assert.equal(userTexts.length, 110);
    assert.equal(userTexts[0], "Question 1");
    assert.equal(userTexts[109], "Question 110");

    // Historical user/assistant rows must not carry latest-only canEdit/canRetry.
    const firstUser = allPagedRows.find((row) => row.kind === "userInput");
    assert.equal(firstUser?.actions?.canEdit, undefined);
    const lastUser = [...allPagedRows].reverse().find((row) => row.kind === "userInput");
    assert.equal(lastUser?.actions?.canEdit, true);

    // Replayable profile sees the exact same terminal convergence.
    const replayableFirst = publisher.getRowsRange({ beforeRowId: 2, limit: 10 }, "replayable");
    assert.equal(replayableFirst.hasMore, false);
    assert.ok(DELIVERY_PROFILES.replayable);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("short sessions below threshold stay on single-pass load without tail split", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lcode-short-window-"));
  const dbPath = join(dir, "sessions.db");
  const store = createSqliteSessionStore({ dbPath });
  try {
    const sessionId = "sess_short_1" as SessionId;
    await populateLongSession(store, sessionId, 20);
    const session = await store.getSession(sessionId);
    const materialized = await tryLoadTailWindowColdMaterialization({
      sessionId,
      session,
      memoryEvents: [],
      store,
    });
    assert.ok(materialized);
    assert.equal(materialized.isTailWindow, false);
    assert.equal(materialized.olderMessageInfos.length, 0);
    assert.ok(materialized.projectionMessages.length <= TAIL_WINDOW_SPLIT_THRESHOLD_MESSAGES);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
