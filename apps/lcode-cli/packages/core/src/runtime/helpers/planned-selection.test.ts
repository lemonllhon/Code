import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlannedSelection } from "./subagent-selection.js";
import type { ModelPlanRoleRule } from "@lcode/shared";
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

test("plan roles override global defaults but preserve execution overrides and resume", () => {
  const key = "built-in:built-in:explore";
  const fixed = {
    providerId: "custom",
    modelId: "target",
    options: { reasoningLevel: "medium", speed: "priority" },
  };
  const request = (rule: ModelPlanRoleRule) => ({
    ...input,
    profile: { ...input.profile, modelSelection: fallback },
    policy: { plan: { ...plan, roleRules: { [key]: rule } }, inherit: { [key]: {} } },
  });
  const smart = request({ mode: "smart" });
  assert.deepEqual(resolvePlannedSelection(smart).selection, fast);
  const deep = request({ mode: "deep" });
  assert.deepEqual(
    resolvePlannedSelection({ ...deep, complexity: "low" }).selection,
    parentSelection,
  );
  deep.policy.plan.deep = fixed;
  assert.deepEqual(resolvePlannedSelection(deep).selection, fixed);
  assert.deepEqual(resolvePlannedSelection(deep).fallback, fallback);
  const pinned = request({ mode: "fixed", selection: fixed });
  assert.deepEqual(resolvePlannedSelection(pinned).selection, fixed);
  assert.equal(resolvePlannedSelection(pinned).fallback, undefined);
  assert.throws(
    () =>
      resolvePlannedSelection({
        ...pinned,
        resolveSelection: () => ({ effectiveSelection: null, selectionIssue: "model-not-found" }),
      }),
    /model-not-found/,
  );
  assert.deepEqual(resolvePlannedSelection({ ...pinned, resumed: fast }).selection, fast);
  assert.deepEqual(
    resolvePlannedSelection({ ...pinned, overrideSelection: parentSelection }).selection,
    parentSelection,
  );
  const inherited = resolvePlannedSelection(request({ mode: "parent", reasoningLevel: "high" }));
  assert.deepEqual(inherited.selection, {
    ...parentSelection,
    options: { reasoningLevel: "high" },
  });
  assert.equal(inherited.fallback, undefined);
});
test("plugin aliases use canonical rules while same-name user roles stay independent", () => {
  const id = "plugin:example:scan";
  const policy = { plan: { ...plan, roleRules: { [id]: { mode: "fast" as const } } }, inherit: {} };
  for (const name of ["scan", "example:scan"]) {
    const profile = { ...input.profile, name, source: "user" as const };
    assert.deepEqual(
      resolvePlannedSelection({ ...input, policy, profile: { ...profile, agentStateId: id } })
        .selection,
      fast,
    );
    assert.deepEqual(
      resolvePlannedSelection({ ...input, policy, profile }).selection,
      parentSelection,
    );
  }
});
