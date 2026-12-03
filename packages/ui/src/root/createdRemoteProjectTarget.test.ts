import assert from "node:assert/strict";
import test from "node:test";
import {
  appSettingsSchema,
  buildRemoteWorkspaceIdentity,
  projectCombinationId,
} from "@lcode/shared";
import {
  planRemoteProjectDialogTabOpen,
  resolveCreatedRemoteProjectTarget,
} from "./createdRemoteProjectTarget.js";

const remoteTarget = {
  kind: "ssh" as const,
  host: "dev.example.invalid",
  username: "alice",
  port: 22,
};
const remoteIdentity = buildRemoteWorkspaceIdentity("/data/home/alice/app", remoteTarget);
const baseSettings = appSettingsSchema.parse({
  remoteDevices: {
    version: 1,
    devices: [
      {
        id: "dev-1",
        name: "Linux Dev",
        revision: 1,
        target: remoteTarget,
      },
    ],
  },
  projectDefinitions: {
    version: 1,
    projects: [
      {
        id: "base-remote",
        name: "Base Remote",
        primaryFolderPath: "/data/home/alice/app",
        sourceFolderPaths: ["/data/home/alice/app"],
        workspaceIdentity: remoteIdentity,
      },
      {
        id: projectCombinationId("combo-1"),
        baseProjectId: "base-remote",
        name: "Combo Remote",
        primaryFolderPath: "/data/home/alice/app",
        sourceFolderPaths: ["/data/home/alice/app", "/data/home/alice/api"],
        workspaceIdentity: remoteIdentity,
      },
    ],
  },
});

test("resolveCreatedRemoteProjectTarget preserves combination projectId and primary member path", () => {
  const result = resolveCreatedRemoteProjectTarget(baseSettings, {
    projectId: "combo-1",
    allowSharedPrimary: true,
    name: "Combo Remote",
    sourceFolderPaths: ["/data/home/alice/api", "/data/home/alice/app"],
    workspaceIdentity: remoteIdentity,
    primaryMemberId: "m-primary",
    members: [
      {
        id: "m-secondary",
        path: "/data/home/alice/api",
        label: "",
        role: "",
        description: "",
        enabled: true,
        source: {
          kind: "remote",
          deviceId: "dev-1",
          workspaceIdentity: buildRemoteWorkspaceIdentity("/data/home/alice/api", remoteTarget),
        },
      },
      {
        id: "m-primary",
        path: "/data/home/alice/app",
        label: "",
        role: "",
        description: "",
        enabled: true,
        source: { kind: "remote", deviceId: "dev-1", workspaceIdentity: remoteIdentity },
      },
    ],
  });
  assert.equal(result.profile.id, "dev-1");
  assert.equal(result.primaryFolderPath, "/data/home/alice/app");
  assert.equal(result.localProjectId, projectCombinationId("combo-1"));
});

test("planRemoteProjectDialogTabOpen creates independent combination tab reusing live base session", () => {
  const comboId = projectCombinationId("combo-1");
  const decision = planRemoteProjectDialogTabOpen({
    tabs: [
      {
        workspacePath: "/data/home/alice/app",
        workspaceIdentity: remoteIdentity,
        remoteSessionId: "sess-base",
        localProjectId: "base-remote",
      },
    ],
    canonicalPath: "/data/home/alice/app",
    workspaceIdentity: remoteIdentity,
    localProjectId: comboId,
  });
  assert.deepEqual(decision, {
    kind: "merge",
    remoteSessionId: "sess-base",
    localProjectId: comboId,
  });

  // Selecting the exact existing combination tab activates it instead of duplicating.
  const exact = planRemoteProjectDialogTabOpen({
    tabs: [
      {
        workspacePath: "/data/home/alice/app",
        workspaceIdentity: remoteIdentity,
        remoteSessionId: "sess-base",
        localProjectId: "base-remote",
      },
      {
        workspacePath: "/data/home/alice/app",
        workspaceIdentity: remoteIdentity,
        remoteSessionId: "sess-base",
        localProjectId: comboId,
      },
    ],
    canonicalPath: "/data/home/alice/app",
    workspaceIdentity: remoteIdentity,
    localProjectId: comboId,
  });
  assert.deepEqual(exact, { kind: "activate", localProjectId: comboId });

  // Disconnected tab requires binding the newly opened session.
  const disconnected = planRemoteProjectDialogTabOpen({
    tabs: [
      {
        workspacePath: "/data/home/alice/app",
        workspaceIdentity: remoteIdentity,
        localProjectId: "base-remote",
      },
    ],
    canonicalPath: "/data/home/alice/app",
    workspaceIdentity: remoteIdentity,
    localProjectId: comboId,
  });
  assert.deepEqual(disconnected, { kind: "bindNew", localProjectId: comboId });
});
