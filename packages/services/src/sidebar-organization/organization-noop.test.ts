import assert from "node:assert/strict";
import { test } from "node:test";
import type { SidebarOrganizationRequest } from "@lcode/shared";
import { fixture } from "./testFixture.js";

test("reappending the last member retains revision, but a real move changes order", async (t) => {
  const { service } = await fixture(t);
  const origin = { workspacePath: "/project" };
  const first = { kind: "worktree" as const, origin, bindingId: "first" };
  const last = { kind: "worktree" as const, origin, bindingId: "last" };
  const { snapshot } = await service.apply({
    operationId: "initial-section",
    expectedRevision: 0,
    mutations: [{ type: "create", section: { id: "s", title: "Section", entries: [first, last] } }],
  });
  const request: SidebarOrganizationRequest = {
    operationId: "same-position",
    expectedRevision: snapshot.revision,
    mutations: [{ type: "move", sectionId: "s", entries: [last] }],
  };
  const receipt = { appliedRevision: snapshot.revision, snapshot };
  assert.deepEqual(await service.apply(request), { status: "applied", ...receipt });
  assert.deepEqual(await service.getOperationReceipt(request), receipt);
  const moved = await service.apply({
    operationId: "new-position",
    expectedRevision: snapshot.revision,
    mutations: [{ type: "move", sectionId: "s", entries: [first] }],
  });
  assert.equal(moved.snapshot.revision, snapshot.revision + 1);
  assert.deepEqual(moved.snapshot.sections[0]?.entries, [last, first]);
});
