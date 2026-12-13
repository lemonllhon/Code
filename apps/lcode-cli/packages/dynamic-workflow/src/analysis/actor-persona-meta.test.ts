import assert from "node:assert/strict";
import test from "node:test";
import { analyzeWorkflowScript } from "./analyze.js";
import { decodeAnalysisCore, encodeAnalysisCore } from "./core-json.js";
import { projectCausalityGraph } from "./causality-graph.js";
import { projectSiteGraph } from "./graph.js";

test("analyzeWorkflowScript extracts literal and const-bound persona metadata onto lanes", () => {
  const script = `
const sharedPersona = {
  profile: "Explore",
  readOnly: true,
  role: "investigate",
} as const;

const explorer = agent("explorer", sharedPersona);
const reviewer = agent("reviewer", {
  role: "review",
  readOnly: true,
  model: {
    providerId: "openai",
    modelId: "gpt-5.4",
    options: { reasoningLevel: "high", speed: "fast" },
  },
});
const dynamicRole = "unknown" as "implement";
const builder = agent("builder", { role: dynamicRole });

const a = await explorer.ask("find files");
const b = await reviewer.ask("check " + a);
return await builder.ask("apply " + b);
`;
  const result = analyzeWorkflowScript(script);
  assert.equal(result.ok, true);
  assert.ok(result.causality);
  assert.ok(result.core);

  const explorerLane = result.causality.lanes.find((lane) => lane.name === "explorer");
  assert.deepEqual(
    {
      profile: explorerLane?.profile,
      readOnly: explorerLane?.readOnly,
      role: explorerLane?.role,
      scriptModel: explorerLane?.scriptModel,
    },
    {
      profile: "Explore",
      readOnly: true,
      role: "investigate",
      scriptModel: undefined,
    },
  );

  const reviewerLane = result.causality.lanes.find((lane) => lane.name === "reviewer");
  assert.deepEqual(
    {
      profile: reviewerLane?.profile,
      readOnly: reviewerLane?.readOnly,
      role: reviewerLane?.role,
      scriptModel: reviewerLane?.scriptModel,
    },
    {
      profile: undefined,
      readOnly: true,
      role: "review",
      scriptModel: {
        providerId: "openai",
        modelId: "gpt-5.4",
        reasoningLevel: "high",
        speed: "fast",
      },
    },
  );

  const builderLane = result.causality.lanes.find((lane) => lane.name === "builder");
  assert.equal(builderLane?.role, undefined);
  assert.equal(builderLane?.scriptModel, undefined);

  // Core JSON round-trip preserves persona metadata for browser/replay projections.
  const roundTrippedCore = decodeAnalysisCore(
    JSON.parse(JSON.stringify(encodeAnalysisCore(result.core))),
  );
  const roundTrippedGraph = projectCausalityGraph(roundTrippedCore, projectSiteGraph(roundTrippedCore));
  assert.deepEqual(
    roundTrippedGraph.lanes.find((lane) => lane.name === "reviewer")?.scriptModel,
    reviewerLane?.scriptModel,
  );
});
