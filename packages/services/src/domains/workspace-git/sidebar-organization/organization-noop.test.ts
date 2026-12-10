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

test("root order compares each kind independently and records no-op receipts", async (t) => {
  const { service } = await fixture(t);
  const origin = { workspacePath: "/first" };
  const first = { kind: "project" as const, ...origin };
  const second = { kind: "project" as const, workspacePath: "/second" };
  const tree = {
    kind: "worktree" as const,
    origin,
    bindingId: "first-tree",
  };
  const { snapshot } = await service.apply({
    operationId: "initial-root-orders",
    expectedRevision: 0,
    mutations: [
      { type: "reorderRoot", kind: "project", entries: [first, second] },
      { type: "reorderRoot", kind: "worktree", entries: [tree] },
    ],
  });
  assert.deepEqual(snapshot.rootOrders, [first, second, tree]);
  const request: SidebarOrganizationRequest = {
    operationId: "same-root-order",
    expectedRevision: snapshot.revision,
    mutations: [{ type: "reorderRoot", kind: "project", entries: [first, second] }],
  };
  const receipt = { appliedRevision: snapshot.revision, snapshot };
  assert.deepEqual(await service.apply(request), { status: "applied", ...receipt });
  assert.deepEqual(await service.getOperationReceipt(request), receipt);
  const changed = await service.apply({
    ...request,
    operationId: "new-root-order",
    mutations: [{ type: "reorderRoot", kind: "project", entries: [second, first] }],
  });
  assert.equal(changed.snapshot.revision, snapshot.revision + 1);
  assert.deepEqual(
    changed.snapshot.rootOrders.filter(({ kind }) => kind === "project"),
    [second, first],
  );
  assert.deepEqual(
    changed.snapshot.rootOrders.filter(({ kind }) => kind === "worktree"),
    [tree],
  );
});
