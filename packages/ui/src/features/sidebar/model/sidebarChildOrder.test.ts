import assert from "node:assert/strict";
import test from "node:test";
import { emptySidebarOrganization, sidebarEntryKey, type SidebarEntryRef } from "@lcode/shared";
import { applySidebarMutations } from "../../../../../services/src/domains/workspace-git/sidebar-organization/domain/transition.js";
import { sidebarChildReorder, orderSidebarChildTasks } from "./sidebarChildOrder.js";
import { invertSidebarMutations, taskSidebarRef } from "./sidebarOrganization.js";
import { sidebarChildTimeline } from "@/features/sidebar/tree/sidebarChildTimeline.js";
import type { LCodeTaskMeta } from "@lcode/shared";

const parent: SidebarEntryRef = { kind: "project", workspacePath: "/repo" };
const tree: SidebarEntryRef = {
  kind: "worktree",
  origin: { workspacePath: "/repo" },
  bindingId: "tree",
};
const task = (taskId: string, workspaceIdentity?: string) => ({
  taskId,
  workspacePath: "/repo",
  workspaceIdentity,
});
const tasks = [task("a"), task("b"), task("c"), task("same", "remote-a"), task("same", "remote-b")];
const refs = tasks.map(taskSidebarRef);
const remoteParent: SidebarEntryRef = {
  kind: "project",
  workspacePath: "/repo",
  workspaceIdentity: "remote-a",
};
const catalog = refs.map((ref, index) => ({
  ref,
  naturalParent: index < 3 ? parent : index === 3 ? remoteParent : tree,
}));

test("child ordering moves an adjacent row down and up without detaching tasks, supports undo", () => {
  const before = emptySidebarOrganization();
  const mutation = sidebarChildReorder(before, catalog, parent, [refs[0]!], refs[1]!, "after");
  assert.ok(mutation);
  assert.equal(mutation.type, "reorderRoot");
  const after = applySidebarMutations(before, [mutation]);
  assert.deepEqual(
    orderSidebarChildTasks(tasks.slice(0, 3), after.rootOrders).map((task) => task.taskId),
    ["b", "a", "c"],
  );
  assert.deepEqual(after.sections, []);
  const up = sidebarChildReorder(after, catalog, parent, [refs[0]!], refs[1]!, "before");
  assert.ok(up);
  assert.deepEqual(
    orderSidebarChildTasks(tasks.slice(0, 3), applySidebarMutations(after, [up]).rootOrders).map(
      (task) => task.taskId,
    ),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    applySidebarMutations(after, invertSidebarMutations(before, [mutation])).rootOrders,
    before.rootOrders,
  );
});

test("child order retains other scopes, unavailable references and siblings beyond a visible page", () => {
  const many = Array.from({ length: 25 }, (_, index) => task(`page-${index}`));
  const known = many.map(taskSidebarRef);
  const unavailable: SidebarEntryRef = {
    kind: "task",
    workspace: { workspacePath: "/offline" },
    taskId: "keep",
  };
  const before = { ...emptySidebarOrganization(), rootOrders: [refs[3]!, refs[4]!, unavailable] };
  const mutation = sidebarChildReorder(
    before,
    [...catalog, ...known.map((ref) => ({ ref, naturalParent: parent }))],
    parent,
    [known[0]!],
    known[1]!,
    "after",
  );
  assert.ok(mutation);
  const after = applySidebarMutations(before, [mutation]);
  assert.deepEqual(after.rootOrders.slice(0, 3), before.rootOrders);
  for (const ref of known)
    assert.ok(after.rootOrders.some((item) => sidebarEntryKey(item) === sidebarEntryKey(ref)));
  assert.equal(after.rootOrders.length, 31);
});

test("child drops reject cross identity, binding and explicit placement, keep multi-selection display order", () => {
  const before = emptySidebarOrganization();
  assert.equal(sidebarChildReorder(before, catalog, parent, [refs[3]!], refs[0]!, "before"), null);
  assert.equal(sidebarChildReorder(before, catalog, parent, [refs[4]!], refs[0]!, "before"), null);
  assert.equal(
    sidebarChildReorder(before, catalog, parent, [refs[0]!, tree], refs[1]!, "after"),
    null,
  );
  assert.equal(sidebarChildReorder(before, catalog, parent, [refs[0]!], refs[0]!, "after"), null);
  const placed = { ...before, sections: [{ id: "s", title: "S", entries: [refs[0]!] }] };
  assert.equal(sidebarChildReorder(placed, catalog, parent, [refs[0]!], refs[1]!, "after"), null);
  const mutation = sidebarChildReorder(
    before,
    catalog,
    parent,
    [refs[1]!, refs[0]!],
    refs[2]!,
    "after",
  );
  assert.ok(mutation);
  assert.deepEqual(
    orderSidebarChildTasks(
      tasks.slice(0, 3),
      applySidebarMutations(before, [mutation]).rootOrders,
    ).map((task) => task.taskId),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    orderSidebarChildTasks([tasks[2]!, tasks[0]!], [refs[0]!]).map((task) => task.taskId),
    ["a", "c"],
  );
});

test("manual child projection precedes pagination and suppresses date regrouping across activity updates", () => {
  const many = Array.from({ length: 25 }, (_, index) => ({
    ...task(`item-${index}`),
    createdAt: index,
    updatedAt: index * 86400000,
  })) as LCodeTaskMeta[];
  const last = taskSidebarRef(many[24]!);
  const groups = sidebarChildTimeline(many, parent, [last], {
    limit: 20,
    dates: true,
    sortBy: "updated",
    now: Date.now(),
    locale: "zh-CN",
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.label, null);
  assert.equal(groups[0]!.items[0]!.taskId, "item-24");
  assert.equal(groups[0]!.items.length, 20);
  assert.deepEqual(groups[0]!.naturalParent, parent);
  const changed = [{ ...many[0]!, updatedAt: Date.now() }, ...many.slice(1)];
  assert.equal(
    sidebarChildTimeline(changed, parent, [last], {
      limit: 20,
      dates: false,
      sortBy: "updated",
      now: Date.now(),
      locale: "zh-CN",
    })[0]!.items[0]!.taskId,
    "item-24",
  );
});
