import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  promptRunInstructionSchema,
} from "./promptManagement.js";
import { listPromptGroups, listPromptPlans, readProjectPromptPolicy } from "./promptResolution.js";

const api = { providerId: "api", modelId: "model" };
const oauth = { providerId: "oauth", modelId: "model" };
const unmatched = { providerId: "oauth", modelId: "other-model" };

test("one binding shares a legacy prompt across projects and updates only its own matches", () => {
  const library = applyPromptLibraryChange(
    emptyPromptLibrary(),
    {
      kind: "savePrompt",
      project: "a",
      title: "Review",
      folders: [],
      content: "Check the diff.",
    },
    "review",
  );
  const single = applyPromptLibraryChange(
    library,
    {
      kind: "savePlan",
      project: "a",
      promptId: "review",
      title: "Review",
      selection: api,
      version: 1,
      makeDefault: true,
    },
    "existing",
  );
  const change = {
    kind: "savePlanProjects",
    promptId: "review",
    title: "Review",
    selection: api,
    version: 1,
    projects: ["a", "b"],
    expectedPlans: single.plans,
  } as const;
  const shared = applyPromptLibraryChange(single, { ...change, projects: ["a", "b"] }, "new");
  assert.equal(shared.revision, single.revision + 1);
  assert.equal(shared.prompts.length, 1);
  assert.equal(readProjectPromptPolicy(shared, "a", api).instruction?.planId, "existing");
  assert.equal(readProjectPromptPolicy(shared, "b", api).instruction?.content, "Check the diff.");
  assert.equal(readProjectPromptPolicy(shared, "c", api).instruction, null);
  assert.equal(readProjectPromptPolicy(shared, "a", oauth).instruction, null);
  const savedB = shared.plans.find((plan) => plan.project === "b");
  const restricted = applyPromptLibraryChange(
    shared,
    {
      ...change,
      expectedPlans: shared.plans,
      projects: ["b"],
    },
    "unused",
  );
  assert.deepEqual(restricted.plans, [savedB]);
  assert.throws(
    () =>
      applyPromptLibraryChange(
        restricted,
        {
          ...change,
          expectedPlans: shared.plans,
          projects: [],
        },
        "unused",
      ),
    /binding changed/i,
  );
  const removed = applyPromptLibraryChange(
    restricted,
    {
      ...change,
      expectedPlans: restricted.plans,
      projects: [],
    },
    "unused",
  );
  assert.deepEqual(removed.plans, []);
});

test("one unavailable project binding rejects the entire multi-project update", () => {
  const prompt = applyPromptLibraryChange(
    emptyPromptLibrary(),
    {
      kind: "savePrompt",
      title: "Review",
      folders: [],
      content: "Check the diff.",
    },
    "review",
  );
  const library = applyPromptLibraryChange(
    prompt,
    {
      kind: "savePlan",
      project: "occupied",
      promptId: "review",
      title: "Previous",
      selection: api,
      version: null,
      makeDefault: false,
    },
    "existing",
  );
  assert.throws(
    () =>
      applyPromptLibraryChange(
        library,
        {
          kind: "savePlanProjects",
          promptId: "review",
          title: "New",
          selection: api,
          version: 1,
          projects: ["available", "occupied"],
          expectedPlans: [],
        },
        "unused",
      ),
    /already bound/i,
  );
  assert.equal(readProjectPromptPolicy(library, "available", api).instruction, null);
  assert.equal(readProjectPromptPolicy(library, "occupied", api).instruction?.planId, "existing");
});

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
  assert.deepEqual(readProjectPromptPolicy(initial, "remote-a", api), {
    enabled: true,
    instruction: null,
  });
  assert.equal(readProjectPromptPolicy(disabled, "remote-a", api).enabled, false);
  assert.equal(readProjectPromptPolicy(disabled, "remote-b", api).enabled, true);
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
    readProjectPromptPolicy(edited, "remote-a", oauth).instruction?.content,
    "Version one",
  );
  assert.equal(readProjectPromptPolicy(edited, "remote-a", api).instruction, null);
  assert.equal(
    promptRunInstructionSchema.safeParse({
      ...listPromptPlans(edited, "remote-a")[0]?.instruction,
      token: "unexpected",
    }).success,
    false,
  );
});

