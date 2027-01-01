import assert from "node:assert/strict";
import test from "node:test";
import {
  PROTOCOL_V4_LIMITS,
  conversationSnapshotSchema,
  type ConversationRow,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type V4ConversationRowsRangeParams,
  type V4ConversationRowsRangeResult,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationProjectionStore, hasOlderRows } from "./conversationProjectionStore.js";
import {
  ACTIVE_WINDOW_TRIM_HARD_CAP_ROWS,
  ACTIVE_WINDOW_TRIM_HIGH_WATER_ROWS,
  KEEP_WARM_WINDOW_MAX_ROWS,
  LEADING_TURN_COMPLETE_MAX_PAGES,
  applyOlderRowsPage,
  mergeLeadingTurnCompletionRows,
  trimActiveWindowHead,
  trimSnapshotWindowOnAppend,
  trimWindowHeadToBudget,
} from "./conversationWindowBudget.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";

function makeTurnRows(
  turnId: string,
  startRowId: number,
  rowCount: number,
  options: {
    state?: "running" | "completedSuccess";
    withLeadingMarker?: boolean;
    withFileChanges?: boolean;
  } = {},
): ConversationRow[] {
  const rows: ConversationRow[] = [];
  let rowId = startRowId;
  if (options.withLeadingMarker) {
    rows.push({
      rowId,
      createdAt: rowId * 1000,
      createdAtSeq: rowId,
      turnId,
      entityId: `marker-${turnId}`,
      kind: "timelineMarker",
      lane: "lightBoundary",
      marker: {
        type: "modelChange",
        toProvider: "openai",
        toModel: "gpt-5",
        toThought: "",
      },
    });
    rowId += 1;
  }
  rows.push({
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: turnId,
    kind: "turnHeader",
    origin: "userInput",
    executionKind: "agent",
    state: options.state ?? "completedSuccess",
    startedAt: rowId * 1000,
    ...(options.withFileChanges
      ? { fileChanges: { files: 1, additions: 3, deletions: 1, state: "active" as const } }
      : {}),
  });
  rowId += 1;
  rows.push({
    rowId,
    createdAt: rowId * 1000,
    createdAtSeq: rowId,
    turnId,
    entityId: `user-${turnId}`,
    kind: "userInput",
    origin: "realUser",
    text: `Prompt for ${turnId}`,
  });
  rowId += 1;
  while (rows.length < rowCount) {
    rows.push({
      rowId,
      createdAt: rowId * 1000,
      createdAtSeq: rowId,
      turnId,
      entityId: `text-${turnId}-${rowId}`,
      kind: "assistantText",
      text: `Output ${rowId}`,
      state: options.state === "running" && rows.length === rowCount - 1 ? "streaming" : "complete",
    });
    rowId += 1;
  }
  return rows;
}

