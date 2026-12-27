import { readyActorRuntimeFactory } from "./workflow-actor-runtime.fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  createRootTraceContext,
  createSessionId,
  type DynamicWorkflowRunPort,
  type MessageWithParts,
  type WorkflowSubmitPort,
} from "@lcode/contracts";
import type { AgentRuntime, ExecuteTurnOptions, TurnResult } from "@lcode/core";
import {
  createToolExecutor,
  createToolRegistry,
  PermissionService,
  registerBuiltInTools,
} from "@lcode/core";
import {
  InMemoryJournalStore,
  type InstanceRef,
  type RunEvent,
  type WorkflowReportSink,
} from "@lcode/dynamic-workflow";
import { createAgentRuntimeWorkflowDriver } from "./workflow-driver.js";
import { toProgressPayload } from "./dynamic-workflow-run-launch.js";
import { replayRunProgress } from "./dynamic-workflow-run-replay.js";
import { defer } from "./workflow-driver-helpers.js";
import { createWorkflowEscalationRegistry } from "./workflow-escalation-registry.js";
import type {
  AgentRuntimeWorkflowDriverDeps,
  ActorRuntimeFactory,
} from "./workflow-driver-types.js";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const instance: InstanceRef = { siteId: "ask#1", ordinal: 1 };

function resolvedTurn(response = "done"): TurnResult {
  return {
    response,
    events: [],
    usage: { totalTokens: 7, modelRequestCount: 1 },
  } as unknown as TurnResult;
}

async function fixture(input: {
  runtimeFactory: ActorRuntimeFactory;
  transcript?: AgentRuntimeWorkflowDriverDeps["actorTranscriptStore"];
  onTurnEnded?: WorkflowReportSink["askTurnEnded"];
}) {
  const order: string[] = [];
  const residency: Promise<unknown>[] = [];
  const journal = new InMemoryJournalStore();
  const emitted: RunEvent[] = [];
  const escalationRegistry = createWorkflowEscalationRegistry();
  const runId = "turn-cleanup-order";
  journal.createRun({ runId, status: "running", caps: { maxConcurrency: 1 }, spentTokens: 0 });
  journal.putNode({
    runId,
    ...instance,
    kind: "ask",
    inputHash: "fixture",
    status: "running",
  });
  const putNode = journal.putNode.bind(journal);
  journal.putNode = (record) => {
    if (record.messageBoundary !== undefined) order.push("marker");
    putNode(record);
  };
  const sink: WorkflowReportSink = {
    askProgress: () => {
      order.push("progress");
    },
    askStats: () => {
      order.push("stats");
    },
    askSubmitAttempted: (current, result) => {
      order.push("submit");
      const recorded = journal.getNode(runId, current.siteId, current.ordinal);
      assert.ok(recorded);
      journal.putNode({ ...recorded, status: "completed", result });
      driver.respondToSubmit(current, { kind: "accept" });
    },
    askTurnEnded: (current, text) => {
      order.push("ended");
      input.onTurnEnded?.(current, text);
    },
    askFailed: (_current, error) => assert.fail(error.message),
    askActivity: () => {},
    askWaiting: () => {},
    askExecuting: () => {},
    askMutating: () => {},
    stopRun: () => {},
    runStalled: () => {},
    concurrencyChanged: () => {},
  };
  const driver = createAgentRuntimeWorkflowDriver({
    runId,
    journal,
    escalationRegistry,
    emit: (event: RunEvent) => emitted.push(event),
    runtimeFactory: input.runtimeFactory,
    ...(input.transcript === undefined ? {} : { actorTranscriptStore: input.transcript }),
    registerResidencyBlockingWork: (work: Promise<unknown>) => {
      residency.push(work);
    },
  } as unknown as AgentRuntimeWorkflowDriverDeps)(sink);
  const session = await driver.createActorSession({ siteId: "actor#1", ordinal: 1 }, {});
  return { driver, journal, emitted, order, residency, runId, session, escalationRegistry };
}

async function startQuestionRun(t: test.TestContext) {
  const turn = defer<TurnResult>();
  let ports!: Parameters<ActorRuntimeFactory>[0];
  const h = await fixture({
    runtimeFactory: readyActorRuntimeFactory((input) => {
      ports = input;
      return {
        executeTurn: () => turn.promise,
        closeBrowserSession: async () => {},
      } as unknown as AgentRuntime;
    }),
  });
  t.after(async () => {
    h.driver.cancelAsk(instance);
    turn.resolve(resolvedTurn());
    h.driver.dispose?.();
    await Promise.all(h.residency);
  });
  h.driver.startAsk(h.session, instance, { instructions: "ask then submit", typed: true });
  return { ...h, ports };
}

