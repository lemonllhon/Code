import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import {
  applyConversationDeltas,
  backgroundWorkSummarySchema,
  sessionSummarySchema,
  sessionsIndexDeltaSchema,
  sessionsIndexSnapshotSchema,
  type ConversationSnapshot,
  type WorkflowRunState,
} from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";
import { SessionsIndexProjection } from "./sessions-index-projection.js";

const meta = { createdAt: 1, lastActivityAt: 2 };
const task = { taskId: "agent", taskKind: "subagent", lifecycleId: "life" };

function event(seq: number, type: SessionEvent["type"], payload: unknown): SessionEvent {
  return {
    id: `event-${seq}` as SessionEvent["id"],
    sessionId: "session" as SessionEvent["sessionId"],
    turnId: (seq < 6 ? "parent" : "summary") as SessionEvent["turnId"],
    timestamp: new Date(seq * 100),
    traceId: "trace" as SessionEvent["traceId"],
    sequenceNumber: seq,
    type,
    payload,
  };
}

function summarize(snapshot: ConversationSnapshot) {
  const index = new SessionsIndexProjection("workspace", "epoch");
  index.upsertFromConversation(snapshot, meta);
  return sessionsIndexSnapshotSchema.parse(index.getSnapshot()).sessions[0]!;
}

for (const status of ["completed", "failed", "cancelled"]) {
  test(`父轮成功后等待 ${status} 子任务交接，增量与冷恢复一致`, () => {
    const projection = new ProductProjection("session", "epoch");
    let desktop = projection.getSnapshot();
    const index = new SessionsIndexProjection("workspace", "epoch");
    const facts = [
      event(1, SessionEventType.TurnStarted, { turnNumber: 1, input: "task" }),
      event(2, SessionEventType.BackgroundTaskStarted, { ...task, status: "running" }),
      event(3, SessionEventType.TurnComplete, { resultType: "success" }),
      event(4, SessionEventType.BackgroundTaskCompleted, { ...task, status, resultEnqueued: true }),
      event(5, SessionEventType.BackgroundTaskResultConsumed, {
        workId: task.taskId,
        lifecycleId: task.lifecycleId,
        messageId: "msg-result",
        sourceCommandId: "result",
        delivery: "continuation",
      }),
      event(6, SessionEventType.TurnStarted, {
        turnNumber: 2,
        input: "result",
        messageId: "msg-result",
        inputSource: "background_task",
        inputVisibility: "model-only",
      }),
      event(7, SessionEventType.TurnComplete, { resultType: "success" }),
    ];
    const successful = [];
    for (const fact of facts) {
      desktop = applyConversationDeltas(desktop, projection.applyEvent(fact));
      if (fact.sequenceNumber === 4)
        assert.equal(
          backgroundWorkSummarySchema.parse(desktop.backgroundWorks[0]).resultEnqueued,
          true,
        );
      for (const change of index.upsertFromConversation(desktop, meta)) {
        const delta = sessionsIndexDeltaSchema.parse(change);
        assert.ok(delta.op === "session.upserted");
        assert.deepEqual(delta.session, summarize(projection.getSnapshot()));
      }
      const summary = index.getSnapshot().sessions[0]!;
      const replay = new ProductProjection("session", "epoch");
      replay.beginHydrationReplay();
      for (const item of facts.slice(0, fact.sequenceNumber)) replay.applyEvent(item);
      replay.completeHydrationReplay();
      assert.deepEqual(summarize(replay.getSnapshot()), summary);
      assert.equal(summary.completionPending, fact.sequenceNumber >= 2 && fact.sequenceNumber <= 5);
      if (summary.phase === "completedSuccess" && !summary.completionPending)
        successful.push(fact.sequenceNumber);
    }
    assert.deepEqual(successful, [7]);
  });
}

test("常驻预览不阻塞，最后一个并行结果离场必须独立发帧，重复帧幂等", () => {
  const index = new SessionsIndexProjection("workspace", "epoch");
  const state = new ProductProjection("session", "epoch").getSnapshot();
  const base = { title: "job", startedAt: 1, anchorRowId: null };
  const preview = { ...base, workId: "preview", kind: "bash", status: "running" } as const;
  const agent = { ...base, workId: "agent", kind: "subagent", status: "resultPending" } as const;
  const flow = { ...base, workId: "flow", kind: "workflow", status: "resultPending" } as const;
  const update = (...backgroundWorks: ConversationSnapshot["backgroundWorks"]) =>
    index.upsertFromConversation(
      { ...state, backgroundWorks: [preview, ...backgroundWorks] },
      meta,
    );
  assert.equal(update(agent, flow).length, 1);
  assert.equal(update(flow).length, 0);
  assert.equal(index.getSnapshot().sessions[0]?.completionPending, true);
  assert.equal(update().length, 1);
  const summary = index.getSnapshot().sessions[0]!;
  assert.equal(summary.hasBackgroundWork, true);
  assert.equal(summary.completionPending, false);
  assert.equal(update().length, 0);
  const legacy = { ...summary };
  delete legacy.completionPending;
  assert.deepEqual(sessionSummarySchema.parse(legacy), legacy);
  assert.equal(
    sessionSummarySchema.safeParse({ ...legacy, completionPending: "false" }).success,
    false,
  );
});

test("恢复过程的临时 draft 不能解除已确认的等待状态", () => {
  const state = new ProductProjection("session", "epoch").getSnapshot();
  const index = new SessionsIndexProjection("workspace", "epoch");
  const previous = summarize({
    ...state,
    control: { ...state.control, phase: "completedSuccess", sessionEnded: true },
  });
  index.seed({ ...previous, completionPending: true });
  assert.deepEqual(index.upsertFromConversation(state, meta), []);
  assert.equal(index.getSnapshot().sessions[0]?.completionPending, true);
});

test("仅活跃工作流阻塞，已接管或未投递的任务和旧失败记录不阻塞", () => {
  const projection = new ProductProjection("session", "epoch");
  for (const [i, terminal] of [
    { status: "failed" },
    { status: "cancelled" },
    { status: "lost" },
    { status: "failed", resultEnqueued: "true" },
    { status: "completed", resultEnqueued: false },
  ].entries()) {
    projection.applyEvent(
      event(i + 1, SessionEventType.BackgroundTaskCompleted, {
        ...task,
        taskId: `task-${i}`,
        lifecycleId: `life-${i}`,
        ...terminal,
      }),
    );
  }
  const run: WorkflowRunState = {
    runId: "run",
    status: "pending",
    actors: [],
    nodes: [],
    usage: { nodesUsed: 0, spentTokens: 0 },
    lastEventSequence: 0,
  };
  for (const status of ["pending", "running", "completed", "errored", "stopped"] as const) {
    const snapshot = projection.getSnapshot();
    const summary = summarize({
      ...snapshot,
      workflowRuns: { revision: 1, runs: [{ ...run, status }] },
    });
    assert.equal(summary.completionPending, status === "pending" || status === "running");
  }
});
