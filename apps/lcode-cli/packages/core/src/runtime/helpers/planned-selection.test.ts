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
  defaultModel: fast,
  fallback,
};
const input = {
  parentSelection,
  profile: { name: "Explore", source: "built-in" } as AgentProfile,
  policy: { plan, inherit: {} },
};
test("explicit choices take precedence and only plan users authorize fallback", () => {
  assert.deepEqual(resolvePlannedSelection(input).selection, fast);
  const profile = { ...input.profile, modelSelection: fallback };
  assert.deepEqual(resolvePlannedSelection({ ...input, profile }).selection, fast);
  assert.deepEqual(
    resolvePlannedSelection({ ...input, profile, policy: { inherit: {} } }).selection,
    fallback,
  );
  assert.deepEqual(
    resolvePlannedSelection({
      ...input,
      profile,
      policy: { inherit: {}, plan: { id: "2", name: "Empty" } },
    }).selection,
    parentSelection,
  );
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
  const policy = {
    plan: {
      ...plan,
      defaultModel: parentSelection,
      roleRules: { [id]: { mode: "fixed" as const, selection: fast } },
    },
    inherit: {},
  };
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

test("fixed models explicitly opt into shared or dedicated fallback", () => {
  const key = "built-in:built-in:explore";
  const rule = { mode: "fixed" as const, selection: fast };
  const shared = { ...plan, fallbackForFixed: true, roleRules: { [key]: rule } };
  assert.deepEqual(
    resolvePlannedSelection({ ...input, policy: { plan: shared, inherit: {} } }).fallback,
    fallback,
  );
  const dedicated = { ...shared, roleRules: { [key]: { ...rule, fallback: parentSelection } } };
  assert.deepEqual(
    resolvePlannedSelection({ ...input, policy: { plan: dedicated, inherit: {} } }).fallback,
    parentSelection,
  );
});
