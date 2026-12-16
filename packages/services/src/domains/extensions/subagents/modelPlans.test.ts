import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeModelPlanState,
  resolveModelPlanPolicy,
  resolvePlanRoleRule,
  prepareModelPlanDraft,
} from "@lcode/shared";
import { updateModelPlanState } from "./modelPlans.js";
const model = { providerId: "local", modelId: "one" };
const plan = {
  name: "Work",
  defaultModel: model,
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
  state = updateModelPlanState(state, { type: "save", plan: { ...state.plans[0]!, name: "New" } });
  assert.equal(resolveModelPlanPolicy(state, "p").plan, undefined);
  assert.equal(resolveModelPlanPolicy(state, "remote").plan?.name, "New");
  assert.throws(() => updateModelPlanState(state, { type: "delete", id }));
  const migrated = normalizeModelPlanState({ ...state, defaultId: id });
  assert.equal("defaultId" in migrated, false);
  assert.equal(resolveModelPlanPolicy(migrated, "p").plan, undefined);
  assert.equal(resolveModelPlanPolicy(migrated, "remote").plan?.id, id);
  const cleared = updateModelPlanState(migrated, {
    type: "project",
    workspacePath: "p",
    workspaceIdentity: "remote",
  });
  assert.equal(resolveModelPlanPolicy(cleared, "remote").plan, undefined);
  assert.equal(updateModelPlanState(cleared, { type: "delete", id }).plans.length, 0);
});
test("old plans migrate once with stable project bindings and explicit rules", () => {
  const fast = { ...model, modelId: "small" };
  const deep = {
    ...model,
    modelId: "large",
    options: { reasoningLevel: "high", speed: "priority" },
  };
  for (const [preference, expected] of Object.entries({
    economy: fast,
    balanced: model,
    quality: deep,
  })) {
    const state = normalizeModelPlanState(
      {
        plans: [
          {
            id: "x",
            name: "Old",
            preference,
            fast,
            balanced: model,
            deep,
            roleRules: { a: { mode: "deep" }, b: { mode: "parent" } },
          },
        ],
        projects: { p: "x" },
        inherit: { c: { reasoningLevel: "low" } },
      },
      { tester: model },
    );
    const migrated = resolveModelPlanPolicy(state, "p").plan!;
    assert.deepEqual(migrated.defaultModel, expected);
    assert.deepEqual(migrated.roleRules?.a, { mode: "fixed", selection: deep });
    assert.deepEqual(migrated.roleRules?.b, { mode: "parent" });
    assert.deepEqual(migrated.roleRules?.c, { mode: "parent", reasoningLevel: "low" });
    assert.deepEqual(migrated.roleRules?.["built-in:built-in:tester"], {
      mode: "fixed",
      selection: model,
    });
    assert.deepEqual(normalizeModelPlanState(state), state);
  }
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
    plan: { ...copy.plans[1]!, roleRules: { [role]: { mode: "parent" } } },
  });
  assert.deepEqual(changed.plans[0], source);
  assert.equal(changed.plans[1]?.roleRules?.[role]?.mode, "parent");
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

test("legacy profile selections become editable and clearing them restores the default", () => {
  const id = "user:user:custom";
  const other = "user:workspace:other";
  const large = { ...model, modelId: "large" };
  const state = normalizeModelPlanState({
    plans: [
      {
        id: "x",
        name: "Old",
        fast: model,
        balanced: model,
        deep: large,
        preference: "balanced",
        roleRules: { "user:user:auto": { mode: "smart" } },
      },
    ],
    projects: {},
    inherit: {},
  });
  const policy = { plan: state.plans[0]!, inherit: {} };
  assert.deepEqual(resolvePlanRoleRule(policy, "user:user:auto", large), {
    mode: "default",
    selection: model,
  });
  assert.deepEqual(resolvePlanRoleRule(policy, id, large), { mode: "fixed", selection: large });
  const draft = prepareModelPlanDraft(policy.plan, [{ id, modelSelection: large }]);
  assert.deepEqual(draft.roleRules?.[id], { mode: "fixed", selection: large });
  delete draft.roleRules?.[id];
  assert.deepEqual(resolvePlanRoleRule({ ...policy, plan: draft }, id, large), {
    mode: "default",
    selection: model,
  });
  assert.deepEqual(resolvePlanRoleRule({ ...policy, plan: draft }, other, large), {
    mode: "fixed",
    selection: large,
  });
  assert.throws(() =>
    normalizeModelPlanState({ ...state, plans: [{ id: "x", name: "Bad", fallback: model }] }),
  );
});

test("same-name rules, stale edits and private copies", () => {
  const role = "built-in:built-in:tester";
  const first = updateModelPlanState(normalizeModelPlanState(undefined), {
    type: "save",
    plan: { ...plan, roleRules: { [role]: { mode: "fixed", selection: model } } },
  });
  const saved = first.plans[0]!;
  assert.equal(
    resolvePlanRoleRule({ plan: saved, inherit: {} }, "user:workspace:tester").mode,
    "fixed",
  );
  const edited = updateModelPlanState(first, { type: "save", plan: { ...saved, name: "Updated" } });
  assert.throws(() => updateModelPlanState(edited, { type: "save", plan: saved }), /conflict/);
  const copy = updateModelPlanState(edited, {
    type: "save",
    plan: { ...saved, id: undefined, name: "Copy" },
    bind: { workspacePath: "a", workspaceIdentity: "host" },
  });
  assert.equal(copy.projects.host, copy.plans[1]?.id);
  assert.equal(copy.projects.a, undefined);
  const privatePlan = copy.plans[1]!;
  const update = {
    type: "save" as const,
    plan: { ...privatePlan, name: "Local" },
    bind: { workspacePath: "host", expectedId: privatePlan.id, expectedRevision: 1 },
  };
  assert.equal(updateModelPlanState(copy, update).plans[1]?.name, "Local");
  const shared = updateModelPlanState(copy, {
    type: "project",
    workspacePath: "second",
    id: privatePlan.id,
  });
  assert.throws(() => updateModelPlanState(shared, update), /conflict/);
  assert.throws(
    () =>
      updateModelPlanState(shared, {
        ...update,
        plan: { name: "New copy" },
        bind: { ...update.bind, expectedRevision: 0 },
      }),
    /conflict/,
  );
  assert.throws(
    () =>
      updateModelPlanState(copy, { type: "project", workspacePath: "host", expectedId: saved.id }),
    /conflict/,
  );
  assert.equal(copy.projects.host, copy.plans[1]?.id);
});
