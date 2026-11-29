import assert from "node:assert/strict";
import test from "node:test";
import { ReadSessionContextInputJsonSchema } from "@lcode/contracts";
import { createWorkflowToolEntry } from "../handlers/create-workflow.js";
import { normalizeToolExecutionInput } from "../input-normalization.js";
import { validateInitialModelToolInput, validateInput } from "./validation.js";
import { getInitialInputValidationModelContent } from "./validation.js";
import type { ToolEntry } from "../types.js";

test("session context reads point models away from unsupported project member routing", () => {
  const entry = {
    metadata: { name: "ReadSessionContext" },
    inputSchema: ReadSessionContextInputJsonSchema,
  } as ToolEntry;
  const input = { sessionId: "sess_fixture", query: "Locate release verification" };
  const rejection = validateInitialModelToolInput(
    { ...input, projectMemberId: "fixture-private-member", query: 10 },
    entry,
  );
  assert.ok(rejection);
  const feedback = getInitialInputValidationModelContent(rejection)!;
  assert.match(feedback, /Omit .*projectMemberId/);
  assert.match(feedback, /query.*string/);
  assert.doesNotMatch(feedback, /fixture-private-member/);
  assert.equal(validateInitialModelToolInput(input, entry), undefined);
});

test("malformed Bash JSON returns schema guidance without inventing missing arguments", () => {
  const entry = {
    metadata: { name: "Bash" },
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: { command: { type: "string", description: "private fixture description" } },
    },
  } as unknown as ToolEntry;
  const error = validateInitialModelToolInput({}, entry, undefined, {
    code: "invalid_json",
    inputLength: 2,
  });
  const feedback = getInitialInputValidationModelContent(error!);
  assert.match(feedback!, /invalid or incomplete JSON/);
  assert.match(feedback!, /Required top-level fields.*command.*string/);
  assert.match(feedback!, /already completed/);
  assert.doesNotMatch(feedback!, /private fixture|missing required parameter/);
});

const approvedInput = {
  script: 'return await agent("executor").ask("fixture task");',
  actor_model_overrides: [
    {
      siteId: "actor#1",
      selection: {
        providerId: "fixture-provider",
        modelId: "fixture-executor",
        options: { reasoningLevel: "high", speed: "fast" },
      },
    },
  ],
};

test("approval-only actor models pass runtime validation but fail model-authored admission", () => {
  const normalized = normalizeToolExecutionInput({
    entry: createWorkflowToolEntry,
    input: approvedInput,
    source: "permission",
  });
  assert.deepEqual(normalized, approvedInput);
  assert.equal(validateInput(normalized, createWorkflowToolEntry), undefined);
  assert.ok(validateInitialModelToolInput(approvedInput, createWorkflowToolEntry));
});

for (const [label, input] of [
  [
    "invalid ordinal",
    {
      ...approvedInput,
      actor_model_overrides: [{ ...approvedInput.actor_model_overrides[0], ordinal: 0 }],
    },
  ],
  [
    "invalid model options",
    {
      ...approvedInput,
      actor_model_overrides: [
        {
          siteId: "actor#1",
          selection: {
            providerId: "fixture-provider",
            modelId: "fixture-executor",
            options: { speed: "" },
          },
        },
      ],
    },
  ],
  [
    "unknown selection field",
    {
      ...approvedInput,
      actor_model_overrides: [
        {
          siteId: "actor#1",
          selection: {
            providerId: "fixture-provider",
            modelId: "fixture-executor",
            unexpected: true,
          },
        },
      ],
    },
  ],
  ["unknown runtime field", { ...approvedInput, unexpected: true }],
] as const) {
  test(`runtime validation rejects ${label}`, () => {
    assert.ok(validateInput(input, createWorkflowToolEntry));
  });
}

test("tools without a runtime schema keep JSON-schema execution input validation", () => {
  const entry = { ...createWorkflowToolEntry, runtimeInputSchema: undefined };
  assert.equal(validateInput({ script: approvedInput.script }, entry), undefined);
  assert.ok(validateInput(approvedInput, entry));
});
