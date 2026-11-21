import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  listPromptPlans,
  promptRunInstructionSchema,
} from "./promptManagement.js";

test("a project can pin a personal prompt across edits and isolate identical remote paths", () => {
  const initial = applyPromptLibraryChange(
    emptyPromptLibrary(),
    {
      kind: "savePrompt",
      title: "Verify",
      folders: ["Provider", "Model"],
      content: "Version one",
    },
    "prompt",
  );
  const bound = applyPromptLibraryChange(
    initial,
    {
      kind: "savePlan",
      project: "remote-a",
      promptId: "prompt",
      title: "Default",
      selection: { providerId: "oauth", modelId: "model" },
      version: 1,
      makeDefault: true,
    },
    "plan",
  );
  const edited = applyPromptLibraryChange(
    bound,
    {
      kind: "savePrompt",
      id: "prompt",
      title: "Verify twice",
      folders: ["Review"],
      content: "Version two",
    },
    "unused",
  );
  assert.equal(listPromptPlans(edited, "remote-a")[0]?.instruction.content, "Version one");
  assert.equal(listPromptPlans(edited, "remote-a")[0]?.isDefault, true);
  assert.deepEqual(listPromptPlans(edited, "remote-b"), []);
  assert.equal(
    promptRunInstructionSchema.safeParse({
      ...listPromptPlans(edited, "remote-a")[0]?.instruction,
      token: "unexpected",
    }).success,
    false,
  );
});

test("following the latest entry never mutates a previously resolved execution", () => {
  const created = applyPromptLibraryChange(
    emptyPromptLibrary(),
    {
      kind: "savePrompt",
      title: "Review",
      folders: [],
      content: "Original",
    },
    "prompt",
  );
  const bound = applyPromptLibraryChange(
    created,
    {
      kind: "savePlan",
      project: "p",
      promptId: "prompt",
      title: "API",
      selection: { providerId: "api", modelId: "model" },
      version: null,
      makeDefault: true,
    },
    "plan",
  );
  const admitted = listPromptPlans(bound, "p")[0]?.instruction;
  const edited = applyPromptLibraryChange(
    bound,
    {
      kind: "savePrompt",
      id: "prompt",
      title: "Review",
      folders: [],
      content: "Changed",
    },
    "unused",
  );
  assert.equal(admitted?.content, "Original");
  assert.equal(listPromptPlans(edited, "p")[0]?.instruction.content, "Changed");
});
