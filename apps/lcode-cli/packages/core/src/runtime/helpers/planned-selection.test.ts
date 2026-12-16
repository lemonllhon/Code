import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlannedSelection } from "./subagent-selection.js";
import type { AgentProfile } from "../../subagent/profile.js";
const parentSelection = { providerId: "p", modelId: "main" };
const fast = { providerId: "a", modelId: "fast" };
const fallback = { providerId: "b", modelId: "fallback" };
const plan = {
  id: "1",
  name: "A",
  preference: "balanced" as const,
  fast,
  balanced: parentSelection,
  deep: parentSelection,
  fallback,
};
const input = {
  parentSelection,
  profile: { name: "Explore", source: "built-in" } as AgentProfile,
  policy: { plan, inherit: {} },
};
test("explicit choices take precedence and only plan users authorize fallback", () => {
  assert.deepEqual(resolvePlannedSelection(input).selection, fast);
  const inherited = resolvePlannedSelection({
    ...input,
    policy: { plan, inherit: { "built-in:built-in:explore": { reasoningLevel: "high" } } },
  });
  assert.deepEqual(inherited.selection, {
    ...parentSelection,
    options: { reasoningLevel: "high" },
  });
  assert.equal(inherited.fallback, undefined);
  const fixed = resolvePlannedSelection({
    ...input,
    profile: { ...input.profile, modelSelection: parentSelection },
  });
  assert.deepEqual(fixed.selection, parentSelection);
  assert.equal(fixed.fallback, undefined);
  assert.deepEqual(
    resolvePlannedSelection({
      ...input,
      resolveSelection: (selection) => ({
        effectiveSelection: selection.modelId === "fast" ? null : selection,
      }),
    }).selection,
    fallback,
  );
});
