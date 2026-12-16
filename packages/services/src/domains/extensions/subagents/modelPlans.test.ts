import assert from "node:assert/strict";
import test from "node:test";
import { normalizeModelPlanState, resolveModelPlanPolicy, selectPlanTier } from "@lcode/shared";
import { updateModelPlanState } from "./modelPlans.js";
const model = { providerId: "local", modelId: "one" };
const plan = {
  name: "Work",
  preference: "balanced" as const,
  fast: model,
  balanced: model,
  deep: model,
};

test("shared plans respect project identity and references", () => {
  const initial = normalizeModelPlanState(undefined);
  let state = updateModelPlanState(initial, { type: "save", plan });
  const id = state.plans[0]!.id;
  assert.throws(() => updateModelPlanState(state, { type: "save", plan }));
  state = updateModelPlanState(state, {
    type: "project",
    workspacePath: "p",
    workspaceIdentity: "remote",
    id,
  });
  state = updateModelPlanState(state, { type: "save", plan: { ...plan, id, name: "New" } });
  assert.equal(resolveModelPlanPolicy(state, "p").plan, undefined);
  assert.equal(resolveModelPlanPolicy(state, "remote").plan?.name, "New");
  assert.throws(() => updateModelPlanState(state, { type: "delete", id }));
  state = updateModelPlanState(state, { type: "default", id });
  assert.equal(resolveModelPlanPolicy(state, "p").plan?.id, id);
  assert.throws(() => updateModelPlanState(state, { type: "default", id: "missing" }));
});
test("task preference respects minimum depth", () => {
  assert.equal(selectPlanTier("economy", "tester", "medium"), "fast");
  assert.equal(selectPlanTier("quality", "tester", "medium"), "deep");
  assert.equal(selectPlanTier("economy", "architect", "low"), "balanced");
  assert.equal(selectPlanTier("balanced", "Explore"), "fast");
});

test("copies keep independent role rules and reject malformed edits atomically", () => {
  const role = "built-in:built-in:tester";
  const original = { ...plan, roleRules: { [role]: { mode: "fixed" as const, selection: model } } };
  const state = updateModelPlanState(normalizeModelPlanState(undefined), {
    type: "save",
    plan: original,
  });
  const source = state.plans[0]!;
  const copy = updateModelPlanState(state, {
    type: "save",
    plan: { ...source, id: undefined, name: "Copy" },
  });
  const id = copy.plans[1]!.id;
  assert.notEqual(id, source.id);
  assert.deepEqual(copy.plans[1]?.roleRules, original.roleRules);
  const changed = updateModelPlanState(copy, {
    type: "save",
    plan: { ...copy.plans[1]!, roleRules: { [role]: { mode: "deep" } } },
  });
  assert.deepEqual(changed.plans[0], source);
  assert.equal(changed.plans[1]?.roleRules?.[role]?.mode, "deep");
  for (const invalid of [
    { mode: "fixed" },
    { mode: "other" },
    { mode: "smart", selection: model },
  ]) {
    assert.throws(() =>
      normalizeModelPlanState({ ...state, plans: [{ ...source, roleRules: { [role]: invalid } }] }),
    );
  }
});
