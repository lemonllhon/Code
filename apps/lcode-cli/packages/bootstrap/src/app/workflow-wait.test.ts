import assert from "node:assert/strict";
import test from "node:test";
import { createWorkflowEscalationRegistry } from "./workflow-escalation-registry.js";
import { waitForWorkflowOutcome } from "./workflow-wait.js";

const first = { runId: "one", actor: "reviewer", qid: "q1", question: "Which branch?", askedAt: 1 };

test("only orchestration waits wake for a pending escalation on the same run", async () => {
  const escalations = createWorkflowEscalationRegistry();
  const finished = Promise.withResolvers<void>();
  const wait = (returnOnQuestion: boolean) =>
    waitForWorkflowOutcome("one", finished.promise, escalations, { returnOnQuestion });
  const ordinary = wait(false);
  let foregroundReturned = false;
  let ordinaryReturned = false;
  void ordinary.then(() => {
    ordinaryReturned = true;
  });
  const foreground = wait(true).then(() => {
    foregroundReturned = true;
  });
  escalations.park({ ...first, qid: "other", runId: "two" }, () => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(foregroundReturned, false);
  escalations.park(first, () => {});
  await foreground;
  await wait(true);
  assert.equal(ordinaryReturned, false);
  const { runId, ...pending } = first;
  assert.deepEqual(escalations.pendingFor(runId), [pending]);
  escalations.resolve("q1", "main");
  const resumed = wait(true);
  finished.resolve();
  await Promise.all([resumed, ordinary]);
  assert.deepEqual(escalations.pendingFor("one"), []);
});

test("withdrawn escalations do not end the wait and cancellation never answers a question", async () => {
  const escalations = createWorkflowEscalationRegistry();
  const controller = new AbortController();
  const finished = Promise.withResolvers<void>();
  let returned = false;
  const waiting = waitForWorkflowOutcome("one", finished.promise, escalations, {
    signal: controller.signal,
    returnOnQuestion: true,
  }).then(() => {
    returned = true;
  });
  escalations.park(first, () => assert.fail("must not answer"));
  escalations.withdraw(first.qid);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(returned, false);
  controller.abort();
  await waiting;
  finished.resolve();
});
