import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity, type TeamRoom } from "@lcode/shared";
import { ILCodeAgentService, ILCodeTaskService, ServiceCollection } from "@lcode/services";
import {
  createTeamChatHostResolvers,
  resolveTeamChatAgentForHost,
} from "./teamChatAgentResolver.js";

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

test("team deletion resolves an SSH reconnect by exact workspace identity and rejects mismatched or unavailable attachments", () => {
  const workspacePath = "/app";
  const workspaceIdentity = buildRemoteWorkspaceIdentity(workspacePath, {
    kind: "ssh",
    host: "example.invalid",
    port: 22,
    username: "test",
  });
  const project = {
    workspacePath,
    workspaceIdentity,
    workspaceKey: workspaceIdentity,
    remoteSessionId: "old",
    isolation: "shared" as const,
  };
  const agent = {} as ILCodeAgentService;
  const tasks = {} as ILCodeTaskService;
  const services = new ServiceCollection()
    .register(ILCodeAgentService, agent)
    .register(ILCodeTaskService, tasks);
  const local = new ServiceCollection()
    .register(ILCodeAgentService, {} as ILCodeAgentService)
    .register(ILCodeTaskService, {} as ILCodeTaskService);
  const live = { remoteSessionId: "current", workspacePath, workspaceIdentity };
  const wrong = {
    ...live,
    workspaceIdentity: buildRemoteWorkspaceIdentity(workspacePath, { kind: "wsl" }),
  };
  let byId: typeof live | null = null;
  let byIdentity: typeof live | null = live;
  let connected = true;
  const scopes: unknown[] = [];
  const resolvers = createTeamChatHostResolvers({
    getLocalServices: () => local,
    registry: {
      getSession: () => byId,
      findSessionForWorkspace: () => byIdentity,
      resolveScopedServices(scope) {
        if (!connected) throw new Error("disconnected");
        scopes.push(scope);
        return services;
      },
    },
  });
  const result = resolvers.resolveTeamChatCleanup(project);
  assert.equal(result?.agentService, agent);
  assert.equal(result?.taskService, tasks);
  assert.equal(result?.remoteSessionId, "current");
  assert.deepEqual(scopes, [{ kind: "remote", ...live }]);
  byId = wrong;
  assert.equal(resolvers.resolveTeamChatCleanup(project), null);
  byId = null;
  byIdentity = wrong;
  assert.equal(resolvers.resolveTeamChatCleanup(project), null);
  byIdentity = null;
  assert.equal(resolvers.resolveTeamChatCleanup(project), null);
  byIdentity = live;
  connected = false;
  assert.equal(resolvers.resolveTeamChatCleanup(project), null);
  assert.equal(scopes.length, 1);
});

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
