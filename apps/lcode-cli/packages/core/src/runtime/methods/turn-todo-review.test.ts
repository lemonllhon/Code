import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionResult } from "../deps.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { nextTodoReview, planTodoReminder } from "./turn-todo-review.js";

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
  assert.equal(review(work), undefined);
  const active = nextTodoReview(pending, [work, write("completed", false)]);
  const plan = planTodoReminder(state(active), tools, false);
  assert.equal(plan?.kind, "review");
  assert.match(plan.content, /0\/1/);
  assert.deepEqual(review(work, write("pending"), work), active);
  assert.equal(nextTodoReview(active, [write("completed"), work]), undefined);
  assert.equal(nextTodoReview(active, [work, write()]), undefined);
  assert.equal(review(write("in_progress"), work, write("completed")), undefined);
  assert.equal(review(write("pending", false), work), undefined);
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
