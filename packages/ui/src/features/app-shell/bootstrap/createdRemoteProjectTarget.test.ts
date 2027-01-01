import assert from "node:assert/strict";
import test from "node:test";
import { selectRemoteWorkspaceProjectFromDialog } from "./selectRemoteWorkspaceProjectFromDialog.js";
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

test("choosing an SSH folder never activates or relabels an old session on a different route", async () => {
  const path = "/data/home/alice/app";
  for (const localProjectId of [undefined, projectCombinationId("combo")]) {
    for (const changedDuringNavigation of [false, true]) {
      const effects: string[] = [];
      const tunnel = { ...remoteTarget, cloudflareAccess: true as const };
      let live = changedDuringNavigation ? tunnel : remoteTarget;
      const input: Parameters<typeof selectRemoteWorkspaceProjectFromDialog>[0] = {
        canUseRemoteWorkspace: true,
        sessionId: "new",
        path,
        localProjectId,
        loadingMessage: "loading",
        routeConflictMessage: "route conflict",
        getRemoteWorkspaceSession: (sessionId) => ({
          sessionId,
          target: sessionId === "new" ? tunnel : live,
          services: {} as never,
        }),
        getWorkspaceTabs: () => [
          {
            kind: "workspace",
            id: "old",
            label: "old",
            workspacePath: path,
            workspaceIdentity: remoteIdentity,
            remoteSessionId: "old",
            remoteTarget: tunnel,
          } as ReturnType<typeof input.getWorkspaceTabs>[number],
        ],
        resolveRemoteWorkspaceCanonicalPath: async () => path,
        activateTabByPath: () => {
          effects.push("activate");
          return true;
        },
        handleCancelRemoteProject: async () => {
          effects.push("dispose");
        },
        bindRemoteWorkspaceSessionContext: async () => {
          throw new Error("unexpected bind");
        },
        commitRemoteWorkspaceSessionMutation: async () => {
          throw new Error("unexpected save");
        },
        getRemoteSessions: () => [],
        bindRemoteWorkspacePath: () => effects.push("path"),
        bindRemoteWorkspaceIdentity: () => effects.push("bind"),
        addTab: () => effects.push("add"),
        beforeWorkspaceActivated: async () => {
          live = remoteTarget;
          effects.push("prepare");
        },
        refreshPinnedTasks: async () => {},
        refreshTimelineTasks: async () => {},
      };
      await assert.rejects(selectRemoteWorkspaceProjectFromDialog(input), /route conflict/);
      assert.deepEqual(effects, changedDuringNavigation ? ["prepare"] : []);
      effects.length = 0;
      live = tunnel;
      await selectRemoteWorkspaceProjectFromDialog({
        ...input,
        beforeWorkspaceActivated: undefined,
      });
      assert.deepEqual(effects, [localProjectId ? "add" : "activate", "dispose"]);
    }
  }
});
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
