import assert from "node:assert/strict";
import test from "node:test";
import { OrchestrationController } from "./orchestration.js";
const plan = {
  mode: "steps" as const,
  stages: [
    [{ id: "spec", kind: "main" as const, task: "spec" }],
    ["ui", "api"].map((id) => ({ id, kind: "agent" as const, task: id })),
    [{ id: "verify", kind: "workflow" as const, task: "test" }],
    [{ id: "accept", kind: "main" as const, task: "review" }],
  ],
};
const completed = (toolCallId: string) => ({
  toolCallId,
  success: true,
  output: { status: "completed" },
});
test("main, parallel and workflow stages are gated on actual results", async () => {
  const c = new OrchestrationController(plan);
  assert.throws(() => c.claim("agent", "api", "a"));
  assert.equal(c.continueAfterText("approved spec"), true);
  assert.throws(() => c.claim("agent", undefined, "a"));
  assert.equal(c.claim("agent", "api", "a")?.task, "api");
  assert.throws(() => c.claim("agent", "api", "a"));
  assert.throws(() => c.claim("agent", "api", "b"));
  assert.throws(() => c.claim("agent", "ui", "a"));
  await c.settle([completed("a")]);
  assert.throws(() => c.claim("workflow", "verify", "w"));
  assert.throws(() => c.claim("agent", "api", "a"));
  c.claim("agent", "ui", "b");
  await c.settle([completed("b")]);
  assert.throws(() => c.claim("agent", "verify", "w"));
  c.claim("workflow", "verify", "w");
  await c.settle([{ toolCallId: "w", success: true, output: { backgroundTaskId: "run" } }], {
    waitForTask: async (id) => {
      assert.equal(id, "run");
      return {
        taskId: id,
        runId: id,
        status: "completed",
        startedAt: new Date(),
        output: "passed",
      };
    },
  });
  assert.match(c.instruction(), /passed/);
  assert.equal(c.continueAfterText("validated"), false);
});
test("tool failure and unobserved background launch both prevent dependent tasks", async () => {
  const c = new OrchestrationController(plan);
  c.continueAfterText("spec");
  c.claim("agent", "ui", "a");
  c.claim("agent", "api", "b");
  await c.settle([completed("a"), { toolCallId: "b", success: false }]);
  assert.throws(() => c.claim("workflow", "verify", "w"));
  assert.throws(() => c.claim("agent", "ui", "c"));
  assert.equal(c.blocked, true);
  assert.equal(c.continueAfterText("failed"), false);
  const w = new OrchestrationController({ mode: "steps", stages: plan.stages.slice(2) });
  w.claim("workflow", "verify", "w");
  await w.settle([{ toolCallId: "w", success: true, output: { backgroundTaskId: "lost" } }]);
  assert.match(w.instruction(), /blocked/);
});
test("only explicit tasks are executable, proposals are inert, incomplete text is bounded", () => {
  const draft = new OrchestrationController({ mode: "auto", stages: [] });
  assert.equal(draft.proposing, true);
  assert.match(draft.instruction(), /lcode-orchestration/);
  assert.match(draft.instruction(), /read-only.*reproduce.*refactor.*user-visible/iu);
  assert.throws(() => draft.claim("agent", "api", "call"));
  const c = new OrchestrationController({ mode: "auto", stages: plan.stages.slice(1, 2) });
  assert.match(c.instruction(), /step-scoped attachments/);
  assert.equal(c.continueAfterText("ok"), true);
  assert.throws(() => c.continueAfterText("ok"), /remaining assignments/);
  assert.equal(draft.continueAfterText("not a proposal"), true);
  assert.throws(() => draft.continueAfterText("still invalid"), /editable task plan/);
});

test("workflow escalation yields to the model and joins a revised successor without relaunch", async () => {
  const c = new OrchestrationController({ mode: "steps", stages: plan.stages.slice(2) });
  c.claim("workflow", "verify", "w");
  const calls: string[] = [];
  const port: Pick<import("@lcode/contracts").DynamicWorkflowRunPort, "waitForTask"> = {
    async waitForTask(id, options) {
      assert.ok(options?.returnOnQuestion);
      calls.push(id);
      const base = { runId: id, taskId: id, startedAt: new Date() };
      if (calls.length === 1)
        return {
          ...base,
          status: "running",
          pendingQuestions: [{ qid: "qid1", actor: "a", question: "which target?", askedAt: 1 }],
        };
      if (calls.length === 2) return { ...base, status: "cancelled", supersededBy: "retry" };
      return { ...base, status: "completed", output: "final receipt" };
    },
  };
  await c.settle(
    [{ toolCallId: "w", success: true, output: { backgroundTaskId: "original" } }],
    port,
  );
  assert.match(c.instruction(), /qid1/);
  assert.match(c.instruction(), /ResolveWorkflowQuestion/);
  assert.throws(() => c.claim("workflow", "verify", "again"));
  await c.settle([completed("answer")], port);
  assert.deepEqual(calls, ["original", "original", "retry"]);
  assert.match(c.instruction(), /final receipt/);
  assert.doesNotMatch(c.instruction(), /qid1/);
  assert.equal(c.continueAfterText("review complete"), false);
});
