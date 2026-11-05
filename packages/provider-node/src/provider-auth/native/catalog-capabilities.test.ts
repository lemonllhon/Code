import assert from "node:assert/strict";
import test from "node:test";
import { catalogMetadata } from "./catalog-metadata.js";
import { ClaudeModels } from "./claude-models.js";

test("public catalog preserves reasoning without controls and respects an explicit prohibition", async () => {
  assert.equal(catalogMetadata({ reasoning: true, reasoning_options: [] }).reasoning, true);
  const disabled = catalogMetadata({
    reasoning: false,
    reasoning_options: [{ type: "effort", values: ["high"] }],
  });
  assert.equal(disabled.reasoning, false);
  assert.deepEqual(disabled.reasoningVariants, []);
  const models = new ClaudeModels(async () =>
    Response.json({
      anthropic: {
        models: {
          "claude-fixture": { name: "Claude Fixture", reasoning: true, reasoning_options: [] },
        },
      },
    }),
  );
  const catalog = await models.read();
  assert.equal(catalog.models.find((m) => m.id === "claude-fixture")?.reasoning, true);
});
