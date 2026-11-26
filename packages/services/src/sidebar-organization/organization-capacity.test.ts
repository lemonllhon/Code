import assert from "node:assert/strict";
import { test } from "node:test";
import { SIDEBAR_SECTION_LIMIT, type SidebarMutation } from "@lcode/shared";
import { fixture } from "./testFixture.js";

test("section capacity is a definitive rejection and does not block existing edits", async (t) => {
  const { service } = await fixture(t);
  const { snapshot } = await service.apply({
    operationId: "fill",
    expectedRevision: 0,
    mutations: Array.from({ length: SIDEBAR_SECTION_LIMIT }, (_, i) => ({
      type: "create" as const,
      section: { id: `s${i}`, title: `Section ${i}`, entries: [] },
    })),
  });
  const overflow = {
    type: "create",
    section: { id: "overflow", title: "Overflow", entries: [] },
  } satisfies SidebarMutation;
  const request = {
    operationId: "overflow",
    expectedRevision: snapshot.revision,
    mutations: [{ type: "rename" as const, sectionId: "s0", title: "Must roll back" }, overflow],
  };
  assert.deepEqual(await service.apply(request), {
    status: "rejected",
    reason: "section-limit",
    snapshot,
  });
  assert.equal(await service.getOperationReceipt(request), null);
  assert.deepEqual(await service.getSnapshot(), snapshot);
  const edited = await service.apply({
    operationId: "edit-at-capacity",
    expectedRevision: snapshot.revision,
    mutations: [{ type: "rename", sectionId: "s0", title: "Edited" }],
  });
  assert.equal(edited.status, "applied");
  assert.equal(edited.snapshot.sections[0]?.title, "Edited");
  assert.equal(edited.snapshot.sections.length, SIDEBAR_SECTION_LIMIT);
  const replaced = await service.apply({
    operationId: "replace-at-capacity",
    expectedRevision: edited.snapshot.revision,
    mutations: [overflow, { type: "remove", sectionId: "s1" }],
  });
  assert.equal(replaced.status, "applied");
  assert.equal(replaced.snapshot.sections.length, SIDEBAR_SECTION_LIMIT);
  assert.equal(replaced.snapshot.sections.at(-1)?.id, "overflow");
});