test("plan mode lets a workflow actor ask, receive one parent answer and submit", async (t) => {
  const h = await startQuestionRun(t);
  const parked = defer<void>();
  t.after(h.escalationRegistry.subscribe(h.runId, () => parked.resolve()));
  const plan = { mode: "plan" as const, emitEvent: async () => {} };
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeSubmitResult: true, includeEscalate: true });
  const actor = createToolExecutor({
    ...plan,
    registry,
    permissionService: new PermissionService(),
    sessionId: createSessionId(h.session.id),
    workflowEscalatePort: h.ports.escalatePort,
    workflowSubmitPort: h.ports.submitPort,
  });
  const parentRegistry = createToolRegistry();
  registerBuiltInTools(parentRegistry);
  const parent = createToolExecutor({
    ...plan,
    registry: parentRegistry,
    permissionService: new PermissionService(),
    sessionId: createSessionId(),
    dynamicWorkflowRunPort: {
      resolveQuestion: async (id, answer) => h.escalationRegistry.resolve(id, answer),
    } as DynamicWorkflowRunPort,
  });
  const options = ["JSON", "CSV"];
  const pending = actor.execute({
    id: "ask",
    name: "escalate",
    input: { question: "Format?", options },
  });
  await Promise.race([parked.promise, pending]);
  const [question] = h.escalationRegistry.pendingFor(h.runId);
  assert.ok(question, "actor question must reach the workflow");
  assert.deepEqual(question.options, options);
  const raised = h.journal
    .listEvents(h.runId)
    .find(({ event }) => event.type === "escalation-raised");
  assert.ok(raised?.event.type === "escalation-raised");
  const live = toProgressPayload({ runId: h.runId, ...raised, occurredAt: raised.timeCreated });
  const replay = replayRunProgress(
    { runId: h.runId, status: "running" } as Parameters<typeof replayRunProgress>[0],
    h.journal,
    1,
  );
  assert.deepEqual(live.payload.options, question.options);
  assert.deepEqual(
    replay.find((entry) => entry.sequence === raised.sequence),
    live,
  );
  const answer = (id: string) =>
    parent.execute({
      id,
      name: "ResolveWorkflowQuestion",
      input: { question_id: question.qid, answer: "JSON" },
    });
  assert.equal((await answer("first")).success, true);
  assert.equal((await answer("repeated")).success, false);
  const reply = await pending;
  assert.equal(reply.modelContent, "JSON");
  assert.equal(reply.turnControl, undefined);
  const result = await actor.execute({
    id: "submit",
    name: "submit_result",
    input: { result: reply.modelContent },
  });
  assert.equal(result.turnControl?.reason, "subagent_terminal");
  assert.equal(h.journal.getNode(h.runId, instance.siteId, instance.ordinal)?.result, "JSON");
});

test("restarting the same run rejects a stale escalation without answering its replacement", async (t) => {
  async function startRun() {
    const h = await startQuestionRun(t);
    const ask = () => {
      const response = h.ports.escalatePort.escalate({
        question: "Which format?",
        toolCallId: "call",
        trace: createRootTraceContext({ sessionId: createSessionId(h.session.id) }),
      });
      const qid = h.escalationRegistry.pendingFor(h.runId)[0]!.qid;
      return { qid, response };
    };
    return { ...h, ask };
  }
  const original = await startRun();
  const first = original.ask();
  original.driver.cancelAsk(instance);
  await assert.rejects(first.response, /cancel/i);

  const restored = await startRun();
  const current = restored.ask();
  // 即使下方断言失败，清理时取消悬停调用也不应造成未处理的 Promise 拒绝。
  void current.response.catch(() => {});
  const stale = restored.escalationRegistry.resolve(first.qid, "old answer");
  assert.equal(stale.ok ? "accepted" : stale.reason, "unknown_question");
  assert.deepEqual(
    restored.escalationRegistry.pendingFor(restored.runId).map((entry) => entry.qid),
    [current.qid],
  );
  assert.deepEqual(restored.escalationRegistry.resolve(current.qid, "current answer"), {
    ok: true,
    qid: current.qid,
  });
  assert.deepEqual(await current.response, {
    kind: "answered",
    qid: current.qid,
    answer: "current answer",
  });
  const repeated = restored.escalationRegistry.resolve(current.qid, "duplicate");
  assert.equal(repeated.ok ? "accepted" : repeated.reason, "already_resolved");
  const withdrawn = restored.ask();
  restored.driver.cancelAsk(instance);
  await assert.rejects(withdrawn.response, /cancel/i);
  const late = restored.escalationRegistry.resolve(withdrawn.qid, "late");
  assert.equal(late.ok ? "accepted" : late.reason, "run_not_in_flight");
  restored.driver.cancelAsk(instance);
  const expected = { type: "escalation-withdrawn", qid: withdrawn.qid };
  assert.deepEqual(
    restored.emitted.filter((event) => event.type === expected.type),
    [expected],
  );
  const replay = replayRunProgress(
    { runId: restored.runId, status: "running" } as Parameters<typeof replayRunProgress>[0],
    restored.journal,
    1,
  );
  assert.deepEqual(
    replay.filter(({ eventType }) => eventType === expected.type).map(({ payload }) => payload),
    [{ qid: withdrawn.qid }],
  );
});

