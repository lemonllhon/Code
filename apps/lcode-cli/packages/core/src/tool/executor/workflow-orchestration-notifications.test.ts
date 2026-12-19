import assert from "node:assert/strict";
import test from "node:test";
import type { TraceContext } from "@lcode/contracts";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";
import { recordDynamicWorkflowRunProgress } from "../../runtime/methods/dynamic-workflow-run-progress.js";
import {
  registerRuntimeBackgroundTask,
  updateRuntimeBackgroundTask,
} from "./background-task-registry.js";
import { maybeEnqueueBackgroundTaskNotification } from "./background-task-notifications.js";
import type { ToolExecutorDeps } from "./types.js";

test("an orchestration question is persisted for UI without enqueuing a second turn", async () => {
  let notifications = 0;
  let events = 0;
  const runtime = {
    appendEvent: async () => {
      events++;
    },
    createEvent: () => ({}),
    enqueueBackgroundTaskNotification: () => {
      notifications++;
    },
    runtimeTaskRegistry: { get: (runId: string) => ({ workflowOwnedByTurn: runId === "owned" }) },
  };
  for (const runId of ["owned", "ordinary"]) {
    await recordDynamicWorkflowRunProgress.call(
      runtime as never,
      {
        runId,
        eventType: "escalation-raised",
        sequence: 1,
        payload: { qid: "q1", question: "Which branch?" },
      } as never,
    );
  }
  assert.equal(events, 2);
  assert.equal(notifications, 1);
});

test("the orchestrating turn consumes workflow results, including live replacements, only once", () => {
  const runtimeTaskRegistry = new InMemoryRuntimeTaskRegistry();
  let queueCount = 0;
  const deps = {
    runtimeTaskRegistry,
    enqueueBackgroundTaskNotification: () => {
      queueCount++;
    },
  } as ToolExecutorDeps;
  const trace = { traceId: "trace" } as TraceContext;
  const original = { id: "create", name: "CreateWorkflow", input: { orchestrationTaskId: "step" } };
  const revision = { id: "amend", name: "AmendWorkflow", input: { run_id: "first" } };
  registerRuntimeBackgroundTask(deps, original, "first", {});
  assert.equal(runtimeTaskRegistry.get("first")?.workflowOwnedByTurn, true);
  registerRuntimeBackgroundTask(deps, revision, "second", { supersededRunId: "first" });
  updateRuntimeBackgroundTask(deps, revision, "second", "completed");
  maybeEnqueueBackgroundTaskNotification(deps, revision, "second", "completed", undefined, trace);
  assert.equal(runtimeTaskRegistry.get("second")?.notified, true);
  assert.equal(queueCount, 0);
  registerRuntimeBackgroundTask(deps, revision, "third", {});
  updateRuntimeBackgroundTask(deps, revision, "third", "completed");
  maybeEnqueueBackgroundTaskNotification(deps, revision, "third", "completed", undefined, trace);
  assert.equal(
    queueCount,
    1,
    "restarting a previously stopped workflow is independent of the completed turn",
  );
});