function makeSnapshot(
  allRows: readonly ConversationRow[],
  windowRows: readonly ConversationRow[],
  seq = 1,
): ConversationSnapshot {
  return conversationSnapshotSchema.parse({
    protocolVersion: 1,
    sessionId: "large-session",
    logEpoch: "epoch-1",
    seq,
    revision: seq,
    control: {
      phase: "completedSuccess",
      sessionEnded: false,
      canStop: false,
      stopState: "idle",
      stopTargetKind: "assistant",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: Object.fromEntries(
      [
        "fork",
        "compact",
        "switchModelConfig",
        "setFollowupMode",
        "queueEdit",
        "sendQueuedNow",
        "pauseGoal",
        "resumeGoal",
      ].map((key) => [key, { allowed: true }]),
    ),
    inputRouting: { mode: "enqueue" },
    config: { provider: "fixture", model: "fixture", thought: "", followupMode: "queue" },
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    rows: {
      window: [...windowRows],
      totalCount: allRows.length,
      firstRowId: allRows[0]?.rowId ?? null,
    },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: null,
  });
}

function createStoreHarness(allRows: readonly ConversationRow[]) {
  const topic = "conversation/large-session";
  const rangeRequests: V4ConversationRowsRangeParams[] = [];
  let holdRange: Promise<void> | null = null;

  const transport = {
    subscribe: async () => ({
      ack: { subscriptionId: "sub-1", mode: "snapshot" as const, logEpoch: "epoch-1" },
    }),
    activate: () => {},
    resync: async ({ subscriptionId }: Parameters<ConversationTransport["resync"]>[0]) => ({
      ack: { subscriptionId, mode: "snapshot" as const, logEpoch: "epoch-1" },
    }),
    unsubscribe: async () => {},
    rowsRange: async (
      params: V4ConversationRowsRangeParams,
    ): Promise<V4ConversationRowsRangeResult> => {
      rangeRequests.push(params);
      if (holdRange) await holdRange;
      const beforeRowId = params.beforeRowId ?? Number.POSITIVE_INFINITY;
      const eligible = allRows.filter((row) => row.rowId < beforeRowId);
      const start = Math.max(0, eligible.length - params.limit);
      return {
        rows: eligible.slice(start),
        atSeq: 1,
        atRevision: 1,
        atLogEpoch: "epoch-1",
        hasMore: start > 0,
      };
    },
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
  } as unknown as ConversationTransport;

  const store = new ConversationProjectionStore(topic, transport);
  const deliverSnapshot = (windowRows: readonly ConversationRow[], seq = 1) => {
    const frame: ConversationTopicFrame = {
      topic,
      subscriptionId: "sub-1",
      fromSeq: 0,
      toSeq: seq,
      sentAt: 1000,
      payload: { kind: "snapshot", snapshot: makeSnapshot(allRows, windowRows, seq) },
    };
    store.handleFrame(frame, { deliveryKind: "initial" });
  };

  return {
    store,
    rangeRequests,
    deliverSnapshot,
    setHoldRange(promise: Promise<void> | null) {
      holdRange = promise;
    },
  };
}

test("mergeLeadingTurnCompletionRows aligns to target turnHeader and discards spilled older-turn rows", () => {
  const olderTurn = makeTurnRows("turn-1", 1, 90);
  const targetTurn = makeTurnRows("turn-2", 91, 110, { withLeadingMarker: true });
  const initialWindow = targetTurn.slice(-60);
  const fetched = [...olderTurn, ...targetTurn.slice(0, targetTurn.length - 60)];

  const merged = mergeLeadingTurnCompletionRows(initialWindow, fetched, "turn-2");
  assert.ok(merged);
  assert.equal(merged.completed, true);
  assert.equal(merged.window.length, 110);
  assert.equal(merged.window[0]?.rowId, 91, "保留紧邻同轮的 lightBoundary 起点");
  assert.equal(merged.window[1]?.kind, "turnHeader");
  assert.equal(
    merged.window.every((row) => row.turnId === "turn-2"),
    true,
  );
});

test("completeIncompleteLeadingTurn completes only the initial leading turn without cascading across older turns", async (t) => {
  // 复现真实长会话结构：每轮 110 行（超过 60 行尾窗），共 6 轮 660 行。
  const allRows: ConversationRow[] = [];
  for (let turnIndex = 0; turnIndex < 6; turnIndex += 1) {
    allRows.push(...makeTurnRows(`turn-${turnIndex + 1}`, turnIndex * 110 + 1, 110));
  }
  const { store, rangeRequests, deliverSnapshot } = createStoreHarness(allRows);
  t.after(() => store.close());

  await store.connect();
  deliverSnapshot(allRows.slice(-PROTOCOL_V4_LIMITS.snapshotTailWindowRows));
  const initialFileChangesRev = store.getState().fileChangesRevision;

  await store.completeIncompleteLeadingTurn();
  assert.equal(rangeRequests.length, 1, "单次 200 行补齐即可完成首轮，不得级联多页");
  assert.equal(rangeRequests[0]?.limit, PROTOCOL_V4_LIMITS.rowsRangeMaxLimit);
  const afterComplete = store.getState().snapshot!;
  assert.equal(afterComplete.rows.window.length, 110);
  assert.equal(afterComplete.rows.window[0]?.turnId, "turn-6");
  assert.equal(afterComplete.rows.window[0]?.kind, "turnHeader");
  assert.equal(hasOlderRows(afterComplete), true);
  assert.equal(
    store.getState().fileChangesRevision,
    initialFileChangesRev,
    "首轮补齐不得触发提交文件范围重扫",
  );

  // 重复调用或用户主动上滚 loadOlder 后，不得再次触发自动补齐。
  await store.completeIncompleteLeadingTurn();
  assert.equal(rangeRequests.length, 1);

  await store.loadOlder();
  assert.equal(rangeRequests.length, 2);
  assert.equal(rangeRequests[1]?.beforeRowId, afterComplete.rows.window[0]?.rowId);
  assert.equal(rangeRequests[1]?.limit, PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
  assert.equal(store.getState().snapshot!.rows.window.length, 170);
  assert.equal(store.getState().fileChangesRevision, initialFileChangesRev);

  // loadOlder 落入 turn-5 中部后，completeIncompleteLeadingTurn 必须保持 no-op。
  await store.completeIncompleteLeadingTurn();
  assert.equal(rangeRequests.length, 2);
});

test("completeIncompleteLeadingTurn stops at page budget on extreme single turns and preserves concurrent live deltas", async (t) => {
  const hugeTurn = makeTurnRows("turn-huge", 1, 600);
  const { store, rangeRequests, deliverSnapshot, setHoldRange } = createStoreHarness(hugeTurn);
  t.after(() => store.close());

  await store.connect();
  deliverSnapshot(hugeTurn.slice(-60), 1);

  const gate = Promise.withResolvers<void>();
  setHoldRange(gate.promise);
  const completing = store.completeIncompleteLeadingTurn();
  await Promise.resolve();

  // 在途期间到达一条实时 delta，不能被延迟提交的前缀覆盖丢失。
  const appendedRow: ConversationRow = {
    rowId: 601,
    createdAt: 601_000,
    createdAtSeq: 601,
    turnId: "turn-huge",
    entityId: "text-live-601",
    kind: "assistantText",
    text: "Live tail output",
    state: "complete",
  };
  store.handleFrame(
    {
      topic: "conversation/large-session",
      subscriptionId: "sub-1",
      fromSeq: 1,
      toSeq: 2,
      sentAt: 2000,
      payload: { kind: "deltas", deltas: [{ op: "row.appended", row: appendedRow }] },
    },
    { deliveryKind: "online" },
  );

  setHoldRange(null);
  gate.resolve();
  await completing;

  assert.equal(rangeRequests.length, LEADING_TURN_COMPLETE_MAX_PAGES);
  const window = store.getState().snapshot!.rows.window;
  assert.equal(window.length, 60 + LEADING_TURN_COMPLETE_MAX_PAGES * 200 + 1);
  assert.equal(window.at(-1)?.rowId, 601, "并发实时追加行必须完整保留");
});

test("bidirectional window trimming respects multi-pane history retention, keepWarm shrink, and reloads cleanly on scroll-up", async (t) => {
  const allRows: ConversationRow[] = [];
  for (let turnIndex = 0; turnIndex < 8; turnIndex += 1) {
    allRows.push(...makeTurnRows(`turn-${turnIndex + 1}`, turnIndex * 80 + 1, 80));
  }
  const { store, deliverSnapshot } = createStoreHarness(allRows);
  t.after(() => store.close());

  await store.connect();
  deliverSnapshot(allRows, 10);
  assert.equal(store.getState().snapshot!.rows.window.length, 640);

  // 多 pane 同会话：pane-a 贴底，pane-b 仍在离底阅读历史 → 禁止裁剪。
  store.setHistoryRetention("pane-b", true);
  store.setHistoryRetention("pane-a", false);
  assert.equal(store.getState().snapshot!.rows.window.length, 640);

  // pane-b 回到底部释放保留租约 → 自动按 Turn 边界裁回预算内，同时保留 firstRowId/totalCount/seq。
  store.setHistoryRetention("pane-b", false);
  const trimmed = store.getState().snapshot!;
  assert.ok(trimmed.rows.window.length <= ACTIVE_WINDOW_TRIM_HIGH_WATER_ROWS);
  assert.ok(trimmed.rows.window.length >= PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
  assert.equal(trimmed.rows.window[0]?.kind, "turnHeader");
  assert.equal(trimmed.rows.firstRowId, 1);
  assert.equal(trimmed.rows.totalCount, 640);
  assert.equal(trimmed.seq, 10);
  assert.equal(hasOlderRows(trimmed), true);

  // 裁剪后再次上滑 loadOlder，可以无遗漏拉回被回收的更早轮次。
  const beforeReloadRowId = trimmed.rows.window[0]!.rowId;
  await store.loadOlder(80);
  const reloaded = store.getState().snapshot!;
  assert.equal(reloaded.rows.window[0]?.rowId, beforeReloadRowId - 80);

  // 切走进入 keepWarm：大窗口进一步收缩至 keepWarm 目标预算。
  store.setViewDemand(false);
  const warmWindow = store.getState().snapshot!.rows.window;
  assert.ok(warmWindow.length <= KEEP_WARM_WINDOW_MAX_ROWS);
  assert.equal(warmWindow[0]?.kind, "turnHeader");
});

test("trimWindowHeadToBudget never splits a large running last turn", () => {
  const older = makeTurnRows("turn-old", 1, 100);
  const hugeRunning = makeTurnRows("turn-running", 101, 400, { state: "running" });
  const trimmed = trimWindowHeadToBudget([...older, ...hugeRunning], 180, 360);
  assert.ok(trimmed);
  assert.equal(trimmed.length, 400);
  assert.equal(trimmed[0]?.turnId, "turn-running");
  assert.equal(trimmed[0]?.kind, "turnHeader");

  // 整个窗口只剩这一个运行中超长轮时不再裁剪。
  assert.equal(trimWindowHeadToBudget(trimmed, 180, 360), null);
});

test("applyOlderRowsPage converges firstRowId when tail-window paging exhausts older history", () => {
  const placeholderFirst = makeTurnRows("turn-first", 1, 1);
  const tailRows = makeTurnRows("turn-tail", 1001, 5);
  const snapshot = makeSnapshot([...placeholderFirst, ...tailRows], tailRows, 1);

  // 服务端按尾窗预留 rowId 后返回最后一批更早行且 hasMore=false，firstRowId 收敛到窗口真实首行。
  const olderChunk = makeTurnRows("turn-old", 12, 3);
  const converged = applyOlderRowsPage(snapshot, olderChunk, false);
  assert.ok(converged);
  assert.equal(converged.rows.window[0]?.rowId, 12);
  assert.equal(converged.rows.firstRowId, 12);
  assert.equal(hasOlderRows(converged), false);

  // 空页 + hasMore=false 同样收敛 firstRowId，避免对预留空洞无限翻页。
  const emptyExhausted = applyOlderRowsPage(snapshot, [], false);
  assert.ok(emptyExhausted);
  assert.equal(emptyExhausted.rows.firstRowId, 1001);
  assert.equal(hasOlderRows(emptyExhausted), false);
});

test("L16: trimActiveWindowHead preserves trailing collapsed turns within hard cap while keepWarm stays compact", () => {
  // 复现 #46：2 轮历史（各 150 行）+ 当前 135 步运行轮（250 行）= 550 行，活跃态不得把前置轮裁光。
  const turn1 = makeTurnRows("turn-1", 1, 150);
  const turn2 = makeTurnRows("turn-2", 151, 150);
  const runningTurn3 = makeTurnRows("turn-3", 301, 250, { state: "running" });
  const threeTurns = [...turn1, ...turn2, ...runningTurn3];
  assert.equal(trimActiveWindowHead(threeTurns), null);

  // 追加增量时同样不把刚保留/补齐的前置轮裁掉，杜绝补齐与裁剪震荡。
  const snap = makeSnapshot(threeTurns, threeTurns, 2);
  assert.equal(
    trimSnapshotWindowOnAppend(snap, [{ op: "row.appended", row: runningTurn3.at(-1)! }], {
      hasViewDemand: true,
      hasOptimisticCommands: false,
    }),
    null,
  );

  // 切走进入 keepWarm（hasViewDemand=false）后仍可按 180 行上限紧凑裁剪。
  const warmTrimmed = trimSnapshotWindowOnAppend(
    snap,
    [{ op: "row.appended", row: runningTurn3.at(-1)! }],
    { hasViewDemand: false, hasOptimisticCommands: false },
  );
  assert.ok(warmTrimmed);
  assert.equal(warmTrimmed.rows.window[0]?.turnId, "turn-3");

  // 超过 960 行硬上限时仍按完整轮边界回收最旧轮次，且尽量保留末尾多轮、绝不截断尾轮。
  const big1 = makeTurnRows("big-1", 1, 450);
  const big2 = makeTurnRows("big-2", 451, 300);
  const big3 = makeTurnRows("big-3", 751, 350, { state: "running" });
  const overCap = trimActiveWindowHead([...big1, ...big2, ...big3]);
  assert.ok(overCap);
  assert.ok(overCap.length <= ACTIVE_WINDOW_TRIM_HARD_CAP_ROWS);
  assert.equal(overCap[0]?.turnId, "big-2");
  assert.equal(overCap[0]?.kind, "turnHeader");
  assert.equal(overCap.length, 650);
});
