import assert from "node:assert/strict";
import test from "node:test";
import { lcodeCreateWorkflowToolResultDisplaySchema } from "../lcode-protocol/index.js";
import { toolCallCreateWorkflowDisplaySchema } from "./create-workflow-display.js";
import { reduceWorkflowRunsState } from "./workflow-runs-reducer.js";

test("v4 and legacy create_workflow display schemas accept static lane persona metadata", () => {
  const display = {
    kind: "create_workflow" as const,
    ok: true,
    errorCount: 0,
    diagnostics: [],
    causalityGraph: {
      steps: [
        {
          id: "ask#1",
          kind: "ask" as const,
          label: "review",
          line: 2,
          column: 10,
          lane: "actor#1",
        },
      ],
      lanes: [
        {
          id: "actor#1",
          name: "reviewer",
          line: 1,
          column: 1,
          profile: "Explore",
          role: "review" as const,
          readOnly: true,
          scriptModel: {
            providerId: "openai",
            modelId: "gpt-5.4",
            reasoningLevel: "high",
            speed: "fast",
          },
        },
      ],
      participants: [
        { id: "unphased:actor#1", phase: "unphased", lane: "actor#1", steps: ["ask#1"] },
      ],
      handoffs: [],
    },
  };

  assert.equal(toolCallCreateWorkflowDisplaySchema.safeParse(display).success, true);
  assert.equal(lcodeCreateWorkflowToolResultDisplaySchema.safeParse(display).success, true);
});

test("reduceWorkflowRunsState projects and clears actorModelOverrides on run-started", () => {
  const overrides = [
    {
      siteId: "actor#1",
      name: "reviewer",
      selection: {
        providerId: "openai",
        modelId: "gpt-5.4",
        options: { reasoningLevel: "high", speed: "fast" },
      },
    },
  ];
  const started = reduceWorkflowRunsState(undefined, {
    runId: "run-1",
    sequence: 1,
    eventType: "run-started",
    payload: {
      maxConcurrency: 4,
      concurrencyCeiling: 8,
      actorModelOverrides: overrides,
    },
  });
  assert.ok(started);
  assert.deepEqual(started.runs[0]?.actorModelOverrides, overrides);

  const cleared = reduceWorkflowRunsState(started, {
    runId: "run-1",
    sequence: 2,
    eventType: "run-started",
    payload: {
      maxConcurrency: 4,
      concurrencyCeiling: 8,
      actorModelOverrides: [],
    },
  });
  assert.ok(cleared);
  assert.equal(cleared.runs[0]?.actorModelOverrides, undefined);
});
