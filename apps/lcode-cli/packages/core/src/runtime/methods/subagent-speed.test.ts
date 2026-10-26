import assert from "node:assert/strict";
import test from "node:test";
import type { Model } from "@lcode/contracts";
import type { ModelSelection } from "@lcode/shared";
import { modelSelectionFromActiveModel } from "./subagent.js";
import { resolveSubagentSelection } from "../helpers/subagent-selection.js";

test("a child inheriting an active model retains its selected speed", () => {
  const model = {
    providerId: "custom",
    modelId: "example",
    options: { reasoningLevel: "high", speed: "fast" },
  } as Model;
  assert.deepEqual(modelSelectionFromActiveModel(model), {
    providerId: "custom",
    modelId: "example",
    options: { reasoningLevel: "high", speed: "fast" },
  });
});

test("only future explicit profiles receive the current parent context; inheritance and overrides stay frozen", () => {
  const parent = {
    providerId: "parent",
    modelId: "active",
    options: { reasoningLevel: "high", speed: "fast" },
  };
  const profile = { providerId: "child", modelId: "chosen", options: { reasoningLevel: "low" } };
  let calls = 0;
  const resolveSelection = (selection: ModelSelection, inherited?: ModelSelection) => {
    calls++;
    assert.deepEqual(inherited, parent);
    assert.notEqual(inherited, parent);
    return {
      effectiveSelection: {
        ...selection,
        options: { ...selection.options, speed: inherited?.options?.speed },
      },
    };
  };
  const result = resolveSubagentSelection({
    profileSelection: profile,
    parentSelection: parent,
    resolveSelection,
  });
  assert.equal(result.selection.options?.speed, "fast");
  assert.equal(result.selection.providerId, "child");
  assert.deepEqual(
    resolveSubagentSelection({ parentSelection: parent, resolveSelection }).selection,
    parent,
  );
  assert.deepEqual(
    resolveSubagentSelection({
      profileSelection: profile,
      parentSelection: parent,
      overrideSelection: parent,
      resolveSelection,
    }).selection,
    parent,
  );
  assert.equal(calls, 1);
  assert.throws(
    () =>
      resolveSubagentSelection({
        profileSelection: profile,
        parentSelection: parent,
        resolveSelection: () => ({
          effectiveSelection: null,
          selectionIssue: "account-connection-unavailable",
        }),
      }),
    /account-connection-unavailable/,
  );
});