test("a failed withdrawal journal write cannot leave sibling questions parked", async (t) => {
  const h = await startQuestionRun(t);
  const rejected = ["a", "b"].map((toolCallId) =>
    assert.rejects(
      h.ports.escalatePort.escalate({
        question: "Cancel?",
        toolCallId,
        trace: createRootTraceContext({ sessionId: createSessionId(h.session.id) }),
      }),
      /cancel/i,
    ),
  );
  const second = h.escalationRegistry.pendingFor(h.runId)[1]!;
  const append = h.journal.appendEvent.bind(h.journal);
  h.journal.appendEvent = () => {
    h.journal.appendEvent = append;
    throw new Error("unavailable");
  };
  h.driver.cancelAsk(instance);
  await Promise.all(rejected);
  assert.deepEqual(h.escalationRegistry.pendingFor(h.runId), []);
  assert.deepEqual(h.emitted.at(-1), { type: "escalation-withdrawn", qid: second.qid });
});

test("a late tool call cannot park another question after cancellation or acceptance", async (t) => {
  for (const end of ["cancel", "accept"]) {
    const h = await startQuestionRun(t);
    if (end === "cancel") h.driver.cancelAsk(instance);
    else h.driver.respondToSubmit(instance, { kind: "accept" });
    const pending = h.ports.escalatePort.escalate({
      question: "Late?",
      toolCallId: "late",
      trace: createRootTraceContext({ sessionId: createSessionId(h.session.id) }),
    });
    assert.deepEqual(h.escalationRegistry.pendingFor(h.runId), []);
    const result = await pending;
    assert.equal(result.kind === "refused" && result.reason, "no_active_ask");
  }
});

test("accepted turn cleanup waits for transcript handlers and runtime lease release", async () => {
  const turn = defer<TurnResult>();
  const transcript = defer<MessageWithParts[]>();
  const release = defer<void>();
  let submit!: WorkflowSubmitPort;
  let closed = 0;
  const h = await fixture({
    runtimeFactory: readyActorRuntimeFactory(({ submitPort }) => {
      submit = submitPort;
      return {
        executeTurn: () => turn.promise,
        closeBrowserSession: async () => {
          closed++;
          h.order.push("close");
          await release.promise;
          h.order.push("lease-released");
        },
      } as unknown as AgentRuntime;
    }),
    transcript: {
      messages: () => {
        h.order.push("count");
        return transcript.promise;
      },
      saveMessage: async () => {},
      savePart: async () => {},
    },
  });
  try {
    h.driver.startAsk(h.session, instance, { instructions: "submit the result", typed: true });
    await tick();
    assert.deepEqual(
      await submit.respond({
        result: { done: true },
        toolCallId: "submit",
        trace: createRootTraceContext({ sessionId: createSessionId(h.session.id) }),
      }),
      { accept: true },
    );
    h.driver.dispose?.();
    assert.equal(h.residency.length, 1);
    let disposed = false;
    void h.residency[0]!.then(() => {
      disposed = true;
    });
    await tick();
    assert.equal(closed, 0, "accept is not the end of the submit handler's turn");

    turn.resolve(resolvedTurn());
    await tick();
    assert.deepEqual(h.order, ["submit", "progress", "stats", "count"]);
    assert.equal(closed, 0, "the transcript handler is part of the same turn tail");
    assert.equal(disposed, false);

    transcript.resolve([]);
    await tick();
    assert.deepEqual(h.order, ["submit", "progress", "stats", "count", "marker", "close"]);
    assert.equal(disposed, false, "runtime close still owns the release work");
    assert.deepEqual(h.journal.getNode(h.runId, instance.siteId, instance.ordinal)?.result, {
      done: true,
    });
    assert.equal(h.journal.getNode(h.runId, instance.siteId, instance.ordinal)?.messageBoundary, 0);

    release.resolve();
    await h.residency[0];
    assert.equal(disposed, true);
    assert.equal(h.order.at(-1), "lease-released");
    h.driver.dispose?.();
    await tick();
    assert.equal(closed, 1);
  } finally {
    turn.resolve(resolvedTurn());
    transcript.resolve([]);
    release.resolve();
    h.driver.dispose?.();
    await Promise.all(h.residency);
  }
});

