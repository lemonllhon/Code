import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  resolveWorktreeManagementProjects,
  resolveWorktreeManagementScopes,
  filterManagementExecutionSets,
  findWorktreeManagementProject,
} from "./worktreeManagementProjects.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { WorktreeBinding } from "@lcode/services";
import type { SidebarExecutionSetEntry } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";

const tab: WorkspaceTabState = {
  id: "repo",
  kind: "workspace",
  workspacePath: "/repo",
  label: "repo",
};
test("explicit project IDs survive overlapping directories without crossing environment identity", () => {
  const root = {
    ...tab,
    localProjectId: "suite",
    members: [
      { ...tab, localProjectId: "suite" },
      { ...tab, workspacePath: "/api", localProjectId: "suite" },
    ],
  };
  const independent = {
    ...tab,
    workspacePath: "/api",
    localProjectId: "api",
    members: [{ ...tab, workspacePath: "/api", localProjectId: "api" }],
  };
  const projects = [root, independent];
  assert.equal(findWorktreeManagementProject(projects, independent.members[0]!), independent);
  assert.equal(
    findWorktreeManagementProject(projects, {
      ...independent.members[0]!,
      workspaceIdentity: "other-host",
    }),
    undefined,
  );
  assert.equal(
    findWorktreeManagementProject(projects, {
      ...independent.members[0]!,
      localProjectId: "removed",
    }),
    undefined,
  );
  const entry = {
    origin: root,
    snapshot: { projectContext: { projectId: "suite", members: [{ sourcePath: "/api" }] } },
  } as unknown as SidebarExecutionSetEntry;
  assert.deepEqual(filterManagementExecutionSets([entry], independent, false), []);
  assert.deepEqual(filterManagementExecutionSets([entry], independent, true), [entry]);
});
test("unscoped worktree navigation skips project combinations and prefers base project with matching primary folder", () => {
  const combination = {
    ...tab,
    id: "combo-plugins",
    workspacePath: "E:\\Biancheng\\Ai\\plugins",
    localProjectId: "project-combination:plugins",
    members: [
      {
        ...tab,
        workspacePath: "E:\\Biancheng\\Ai\\plugins",
        localProjectId: "project-combination:plugins",
      },
      {
        ...tab,
        workspacePath: "E:\\Biancheng\\Ai\\zcode-full",
        localProjectId: "project-combination:plugins",
      },
    ],
  };
  const multiBase = {
    ...tab,
    id: "suite",
    workspacePath: "E:\\Biancheng\\Ai\\plugins",
    localProjectId: "base-suite",
    members: [
      { ...tab, workspacePath: "E:\\Biancheng\\Ai\\plugins", localProjectId: "base-suite" },
      { ...tab, workspacePath: "E:\\Biancheng\\Ai\\zcode-full", localProjectId: "base-suite" },
    ],
  };
  const lcodeBase = {
    ...tab,
    id: "lcode",
    workspacePath: "E:\\Biancheng\\Ai\\zcode-full",
    localProjectId: "base-lcode",
    members: [
      { ...tab, workspacePath: "E:\\Biancheng\\Ai\\zcode-full", localProjectId: "base-lcode" },
    ],
  };
  const projects = [combination, multiBase, lcodeBase];
  assert.equal(
    findWorktreeManagementProject(projects, { workspacePath: "e:/Biancheng/Ai/zcode-full" }),
    lcodeBase,
  );
  assert.equal(
    findWorktreeManagementProject(projects, {
      workspacePath: "E:\\Biancheng\\Ai\\zcode-full",
      localProjectId: "project-combination:plugins",
    }),
    combination,
  );
});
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
