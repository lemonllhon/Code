import assert from "node:assert/strict";
import test from "node:test";
import { LCODE_AGENT_PROVIDER } from "@lcode/shared";
import type { ModelSelectionView } from "@lcode/services";
import type { WorkflowRunState } from "@lcode/shared/lcode-protocol-v4";
import { buildRegistryModelSelectGroups } from "@/features/settings/providers/model/modelSelectionGroups.js";
import { replaceActorOverride, workflowRunActorTargets } from "./workflowRunActorTargets.js";
import {
  initialWorkflowRunSettingsDraft,
  workflowRunSettingsChange,
} from "./workflowRunSettings.js";

const inherited = {
  providerId: "provider-a",
  modelId: "model-a",
  options: { reasoningLevel: "high", speed: "fast" },
};
const run = {
  runId: "run-a",
  status: "running",
  lastEventSequence: 1,
  usage: { spentTokens: 0, nodesUsed: 0 },
  actors: [],
  nodes: [],
  subagentSelection: inherited,
  sessionSelection: inherited,
} as WorkflowRunState;

test("stopped and errored runs amend one actor without losing sibling or unseen overrides", () => {
  const old = { siteId: "actor#1", selection: inherited };
  const unseen = { siteId: "actor#2", selection: inherited };
  const actors = [1, 2].map((ordinal) => ({
    siteId: "actor#1",
    ordinal,
    name: "worker-" + ordinal,
    status: "completed" as const,
  }));
  for (const status of ["stopped", "errored"] as const) {
    const initial = initialWorkflowRunSettingsDraft({
      ...run,
      status,
      actors,
      actorModelOverrides: [old, unseen],
    });
    const targets = workflowRunActorTargets(actors, initial.actorModelOverrides);
    const worker = targets.find((target) => target.ordinal === 2);
    assert.ok(worker);
    const selection = {
      providerId: "backup",
      modelId: "model-b",
      options: { reasoningLevel: "low", speed: "standard" },
    };
    const overrides = replaceActorOverride(initial.actorModelOverrides, worker, selection);
    assert.deepEqual(
      workflowRunSettingsChange(initial, { ...initial, actorModelOverrides: overrides }, undefined),
      {
        actorModelOverrides: [old, unseen, { siteId: "actor#1", ordinal: 2, selection }],
      },
    );
    assert.deepEqual(replaceActorOverride(overrides, worker, undefined), [old, unseen]);
    assert.deepEqual(
      workflowRunSettingsChange(initial, { ...initial, actorModelOverrides: [] }, undefined),
      {
        actorModelOverrides: null,
      },
    );
    assert.equal(workflowRunSettingsChange(initial, initial, undefined), undefined);
  }
});

test("inherited workflow choice is visible without an explicit override", () => {
  assert.deepEqual(initialWorkflowRunSettingsDraft(run).model, { kind: "session" });
  const initial = initialWorkflowRunSettingsDraft(run);
  assert.deepEqual(
    workflowRunSettingsChange(
      initial,
      {
        ...initial,
        model: {
          kind: "model",
          selection: { ...inherited, options: { ...inherited.options, speed: "standard" } },
        },
      },
      undefined,
    ),
    { subagentSelection: { ...inherited, options: { ...inherited.options, speed: "standard" } } },
  );
});

test("resetting an explicit workflow selection sends inheritance reset", () => {
  const initial = initialWorkflowRunSettingsDraft({
    ...run,
    subagentModel: "provider-a/model-a",
    subagentSelection: { ...inherited, options: { ...inherited.options, speed: "standard" } },
  });
  assert.deepEqual(
    workflowRunSettingsChange(initial, { ...initial, model: { kind: "session" } }, undefined),
    { subagentSelection: null },
  );
});

test("workflow model picker lists models across configured suppliers", () => {
  const view = {
    providers: [
      {
        providerId: "supplier-a",
        providerName: "Supplier A",
        config: { api: { type: "openai" } },
        models: [{ modelId: "model-a", config: { properties: {} } }],
      },
      {
        providerId: "supplier-b",
        providerName: "Supplier B",
        config: { api: { type: "anthropic" } },
        models: [{ modelId: "model-b", config: { properties: {} } }],
      },
    ],
  } as unknown as ModelSelectionView;
  const groups = buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, view);
  assert.deepEqual(
    groups.map((group) => group.label),
    ["Supplier A", "Supplier B"],
  );
  assert.deepEqual(
    groups.map((group) => group.items[0]?.name),
    ["model-a", "model-b"],
  );
});

test("clearing individual actor model overrides emits actorModelOverrides: null even without global model change", () => {
  const initial = initialWorkflowRunSettingsDraft({
    ...run,
    actorModelOverrides: [
      { siteId: "actor#1", selection: { providerId: "provider-b", modelId: "model-b" } },
    ],
  });
  assert.equal(workflowRunSettingsChange(initial, initial, undefined), undefined);
  assert.deepEqual(
    workflowRunSettingsChange(initial, { ...initial, clearActorOverrides: true }, undefined),
    { actorModelOverrides: null },
  );
});