test("a successor waits for the accepted predecessor to journal its own boundary", async () => {
  const turns = [defer<TurnResult>(), defer<TurnResult>()];
  const transcript = defer<MessageWithParts[]>();
  let started = 0;
  let reads = 0;
  const h = await fixture({
    runtimeFactory: readyActorRuntimeFactory(
      () =>
        ({
          executeTurn: () => turns[started++]!.promise,
          closeBrowserSession: async () => {},
        }) as unknown as AgentRuntime,
    ),
    transcript: {
      messages: () => {
        reads++;
        return reads === 1 ? transcript.promise : Promise.resolve([]);
      },
      saveMessage: async () => {},
      savePart: async () => {},
    },
  });
  try {
    h.driver.startAsk(h.session, instance, { instructions: "first", typed: true });
    await tick();
    h.journal.putNode({
      ...h.journal.getNode(h.runId, instance.siteId, instance.ordinal)!,
      status: "completed",
    });
    h.driver.respondToSubmit(instance, { kind: "accept" });
    turns[0]!.resolve(resolvedTurn());
    await tick();
    assert.equal(reads, 1);
    const next: InstanceRef = { siteId: "ask#2", ordinal: 1 };
    h.driver.startAsk(h.session, next, { instructions: "next", typed: false });
    await tick();
    assert.equal(started, 1, "executeTurn alone resolving must not release the actor runtime");

    transcript.resolve([]);
    await tick();
    assert.equal(started, 2);
    assert.equal(h.journal.getNode(h.runId, instance.siteId, instance.ordinal)?.messageBoundary, 0);
    assert.equal(h.order.includes("ended"), false, "the stale handler must not settle the new ask");

    turns[1]!.resolve(resolvedTurn());
    await tick();
    assert.deepEqual(h.order, ["progress", "stats", "marker", "progress", "stats", "ended"]);
  } finally {
    transcript.resolve([]);
    for (const turn of turns) turn.resolve(resolvedTurn());
    h.driver.dispose?.();
    await Promise.all(h.residency);
  }
});

test("a nudge uses the same runtime only after progress and stats finish the old turn", async () => {
  const turns = [defer<TurnResult>(), defer<TurnResult>()];
  const options: ExecuteTurnOptions[] = [];
  const h = await fixture({
    runtimeFactory: readyActorRuntimeFactory(
      () =>
        ({
          executeTurn: (_input: string, _attachments: unknown, turnOptions: ExecuteTurnOptions) => {
            options.push(turnOptions);
            return turns[options.length - 1]!.promise;
          },
          closeBrowserSession: async () => {},
        }) as unknown as AgentRuntime,
    ),
    onTurnEnded: (current) => {
      h.driver.respondToSubmit(current, { kind: "nudge" });
      assert.equal(options.length, 1, "a synchronous nudge must not overlap its old handler");
    },
  });
  try {
    h.driver.startAsk(h.session, instance, { instructions: "first", typed: true });
    await tick();
    turns[0]!.resolve(resolvedTurn("not submitted"));
    await tick();
    assert.deepEqual(h.order, ["progress", "stats", "ended"]);
    assert.equal(options.length, 2);
    assert.equal(options[0]?.epilogueStart, "first".length);
    assert.equal(options[1]?.epilogueStart, 0);
    assert.notEqual(options[0]?.queryId, options[1]?.queryId);

    h.driver.respondToSubmit(instance, { kind: "accept" });
    turns[1]!.resolve(resolvedTurn());
    await tick();
    assert.deepEqual(h.order, ["progress", "stats", "ended", "progress", "stats"]);
  } finally {
    h.driver.cancelAsk(instance);
    for (const turn of turns) turn.resolve(resolvedTurn());
    h.driver.dispose?.();
    await Promise.all(h.residency);
  }
});
