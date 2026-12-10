import assert from "node:assert/strict";
import { test } from "node:test";
import {
  emptySidebarOrganization,
  sidebarEntryKey,
  type SidebarEntryRef,
  type SidebarMutation,
} from "@lcode/shared";
import { applySidebarMutations } from "../../../../../services/src/domains/workspace-git/sidebar-organization/domain/transition.js";
import {
  invertSidebarMutations,
  normalizeSidebarSelection,
  rebaseSidebarSectionDraft,
  sidebarInsertionIndex,
  sidebarSectionMoveIndex,
} from "./sidebarOrganization.js";

const project: SidebarEntryRef = { kind: "project", workspacePath: "/repo" };
const tree: SidebarEntryRef = {
  kind: "worktree",
  origin: { workspacePath: "/repo" },
  bindingId: "binding",
};
const chat: SidebarEntryRef = {
  kind: "task",
  workspace: { workspacePath: "/repo" },
  taskId: "chat",
};

test("edit and move undo restore whole sections including source defaults and hidden entries", () => {
  const before = applySidebarMutations(emptySidebarOrganization(), [
    {
      type: "create",
      section: { id: "a", title: "A", entries: [project, chat], defaultTargetRef: project },
    },
    { type: "create", section: { id: "b", title: "B", entries: [tree] } },
  ]);
  for (const mutations of [
    [
      {
        type: "editSection",
        sectionId: "b",
        title: "Edited",
        entries: [tree, project],
        defaultTargetRef: project,
      },
    ],
    [{ type: "move", entries: [project], sectionId: "b" }],
  ] satisfies SidebarMutation[][]) {
    const restored = applySidebarMutations(
      applySidebarMutations(before, mutations),
      invertSidebarMutations(before, mutations),
    );
    assert.deepEqual(restored.sections, before.sections);
  }
});
test("selection does not mistake a real worktree chat for the project's natural child", () => {
  const parents = new Map([[sidebarEntryKey(chat), sidebarEntryKey(tree)]]);
  assert.deepEqual(normalizeSidebarSelection([project, chat], [], parents), [project, chat]);
  assert.deepEqual(normalizeSidebarSelection([tree, chat], [], parents), [tree]);
  assert.deepEqual(normalizeSidebarSelection([project, chat]), [project]);
  assert.deepEqual(normalizeSidebarSelection([project, chat], [chat]), [project, chat]);
});
test("split undo restores the original placement using inverse commands", () => {
  const before = applySidebarMutations(emptySidebarOrganization(), [
    {
      type: "create",
      section: { id: "original", title: "Original", entries: [project, tree, chat] },
    },
  ]);
  const mutations: SidebarMutation[] = [
    { type: "create", section: { id: "split", title: "Split", entries: [] } },
    { type: "move", entries: [tree, chat], sectionId: "split" },
  ];
  const after = applySidebarMutations(before, mutations);
  const restored = applySidebarMutations(after, invertSidebarMutations(before, mutations));
  assert.deepEqual(restored.sections, before.sections);
});
test("dissolve undo preserves mixed references and original section order", () => {
  const before = applySidebarMutations(emptySidebarOrganization(), [
    { type: "create", section: { id: "s", title: "Section", entries: [project, tree, chat] } },
  ]);
  const mutation: SidebarMutation[] = [{ type: "remove", sectionId: "s" }];
  assert.deepEqual(
    applySidebarMutations(
      applySidebarMutations(before, mutation),
      invertSidebarMutations(before, mutation),
    ).sections,
    before.sections,
  );
});
test("dropping an earlier item before a later item uses the order after removing dragged entries", () => {
  const entries = [project, tree, chat];
  assert.equal(sidebarInsertionIndex(entries, [project], chat), 1);
  assert.equal(sidebarInsertionIndex(entries, [chat], project), 0);
  assert.equal(sidebarInsertionIndex(entries, [project], project), null);
});

