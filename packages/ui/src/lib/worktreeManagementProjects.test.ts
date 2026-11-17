import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  resolveWorktreeManagementProjects,
  resolveWorktreeManagementScopes,
  filterManagementExecutionSets,
} from "./worktreeManagementProjects.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import type { WorktreeBinding } from "@lcode/services";
import type { SidebarExecutionSetEntry } from "@/hooks/useSidebarExecutionSets.js";

const tab: WorkspaceTabState = {
  id: "repo",
  kind: "workspace",
  workspacePath: "/repo",
  label: "repo",
};
test("workset management filters plans independently of bindings and preserves member identities", () => {
  const local = {
    origin: tab,
    snapshot: { projectContext: { members: [{ sourcePath: "/api" }] } },
  } as SidebarExecutionSetEntry;
  const remote = {
    origin: { ...tab, workspaceIdentity: "remote:repo" },
    snapshot: {
      projectContext: { members: [{ sourcePath: "/api", workspaceIdentity: "remote:api" }] },
    },
  } as SidebarExecutionSetEntry;
  assert.deepEqual(filterManagementExecutionSets([local, remote], tab, false), [local]);
  assert.deepEqual(
    filterManagementExecutionSets([local, remote], { ...tab, workspacePath: "/api" }, false),
    [local],
  );
  assert.deepEqual(
    filterManagementExecutionSets(
      [local, remote],
      { ...tab, workspacePath: "/api", workspaceIdentity: "remote:api" },
      false,
    ),
    [remote],
  );
  assert.deepEqual(filterManagementExecutionSets([local, remote], tab, true), [local, remote]);
});
test("saved multi-directory projects are selectable without open tabs or worktrees", () => {
  const settings = appSettingsSchema.parse({
    projectDefinitions: {
      version: 1,
      projects: [
        {
          id: "suite",
          name: "Atlas suite",
          primaryFolderPath: "/repo",
          sourceFolderPaths: ["/repo", "/api", "/edge"],
        },
        {
          id: "saved",
          name: "Saved",
          primaryFolderPath: "/saved",
          sourceFolderPaths: ["/saved"],
          sidebarHiddenAt: 1,
        },
        {
          id: "archived",
          name: "Archived",
          primaryFolderPath: "/archived",
          sourceFolderPaths: ["/archived"],
          archivedAt: 1,
        },
      ],
    },
  });
  const projects = resolveWorktreeManagementProjects(settings, [
    tab,
    { ...tab, id: "old", workspacePath: "/archived" },
  ]);
  assert.deepEqual(
    projects.map((item) => item.label),
    ["Atlas suite", "Saved"],
  );
  assert.deepEqual(
    projects[0]!.members.map((item) => item.workspacePath),
    ["/repo", "/api", "/edge"],
  );
  assert.equal(projects[0]!.members[0]!.id, tab.id);
  const reread = resolveWorktreeManagementProjects(
    settings,
    [tab],
    [
      {
        origin: { ...tab, workspacePath: "/api", localProjectId: "suite", label: "api" },
        binding: {
          id: "tree",
          originalWorkspacePath: "/api",
          workspacePath: "/trees/api",
          checkoutPath: "/trees/api",
        } as WorktreeBinding,
      },
    ],
  );
  assert.deepEqual(
    reread.map((item) => item.label),
    ["Atlas suite", "Saved"],
    "member readbacks must not duplicate the project option",
  );
});

test("member identities and detached worktree origins never collapse into the same path", () => {
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/repo", {
    kind: "ssh",
    host: "fixture.invalid",
    username: "fixture",
  });
  const settings = appSettingsSchema.parse({
    projectDefinitions: {
      version: 1,
      projects: [
        { id: "local", name: "Local", primaryFolderPath: "/repo", sourceFolderPaths: ["/repo"] },
        {
          id: "remote",
          name: "Remote",
          primaryFolderPath: "/repo",
          workspaceIdentity,
          sourceFolderPaths: ["/repo", "/api"],
        },
      ],
    },
  });
  const projects = resolveWorktreeManagementProjects(settings, [
    tab,
    { ...tab, id: "remote", workspaceIdentity, remoteSessionId: "attachment" },
  ]);
  assert.equal(projects.length, 2);
  assert.equal(projects[1]!.members[0]!.remoteSessionId, "attachment");
  assert.ok(projects[1]!.members[1]!.workspaceIdentity?.includes("/api"));
  assert.equal(projects[1]!.members[1]!.remoteSessionId, "attachment");
});

test("directory and Host filters share the exact connected attachment and deduplicate members", () => {
  const local = {};
  const remote = {};
  const members = [
    tab,
    { ...tab, workspacePath: "/api", id: "api" },
    { ...tab, workspacePath: "/saved", id: "saved" },
    { ...tab, workspaceIdentity: "remote-repo", id: "remote" },
    { ...tab, workspacePath: "/remote-api", workspaceIdentity: "remote-api", id: "remote-api" },
    { ...tab, workspaceIdentity: "offline-repo", id: "offline" },
  ];
  const lookup = new Map([
    ["/repo", { services: local }],
    ["/api", { services: local }],
    ["/saved", { services: local }],
    ["remote-repo", { services: remote }],
    ["remote-api", { services: remote }],
  ]);
  assert.deepEqual(resolveWorktreeManagementScopes(members, tab, false, lookup), [tab]);
  assert.deepEqual(
    resolveWorktreeManagementScopes([...members, tab], tab, true, lookup),
    members.slice(0, 3),
  );
  assert.deepEqual(
    resolveWorktreeManagementScopes(members, members[3], true, lookup),
    members.slice(3, 5),
  );
  assert.deepEqual(resolveWorktreeManagementScopes(members, members[5], true, lookup), [
    members[5],
  ]);
});
