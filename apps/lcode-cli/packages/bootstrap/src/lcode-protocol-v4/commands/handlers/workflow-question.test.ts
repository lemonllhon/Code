import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createNodeFileSystemAdapter } from "@lcode/adapters";
import { createRootTraceContext, type WorkflowEscalateOutcome } from "@lcode/contracts";
import type { AgentRuntime } from "@lcode/core";
import { InMemoryJournalStore } from "@lcode/dynamic-workflow";
import { createAppWorkflowRunFacade } from "../../../app/app-workflow-run-facade.js";
import { createDynamicWorkflowRunService } from "../../../app/dynamic-workflow-run-service.js";
import { ConversationV4Gateway } from "../../v4-gateway.js";
import { V4CommandExecutor } from "../executor.js";
import type { V4CommandCoreHost } from "../types.js";

function fixture(t: TestContext) {
  const answers: WorkflowEscalateOutcome[] = [];
  const trace = createRootTraceContext();
  const owner = { active: true };
  const service = (parentSessionId: string) => {
    const journal = new InMemoryJournalStore();
    const port = createDynamicWorkflowRunService({
      parentSessionId,
      journal,
      executionOwner: {
        journal,
        generation: 1,
        assertOwned() {
          if (!owner.active) throw new Error("owner lease lost");
        },
        reconcileInterrupted: () => false,
        release: () => {},
      },
      executionPort: {} as never,
      fileSystemPort: createNodeFileSystemAdapter(),
      createActorRuntime: ({ escalatePort }) =>
        ({
          getSessionModelSelection: () => ({ providerId: "fixture", modelId: "local" }),
          ensureSessionPersistedForExternalActivity: async () => {},
          executeTurn: async () => {
            const outcome = await escalatePort.escalate({
              question: "Which format?",
              toolCallId: "question",
              trace,
            });
            answers.push(outcome);
            return {
              response: "done",
              events: [],
              usage: { totalTokens: 7, modelRequestCount: 1 },
            };
          },
          closeBrowserSession: async () => {},
        }) as unknown as AgentRuntime,
    });
    t.after(() => port.close());
    return port;
  };
  const parent = service("parent");
  const other = service("other");
  const executor = new V4CommandExecutor({
    getRecord(sessionId: string) {
      const port = sessionId === "parent" ? parent : sessionId === "other" ? other : undefined;
      const facade = createAppWorkflowRunFacade({
        dynamicWorkflowRunPort: port,
        getRuntime: () => assert.fail("Answering must not start another turn"),
        prepareUserExecutionBoundary: () => assert.fail("Answering must use the parked actor"),
        traceContext: trace,
      });
      return { app: { sessionId, ...facade } };
    },
  } as unknown as V4CommandCoreHost);
  async function ask() {
    const { runId } = await parent.submit({
      parentSessionId: "parent",
      scriptText: 'const reviewer = agent("reviewer"); return await reviewer.ask("Review");',
      cwd: process.cwd(),
      trace,
    });
    const snapshot = await parent.waitForTask(runId, { returnOnQuestion: true });
    const qid = snapshot?.pendingQuestions?.[0]?.qid;
    assert.ok(qid, JSON.stringify(snapshot));
    return { runId, qid };
  }
  const send = (payload: { runId: string; qid: string; answer: string }, sessionId = "parent") =>
    executor.execute({
      commandId: "answer",
      clientId: "ui",
      sessionId,
      issuedAt: 1,
      type: "resolveWorkflowQuestion",
      payload,
    });
  return { ask, send, parent, answers, executor, owner };
}

const rejected = (reason: string) => ({
  reasonCode: `fault.command.workflowQuestionRejected.${reason}`,
});

test("V4 answers only the original parent and live run, with one winner against the model", async (t) => {
  const { ask, send, parent, answers } = fixture(t);
  const first = await ask();
  const second = await ask();
  const payload = { ...first, answer: " JSON\n" };
  await assert.rejects(send(payload, "legacy"), {
    reasonCode: "fault.command.capabilityUnsupported",
  });
  await assert.rejects(send(payload, "other"), rejected("unknown_question"));
  await assert.rejects(send({ ...payload, runId: second.runId }), rejected("unknown_question"));
  await assert.rejects(send({ ...payload, qid: "stale" }), rejected("unknown_question"));
  assert.deepEqual(answers, []);

  const ui = send(payload);
  const late = await parent.resolveQuestion!(first.qid, "late");
  assert.ok(!late.ok && late.reason === "already_resolved");
  assert.equal(await ui, undefined);
  const model = parent.resolveQuestion!(second.qid, "XML");
  await assert.rejects(send({ ...second, answer: "late" }), rejected("already_resolved"));
  assert.ok((await model).ok);
  for (const { runId } of [first, second]) {
    const snapshot = await parent.waitForTask(runId);
    assert.equal(snapshot?.runStatus, "completed");
    assert.equal(snapshot.pendingQuestions?.length ?? 0, 0);
  }
  assert.deepEqual(answers, [
    { kind: "answered", qid: first.qid, answer: payload.answer },
    { kind: "answered", qid: second.qid, answer: "XML" },
  ]);
  await assert.rejects(send(payload), rejected("already_resolved"));
  await assert.rejects(send({ ...payload, runId: second.runId }), rejected("unknown_question"));
});

test("a cancelled actor cannot accept a late user answer", async (t) => {
  const { ask, send, parent, answers } = fixture(t);
  const question = await ask();
  assert.ok(await parent.cancel!(question.runId));
  await assert.rejects(send({ ...question, answer: "late" }), rejected("run_not_in_flight"));
  assert.deepEqual(answers, []);
});

test("a host without the active owner lease cannot settle either answer path", async (t) => {
  const { ask, send, parent, answers, owner } = fixture(t);
  const question = await ask();
  owner.active = false;
  await assert.rejects(send({ ...question, answer: "user" }), /owner lease lost/);
  await assert.rejects(parent.resolveQuestion!(question.qid, "model"), /owner lease lost/);
  assert.deepEqual(answers, []);
});

test("V4 retries share the final answer ACK and cannot replay a rejected answer", async (t) => {
  const { ask, executor, answers, parent } = fixture(t);
  const gateway = new ConversationV4Gateway({
    sessionExists: (id) => id === "parent",
    executeCommand: (envelope) => executor.execute(envelope),
    emitWireFrame: () => {},
  });
  t.after(() => gateway.dispose());
  const question = await ask();
  const answer = "literal reply";
  const command = (commandId: string) =>
    gateway.handleCommand({
      sessionId: "parent",
      issuedAt: 1,
      clientId: "ui",
      commandId,
      type: "resolveWorkflowQuestion",
      payload: { ...question, answer },
    });
  const [accepted, retry] = await Promise.all([command("answer"), command("answer")]);
  assert.equal(accepted.status, "accepted");
  assert.equal(retry.status, "duplicate");
  assert.equal(retry.reasonCode, undefined);
  const stale = await command("late-answer");
  assert.equal(stale.status, "failed");
  assert.equal(stale.reasonCode, rejected("already_resolved").reasonCode);
  assert.equal(JSON.stringify(stale).includes(answer), false);
  assert.deepEqual(await command("late-answer"), stale);
  assert.equal((await parent.waitForTask(question.runId))?.runStatus, "completed");
  assert.deepEqual(answers, [{ kind: "answered", qid: question.qid, answer }]);
});
