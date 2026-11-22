import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  listPromptGroups,
  listPromptPlans,
  readProjectPromptPolicy,
  promptRunInstructionSchema,
} from "./promptManagement.js";

test("two-level groups support empty groups and preserve prompt identity across rename", () => {
  const empty = applyPromptLibraryChange(
    emptyPromptLibrary(),
    { kind: "saveGroup", name: "Review" },
    "unused",
  );
  assert.deepEqual(listPromptGroups(empty, "")[0]?.prompts, []);
  const legacy = applyPromptLibraryChange(
    empty,
    {
      kind: "savePrompt",
      project: "project",
      title: "Check",
      folders: ["Provider", "Model"],
      content: "Inspect the diff.",
    },
    "prompt",
  );
  const bound = applyPromptLibraryChange(
    legacy,
    {
      kind: "savePlan",
      project: "project",
      promptId: "prompt",
      title: "Review",
      selection: { providerId: "api", modelId: "m" },
      version: 1,
      makeDefault: true,
    },
    "plan",
  );
  assert.deepEqual(listPromptGroups(bound, "project").find((group) => group.project)?.folders, [
    "Provider",
    "Model",
  ]);
  const renamed = applyPromptLibraryChange(
    bound,
    {
      kind: "saveGroup",
      project: "project",
      previousFolders: ["Provider", "Model"],
      name: "Code review",
    },
    "unused",
  );
  assert.equal(
    listPromptGroups(renamed, "project").find((group) => group.project)?.prompts[0]?.id,
    "prompt",
  );
  assert.equal(listPromptPlans(renamed, "project")[0]?.instruction.version, 1);
  const removed = applyPromptLibraryChange(
    renamed,
    {
      kind: "deleteGroup",
      project: "project",
      folders: ["Code review"],
    },
    "unused",
  );
  assert.equal(listPromptGroups(removed, "project").length, 1);
  assert.equal(removed.prompts[0]?.archived, true);
  assert.deepEqual(listPromptPlans(removed, "project"), []);
});

test("automatic prompt applications are enabled by default and scoped by project identity", () => {
  const initial = emptyPromptLibrary();
  const disabled = applyPromptLibraryChange(
    initial,
    {
      kind: "setProjectPromptAutoApply",
      project: "remote-a",
      enabled: false,
    },
    "unused",
  );
  assert.deepEqual(readProjectPromptPolicy(initial, "remote-a"), {
    enabled: true,
    instruction: null,
  });
  assert.equal(readProjectPromptPolicy(disabled, "remote-a").enabled, false);
  assert.equal(readProjectPromptPolicy(disabled, "remote-b").enabled, true);
});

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
