import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRemoteWorkspaceIdentity,
  emptySidebarOrganization,
  sidebarEntryKey,
  type LCodeTaskMeta,
  type SidebarEntryRef,
} from "@lcode/shared";
import { taskSidebarRef } from "@/features/sidebar/model/sidebarOrganization.js";
import { projectSidebarFocus, sidebarTaskSourceLabels } from "./sidebarFocusProjection.js";
import type { SidebarCatalogItem } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { attachTaskListRowActivity } from "@/features/conversation/transport/taskListRowActivity.js";
import { sidebarSectionTimeline } from "./sidebarSectionTimeline.js";
import { createSidebarProjectVisibility } from "./sidebarProjectVisibility.js";

test("lifecycle visibility distinguishes a shared base and combination from another Host", () => {
  const workspacePath = "/fixture/repo";
  const base = {
    id: "base",
    name: "Base",
    primaryFolderPath: workspacePath,
    sourceFolderPaths: [workspacePath],
  };
  const combination = { ...base, id: "project-combination:shared", baseProjectId: base.id };
  const remote = buildRemoteWorkspaceIdentity(workspacePath, { kind: "wsl", distro: "Fixture" });
  const tasks = [
    { workspacePath, taskId: "base" },
    { workspacePath, taskId: "combo", projectCombinationId: combination.id },
    { workspacePath, workspaceIdentity: remote, taskId: "remote" },
  ] as LCodeTaskMeta[];
  for (const [definitions, expected] of [
    [
      [{ ...base, archivedAt: 1 }, combination],
      ["combo", "remote"],
    ],
    [
      [base, { ...combination, sidebarHiddenAt: 1 }],
      ["base", "remote"],
    ],
  ] as const) {
    const visibility = createSidebarProjectVisibility(definitions, []);
    assert.equal(visibility.isScopeActive({ workspacePath }), true);
    assert.deepEqual(
      tasks.filter(visibility.isTaskActive).map(({ taskId }) => taskId),
      expected,
    );
  }
});

test("focus inherits container chats once, respects explicit placement and keeps original snapshot", () => {
  const origin = { workspacePath: "/fixture/repo" };
  const remote = {
    ...origin,
    workspaceIdentity: buildRemoteWorkspaceIdentity(origin.workspacePath, {
      kind: "ssh",
      host: "example.invalid",
      username: "fixture",
      port: 22,
    }),
  };
  const project: SidebarEntryRef = { kind: "project", ...origin };
  const tree: SidebarEntryRef = { kind: "worktree", origin: remote, bindingId: "tree" };
  const tasks = [
    { ...origin, taskId: "same" },
    { ...origin, taskId: "separate" },
    { ...remote, taskId: "same" },
  ] as LCodeTaskMeta[];
  const catalog: SidebarCatalogItem[] = tasks.map((task) => ({
    ref: taskSidebarRef(task),
    label: task.taskId,
    detail: "fixture",
    naturalParent: task.workspaceIdentity ? tree : project,
  }));
  const snapshot = {
    ...emptySidebarOrganization(),
    sections: [
      { id: "mixed", title: "混合", entries: [project, tree] },
      { id: "separate", title: "独立", entries: [taskSidebarRef(tasks[1]!)] },
      { id: "empty", title: "空分区", entries: [] },
    ],
  };
  const before = structuredClone(snapshot);
  const chats = projectSidebarFocus("chats", snapshot, catalog, tasks);
  assert.deepEqual(
    chats.sections.map(({ id }) => id),
    ["mixed", "separate", "empty"],
  );
  assert.deepEqual(
    chats.sections[0]!.entries.map(sidebarEntryKey),
    [taskSidebarRef(tasks[0]!), taskSidebarRef(tasks[2]!)].map(sidebarEntryKey),
  );
  assert.deepEqual(chats.sections[1]!.entries, [taskSidebarRef(tasks[1]!)]);
  assert.deepEqual(chats.chats, []);
  assert.deepEqual(
    projectSidebarFocus("projects", snapshot, catalog, tasks).sections.map((s) => s.entries),
    [[project], [], []],
  );
  assert.deepEqual(
    projectSidebarFocus("worktrees", snapshot, catalog, tasks).sections.map((s) => s.entries),
    [[tree], [], []],
  );
  assert.equal(projectSidebarFocus("all", snapshot, catalog, tasks).sections.length, 3);
  assert.deepEqual(snapshot, before);
  const archived = projectSidebarFocus(
    "all",
    snapshot,
    catalog,
    [],
    createSidebarProjectVisibility(
      [
        {
          id: "project",
          name: "Archived project",
          primaryFolderPath: origin.workspacePath,
          sourceFolderPaths: [origin.workspacePath],
          archivedAt: 1,
        },
      ],
      [],
    ),
  );
  assert.deepEqual(archived.sections[0]!.entries, [tree]);
  assert.deepEqual(archived.sections[1]!.entries, []);
  assert.deepEqual(snapshot, before, "archive must retain original placement for restoration");
  assert.equal(
    projectSidebarFocus("chats", emptySidebarOrganization(), catalog, [...tasks, tasks[0]!]).chats
      .length,
    3,
  );
  const labels = sidebarTaskSourceLabels([
    ...catalog,
    { ref: project, label: "项目", detail: "本地项目" },
    { ref: tree, label: "远程修复", detail: "远程工作树" },
  ]);
  assert.equal(labels.get(sidebarEntryKey(taskSidebarRef(tasks[2]!))), "远程修复 · 远程工作树");
});