test("project bindings distinguish provider connections and take precedence over both fallback modes", () => {
  const project = "project";
  let library = emptyPromptLibrary();
  const update = (change: Parameters<typeof applyPromptLibraryChange>[1], id = "unused") => {
    library = applyPromptLibraryChange(library, change, id);
  };
  for (const name of ["Review API", "Review OAuth", "Review group"]) {
    update({ kind: "savePrompt", title: name, folders: ["Reviews"], content: name }, name);
  }
  for (const [selection, promptId] of [
    [api, "Review API"],
    [oauth, "Review OAuth"],
  ] as const) {
    update(
      {
        kind: "savePlan",
        project,
        promptId,
        title: promptId,
        selection,
        version: null,
        makeDefault: false,
      },
      selection.providerId,
    );
  }
  assert.throws(() =>
    update(
      {
        kind: "savePlan",
        project,
        promptId: "Review OAuth",
        title: "Duplicate",
        selection: api,
        version: null,
        makeDefault: false,
      },
      "duplicate",
    ),
  );
  const resolve = (selection: typeof api) =>
    readProjectPromptPolicy(library, project, selection).instruction;
  assert.equal(resolve(api)?.content, "Review API");
  assert.equal(resolve(oauth)?.content, "Review OAuth");
  assert.equal(resolve(unmatched), null);

  update({
    kind: "setProjectPromptFallback",
    project,
    fallback: { kind: "prompt", promptId: "Review API" },
  });
  assert.equal(resolve(unmatched)?.content, "Review API");
  assert.deepEqual(resolve(unmatched)?.selection, unmatched);
  assert.equal(resolve(oauth)?.content, "Review OAuth");
  assert.equal(readProjectPromptPolicy(library, "other-project", api).instruction, null);

  update({
    kind: "saveGroup",
    previousFolders: ["Reviews"],
    name: "Reviews",
    defaultPromptId: "Review group",
  });
  update({
    kind: "setProjectPromptFallback",
    project,
    fallback: { kind: "group", folders: ["Reviews"] },
  });
  assert.equal(resolve(unmatched)?.content, "Review group");
  assert.equal(resolve(api)?.content, "Review API");
  update({ kind: "saveGroup", previousFolders: ["Reviews"], name: "Code Review" });
  assert.equal(resolve(unmatched)?.content, "Review group");

  update({
    kind: "savePrompt",
    id: "Review group",
    title: "Review group",
    folders: [],
    content: "Moved out of the group",
  });
  assert.equal(resolve(unmatched), null);
  assert.equal(
    listPromptGroups(library, project).find((group) => group.folders[0] === "Code Review")
      ?.defaultPromptId,
    undefined,
  );

  update({
    kind: "setProjectPromptFallback",
    project,
    fallback: { kind: "prompt", promptId: "Review group" },
  });
  assert.equal(resolve(unmatched)?.content, "Moved out of the group");
  update({ kind: "archivePrompt", id: "Review group" });
  assert.equal(resolve(unmatched), null);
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

test("deleting a prompt version redirects its pinned bindings and never reuses an admitted version", () => {
  const input = {
    kind: "savePrompt",
    title: "Review",
    folders: [],
    content: "First",
  } as const;
  const apply = (
    library: ReturnType<typeof emptyPromptLibrary>,
    change: Parameters<typeof applyPromptLibraryChange>[1],
  ) => applyPromptLibraryChange(library, change, "review");
  const first = apply(emptyPromptLibrary(), { ...input, folders: [] });
  const second = apply(first, { ...input, folders: [], id: "review", content: "Second" });
  const pinned = applyPromptLibraryChange(
    second,
    {
      kind: "savePlan",
      project: "p",
      promptId: "review",
      title: "API",
      selection: api,
      version: 2,
      makeDefault: false,
    },
    "binding",
  );
  const admitted = readProjectPromptPolicy(pinned, "p", api).instruction;
  const removed = apply(pinned, { kind: "deletePromptVersion", id: "review", version: 2 });
  assert.equal(removed.plans[0]?.version, null);
  assert.equal(readProjectPromptPolicy(removed, "p", api).instruction?.content, "First");
  assert.equal(admitted?.content, "Second");
  assert.throws(() => apply(removed, { kind: "deletePromptVersion", id: "review", version: 1 }));
  const updated = apply(removed, { ...input, folders: [], id: "review", content: "Third" });
  assert.equal(updated.prompts[0]?.versions.at(-1)?.version, 3);
});
