import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionResult } from "../deps.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { nextTodoReview, planTodoReminder, prepareTurnTodoReminder } from "./turn-todo-review.js";
import type { AgentRuntimeInternal } from "../internal.js";

const work = { toolName: "Git", success: true, output: {} };
function write(status?: "in_progress" | "pending" | "completed", success = true) {
  const todos = status ? [{ content: "Check references", priority: "medium", status }] : [];
  return {
    toolName: "TodoWrite",
    success,
    output: {
      oldTodos: [],
      todos,
      summary: {
        total: todos.length,
        completed: Number(status === "completed"),
        pending: Number(status === "pending"),
        inProgress: Number(status === "in_progress"),
      },
    },
  };
}

type Result = Pick<ToolExecutionResult, "toolName" | "success" | "output">;
const review = (...results: Result[]) => nextTodoReview(undefined, results);
const tools = [{ name: "TodoWrite" }];
const state = (todoReview: RegularTurnLoopState["todoReview"]) => ({ todoReview });

test("a batch uses the last successful checklist, including a clear, in declaration order", () => {
  const pending = review(write("pending"));
  assert.equal(planTodoReminder(state(pending), tools, false)?.kind, "periodic");
  assert.equal(review(work)?.progress, undefined);
  const active = nextTodoReview(pending, [work, write("completed", false)]);
  const plan = planTodoReminder(state(active), tools, false);
  assert.equal(plan?.kind, "review");
  assert.match(plan.content, /0\/1/);
  assert.equal(review(work, write("pending"), work)?.progress, active?.progress);
  assert.equal(nextTodoReview(active, [write("completed"), work])?.progress, undefined);
  assert.equal(nextTodoReview(active, [work, write()])?.progress, undefined);
  assert.equal(review(write("in_progress"), work, write("completed"))?.progress, undefined);
  assert.equal(review(write("pending", false), work)?.progress, undefined);
});

const catalog = ["TodoWrite", "Git"].map((name) => ({ name, inputSchema: {} }));
const runtime = {
  config: { taskType: "interactive" },
  getPlanEnabled: () => false,
  sessionStore: {},
} as unknown as AgentRuntimeInternal;
function working(batches: Result[][], overrides: Partial<RegularTurnLoopState> = {}) {
  let todoReview: RegularTurnLoopState["todoReview"];
  for (const batch of batches) todoReview = nextTodoReview(todoReview, batch);
  return {
    todoReview,
    turnRecallQuery: "test",
    turnRequestState: { entries: [] },
    ...overrides,
  } as RegularTurnLoopState;
}
const longWork = [[work, work], [work, work], [work]];
const prepare = (s: RegularTurnLoopState) => prepareTurnTodoReminder(runtime, s, catalog, false);

test("create once after substantial work, with a narrowed admission snapshot", async () => {
  const s = working(longWork);
  s.capabilityRequest = { tools: catalog, candidateCount: 2, admit: () => "stale_registration" };
  assert.deepEqual(await prepare(s), [catalog[0]]);
  assert.equal(s.capabilityRequest.admit("Git"), "todo_review_required");
  assert.equal(s.capabilityRequest.admit("TodoWrite"), "stale_registration");
  assert.deepEqual(await prepare(s), [catalog[0]], "same tools when rebuilding an unanswered step");
  assert.equal(s.turnRequestState.entries.length, 1, "retry preserves the request prefix");
  const instruction = JSON.stringify(s.turnRequestState.entries);
  assert.match(instruction, /end this response/i);
  assert.match(instruction, /no other tool/i);
  assert.doesNotMatch(instruction, /Then continue with the remaining work/);
  s.todoReview = nextTodoReview(s.todoReview, [write("pending", false)]);
  assert.deepEqual(await prepare(s), catalog);
});

test("refresh open work, never force a cleared or completed list back into existence", async () => {
  const batches = Array.from({ length: 6 }, () => [work]);
  const s = working([[write("pending")], ...batches]);
  assert.deepEqual(await prepare(s), [catalog[0]]);
  assert.match(JSON.stringify(s.turnRequestState.entries), /Update the checklist/);
  assert.equal(s.capabilityRequest?.admit("Bash"), "todo_review_required");
  for (const closed of [write("completed"), write()]) {
    assert.deepEqual(await prepare(working([[closed], ...batches])), catalog);
  }
});

test("no checkpoint for small, parallel, unavailable, internal or recovery requests", async () => {
  for (const s of [
    working([[work, work, work, work, work]]),
    working([[work], [work], [work], [work], [{ ...work, success: false }]]),
    working([[work], [work], [work], [work], [{ ...work, output: { isError: true } }]]),
    working([
      [work],
      [work],
      [work],
      [work],
      [
        {
          toolName: "Bash",
          success: true,
          output: { status: "failed", exitCode: 1, interrupted: false },
        },
      ],
    ]),
    working(longWork, { turnRecallQuery: undefined }),
    working(longWork, { maxTurnsSoftWarningNotified: true }),
    working(longWork, { automationId: "test" }),
  ])
    assert.deepEqual(await prepare(s), catalog);
  const s = working(longWork);
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, catalog, true), catalog);
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, [], false), []);
  for (const other of [
    { ...runtime, sessionStore: undefined },
    { ...runtime, getPlanEnabled: () => true },
    { ...runtime, config: { taskType: "subagent_child" } },
  ]) {
    assert.deepEqual(
      await prepareTurnTodoReminder(other as AgentRuntimeInternal, s, catalog, false),
      catalog,
    );
  }
  assert.deepEqual(s.turnRequestState.entries, []);
});

test("review is evidence-based even on tool failure, never requested in text-only or recovery steps", () => {
  const open = state(review(write("in_progress"), { ...work, success: false }));
  const notice = planTodoReminder(open, tools, false);
  assert.equal(notice?.kind, "review");
  assert.match(notice.content, /Before your final reply/);
  assert.match(notice.content, /unverified/);
  assert.match(notice.content, /Do not repeat/);
  assert.equal(planTodoReminder(open, [], false), undefined);
  assert.equal(planTodoReminder(open, tools, true), undefined);
  assert.equal(planTodoReminder({ ...open, maxTurnsWrapUpActive: true }, tools, false), undefined);
  assert.equal(
    planTodoReminder({ ...open, automationCreateLimitReached: true }, tools, false),
    undefined,
  );
});
