import assert from "node:assert/strict";
import test from "node:test";
import { reduceWorkflowRunsState } from "./workflow-runs-reducer.js";
import { workflowRunPendingQuestionSchema, workflowRunsStateSchema } from "./workflow-runs.js";

const question = { qid: "q1", question: "Format?", context: "Export" };
const raise = (options?: unknown) => ({
  runId: "r1",
  sequence: 1,
  eventType: "escalation-raised",
  payload: options === undefined ? question : { ...question, options },
});

test("workflow choices match across live delivery, snapshot recovery and resolution", () => {
  const options = ["JSON", "CSV"];
  const raised = raise(options);
  const live = reduceWorkflowRunsState(undefined, raised);
  assert.ok(live);
  assert.deepEqual(live.runs[0]?.pendingQuestions, [{ ...question, options }]);
  const restored = workflowRunsStateSchema.parse(JSON.parse(JSON.stringify(live)));
  assert.deepEqual(restored, live);
  assert.equal(reduceWorkflowRunsState(restored, raised), null);
  const resolved = {
    runId: "r1",
    sequence: 2,
    eventType: "escalation-resolved",
    payload: { qid: "q1", answer: "CSV" },
  };
  const next = reduceWorkflowRunsState(live, resolved);
  assert.ok(next);
  assert.equal(next.runs[0]?.pendingQuestions, undefined);
  assert.deepEqual(reduceWorkflowRunsState(restored, resolved), next);
});

test("withdrawing one actor's question leaves concurrent questions live across replay", () => {
  const first = reduceWorkflowRunsState(undefined, raise());
  assert.ok(first);
  const other = { qid: "q2", question: "Destination?" };
  const both = reduceWorkflowRunsState(first, { ...raise(), sequence: 2, payload: other });
  assert.ok(both);
  const restored = workflowRunsStateSchema.parse(JSON.parse(JSON.stringify(both)));
  const withdrawn = {
    runId: "r1",
    sequence: 3,
    eventType: "escalation-withdrawn",
    payload: { qid: "q1" },
  };
  const next = reduceWorkflowRunsState(both, withdrawn);
  assert.ok(next);
  assert.deepEqual(next.runs[0]?.pendingQuestions, [other]);
  assert.deepEqual(reduceWorkflowRunsState(restored, withdrawn), next);
  assert.equal(reduceWorkflowRunsState(next, withdrawn), null);
  const last = reduceWorkflowRunsState(next, { ...withdrawn, sequence: 4, payload: { qid: "q2" } });
  assert.ok(last);
  assert.equal(last.runs[0]?.pendingQuestions, undefined);
});

test("old questions and malformed suggestions retain the free-text question", () => {
  const old = reduceWorkflowRunsState(undefined, raise());
  assert.deepEqual(workflowRunsStateSchema.parse(old).runs[0]?.pendingQuestions, [question]);
  for (const options of [
    [],
    ["A"],
    ["A", 1],
    ["A", " "],
    ["A", " A "],
    ["A", "X".repeat(201)],
    Array.from("ABCDEFG"),
  ]) {
    assert.equal(
      workflowRunPendingQuestionSchema.safeParse({ ...question, options }).success,
      false,
    );
    assert.deepEqual(reduceWorkflowRunsState(undefined, raise(options)), old);
  }
});