test("chat focus sorts inherited slots across containers while direct tasks keep manual positions", () => {
  const origin = { workspacePath: "/fixture/repo" };
  const remote = {
    ...origin,
    workspaceIdentity: buildRemoteWorkspaceIdentity(origin.workspacePath, {
      kind: "ssh",
      host: "example.invalid",
      username: "fixture",
      port: 22,
    }),
  };
  const project: SidebarEntryRef = { kind: "project", ...origin };
  const tree: SidebarEntryRef = { kind: "worktree", origin: remote, bindingId: "tree" };
  const tasks = [
    { ...origin, taskId: "same", createdAt: 40, updatedAt: 10 },
    { ...origin, taskId: "anchor", createdAt: 50, updatedAt: 50 },
    { ...remote, taskId: "same", createdAt: 10, updatedAt: 40 },
    { ...origin, taskId: "second-anchor", createdAt: 60, updatedAt: 60 },
  ] as LCodeTaskMeta[];
  const catalog = tasks.map((task) => ({
    ref: taskSidebarRef(task),
    label: task.taskId,
    detail: "fixture",
    naturalParent: task.workspaceIdentity ? tree : project,
  }));
  const snapshot = {
    ...emptySidebarOrganization(),
    sections: [
      {
        id: "mixed",
        title: "Mixed",
        entries: [project, taskSidebarRef(tasks[1]!), tree, taskSidebarRef(tasks[3]!)],
      },
    ],
  };
  const before = structuredClone(snapshot);
  const updated = projectSidebarFocus("chats", snapshot, catalog, tasks, undefined, "updated");
  assert.deepEqual(updated.sections[0]!.entries, [
    taskSidebarRef(tasks[2]!),
    taskSidebarRef(tasks[1]!),
    taskSidebarRef(tasks[0]!),
    taskSidebarRef(tasks[3]!),
  ]);
  const created = projectSidebarFocus("chats", snapshot, catalog, tasks, undefined, "created");
  assert.deepEqual(created.sections[0]!.entries, [
    taskSidebarRef(tasks[0]!),
    taskSidebarRef(tasks[1]!),
    taskSidebarRef(tasks[2]!),
    taskSidebarRef(tasks[3]!),
  ]);
  const running = tasks.map((task, index) =>
    index === 0
      ? attachTaskListRowActivity(task, {
          phase: "running",
          lastActivityAt: 10,
          hasBackgroundWork: false,
        })
      : task,
  );
  assert.deepEqual(
    projectSidebarFocus("chats", snapshot, catalog, running, undefined, "updated").sections[0]!
      .entries,
    created.sections[0]!.entries,
  );
  assert.deepEqual(
    snapshot,
    before,
    "projection must never write time order into manual placement",
  );
  assert.deepEqual(updated.chats, [], "same task id on different identities must stay distinct");
});

test("date groups respect direct chat anchors and retain unique keys across repeated date buckets", () => {
  const now = new Date(2026, 10, 11, 12).getTime();
  const tasks = ["first", "direct", "second", "older"].map((taskId, index) => ({
    taskId,
    workspacePath: "/fixture/repo",
    createdAt: now,
    updatedAt: index === 3 ? now - 86400000 : now,
  })) as LCodeTaskMeta[];
  const refs = tasks.map(taskSidebarRef);
  const section = { id: "mixed", title: "Mixed", entries: refs };
  const byKey = new Map(tasks.map((task) => [sidebarEntryKey(taskSidebarRef(task)), task]));
  const placement = new Set([sidebarEntryKey(refs[1]!)]);
  const groups = sidebarSectionTimeline(section, byKey, placement, {
    dates: true,
    sortBy: "updated",
    locale: "zh-CN",
    now,
  });
  assert.deepEqual(
    groups.flatMap((group) => ("ref" in group ? [group.ref] : group.items.map(taskSidebarRef))),
    refs,
  );
  assert.deepEqual(
    groups.flatMap((group) => ("ref" in group ? [] : [group.label?.kind])),
    ["today", "today", "yesterday"],
  );
  const keys = groups.flatMap((group) => ("ref" in group ? [] : [group.key]));
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(
    sidebarSectionTimeline(section, byKey, placement, {
      dates: false,
      sortBy: "created",
      locale: "en-US",
      now,
    }).map((group) => ("ref" in group ? "anchor" : group.items.map((task) => task.taskId))),
    [["first"], "anchor", ["second", "older"]],
  );
});
