import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowRunSnapshotSchema } from "@lcode/contracts";
import { DEFAULT_EXPERT_WORKFLOW_STRATEGY } from "../definition.js";
import { WorkflowSchedulerEventLog } from "./events.js";
import { runWorkflowNode } from "./node-runner.js";
import type { WorkflowGraphSchedulerDeps } from "./types.js";

for (const stage of ["writeSnapshot", "appendGraphRecord", "appendEvent"] as const) {
  test(`node startup reports the original ${stage} error without starting the runner`, async () => {
    let snapshot = WorkflowRunSnapshotSchema.parse({
      runId: "run",
      kind: "review",
      schemaVersion: 1,
      cwd: ".",
      task: "review",
      phaseOrder: ["review"],
      phases: [],
      artifacts: [],
      status: "running",
      createdAt: "today",
      updatedAt: "today",
      graph: { edges: [], nodes: [{ id: "n", title: "node", status: "pending" }] },
      strategy: DEFAULT_EXPERT_WORKFLOW_STRATEGY,
    });
    const error = new Error(stage);
    const deps: WorkflowGraphSchedulerDeps = {
      now: () => new Date(),
      createActivityId: () => "act",
      writeSnapshot: async () => {},
      appendGraphRecord: async () => {},
      appendEvent: async () => {},
      runner: { run: async () => assert.fail("runner called") },
      writeArtifact: async () => assert.fail("unexpected artifact"),
      [stage]: async () => {
        throw error;
      },
    };
    const run = runWorkflowNode(
      { getSnapshot: () => snapshot, setSnapshot: (next) => (snapshot = next) },
      snapshot.graph.nodes[0]!,
      { snapshot, phase: "review", cwd: "." },
      1,
      { ...deps, eventLog: new WorkflowSchedulerEventLog(deps) },
    );
    await Promise.all([assert.rejects(run.started, error), assert.rejects(run, error)]);
  });
}
