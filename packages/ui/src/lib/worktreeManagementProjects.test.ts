import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity } from "@lcode/shared";
import { resolveWorktreeManagementProjects } from "./worktreeManagementProjects.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import type { WorktreeBinding } from "@lcode/services";

const tab: WorkspaceTabState = {
  id: "repo",
  kind: "workspace",
  workspacePath: "/repo",
  label: "repo",
};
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