test("focused section moves use visible neighbors while preserving hidden sections", () => {
  const sections = ["hidden-first", "a", "hidden-middle", "b", "hidden-last"].map((id) => ({ id }));
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "b", "up"), 1);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "a", "down"), 3);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "b", "top"), 1);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "a", "bottom"), 3);
  for (const direction of ["up", "down", "top", "bottom"] as const)
    assert.equal(sidebarSectionMoveIndex(sections, ["b"], "b", direction), null);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "a", "up"), null);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "b", "down"), null);
  assert.equal(sidebarSectionMoveIndex(sections, ["a", "b"], "hidden-middle", "up"), null);
  const before = {
    ...emptySidebarOrganization(),
    sections: sections.map((section) => ({ ...section, title: section.id, entries: [] })),
  };
  const after = applySidebarMutations(before, [
    {
      type: "reorder",
      sectionId: "b",
      index: sidebarSectionMoveIndex(sections, ["a", "b"], "b", "up")!,
    },
  ]);
  assert.deepEqual(
    after.sections.map((section) => section.id),
    ["hidden-first", "b", "a", "hidden-middle", "hidden-last"],
  );
});

test("renaming a section preserves the latest membership, order and default", () => {
  const base = {
    id: "review",
    title: "Before",
    entries: [project, tree],
    defaultTargetRef: project,
  };
  const latest = { ...base, entries: [tree, chat, project], defaultTargetRef: tree };
  const result = rebaseSidebarSectionDraft(base, { ...base, title: "Renamed" }, latest, {
    defaultTargetEdited: false,
  });
  assert.deepEqual(result, { ...latest, title: "Renamed" });
});

test("section draft reapplies explicit order and membership while retaining concurrent additions", () => {
  const remoteAdded: SidebarEntryRef = { ...chat, taskId: "remote-added" };
  const localAdded: SidebarEntryRef = { ...chat, taskId: "local-added" };
  const base = {
    id: "review",
    title: "Before",
    entries: [project, tree, chat],
    defaultTargetRef: project,
  };
  const draft = { ...base, entries: [tree, project, localAdded], defaultTargetRef: tree };
  const latest = { ...base, title: "Elsewhere", entries: [project, remoteAdded, tree, chat] };
  const result = rebaseSidebarSectionDraft(base, draft, latest, { defaultTargetEdited: true });
  assert.deepEqual(result, {
    ...latest,
    entries: [tree, remoteAdded, project, localAdded],
    defaultTargetRef: tree,
  });

  const nowMissingTree = { ...latest, entries: [project, remoteAdded, chat] };
  const afterRemoval = rebaseSidebarSectionDraft(base, draft, nowMissingTree, {
    defaultTargetEdited: true,
  });
  assert.deepEqual(afterRemoval, {
    id: nowMissingTree.id,
    title: nowMissingTree.title,
    entries: [project, remoteAdded, localAdded],
    defaultTargetRef: project,
  });
});

test("a draft append preserves a concurrent reorder and never duplicates an already added entry", () => {
  const base = { id: "review", title: "Before", entries: [project, tree] };
  const draft = { ...base, entries: [project, tree, chat] };
  const latest = { ...base, entries: [tree, chat, project] };
  assert.deepEqual(
    rebaseSidebarSectionDraft(base, draft, latest, { defaultTargetEdited: false }),
    latest,
  );
});

test("implicit default removal retains a concurrent replacement, while explicit clearing wins", () => {
  const base = {
    id: "review",
    title: "Section",
    entries: [project, tree],
    defaultTargetRef: project,
  };
  const latest = { ...base, defaultTargetRef: tree };
  const implicit = { id: base.id, title: base.title, entries: [tree] };
  const explicit = { ...base, defaultTargetRef: undefined };
  assert.deepEqual(
    rebaseSidebarSectionDraft(base, implicit, latest, { defaultTargetEdited: false }),
    { ...implicit, defaultTargetRef: tree },
  );
  const result = rebaseSidebarSectionDraft(base, explicit, latest, { defaultTargetEdited: true });
  assert.equal(result.defaultTargetRef, undefined);
  assert.deepEqual(result.entries, [project, tree]);
});
