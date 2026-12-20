import assert from "node:assert/strict";
import test from "node:test";
import type { TeamRoom } from "@lcode/shared";
import { ILCodeAgentService, ServiceCollection } from "@lcode/services";
import { resolveTeamChatAgentForHost } from "./teamChatAgentResolver.js";

function makeRoom(project: TeamRoom["project"]): TeamRoom {
  const now = Date.now();
  return {
    roomId: "room_1",
    name: "Test",
    announcement: "",
    project,
    permissionMode: "build",
    adminMemberId: "m1",
    partIndex: 1,
    status: "idle",
    stagnantCount: 0,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}

test("resolveTeamChatAgentForHost routes local/free rooms locally, connected remote rooms remotely, and fails closed when remote disconnects", () => {
  const localAgent = { kind: "local" } as unknown as ILCodeAgentService;
  const remoteAgent = { kind: "remote" } as unknown as ILCodeAgentService;
  const localServices = new ServiceCollection().register(ILCodeAgentService, localAgent);
  const remoteServices = new ServiceCollection().register(ILCodeAgentService, remoteAgent);

  const registry = {
    getSession(id: string) {
      return id === "rs_connected"
        ? { remoteSessionId: "rs_connected", workspaceIdentity: "ssh:host1:/app" }
        : null;
    },
    findSessionForWorkspace(scope: { workspacePath: string; workspaceIdentity?: string }) {
      return scope.workspaceIdentity === "ssh:host1:/app"
        ? { remoteSessionId: "rs_connected", workspaceIdentity: "ssh:host1:/app" }
        : null;
    },
    resolveScopedServices() {
      return remoteServices;
    },
  };

  assert.equal(
    resolveTeamChatAgentForHost({
      room: makeRoom(null),
      registry,
      getLocalServices: () => localServices,
    }),
    localAgent,
  );
  assert.equal(
    resolveTeamChatAgentForHost({
      room: makeRoom({
        workspaceKey: "local:E:/zcode-full",
        workspacePath: "E:/zcode-full",
        isolation: "shared",
      }),
      registry,
      getLocalServices: () => localServices,
    }),
    localAgent,
  );
  assert.equal(
    resolveTeamChatAgentForHost({
      room: makeRoom({
        workspaceKey: "ssh:host1:/app",
        workspacePath: "/app",
        workspaceIdentity: "ssh:host1:/app",
        remoteSessionId: "rs_connected",
        isolation: "shared",
      }),
      registry,
      getLocalServices: () => localServices,
    }),
    remoteAgent,
  );
  assert.equal(
    resolveTeamChatAgentForHost({
      room: makeRoom({
        workspaceKey: "ssh:host2:/offline",
        workspacePath: "/offline",
        workspaceIdentity: "ssh:host2:/offline",
        remoteSessionId: "rs_offline",
        isolation: "shared",
      }),
      registry,
      getLocalServices: () => localServices,
    }),
    null,
  );
});
