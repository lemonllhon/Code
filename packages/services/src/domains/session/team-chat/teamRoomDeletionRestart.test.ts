import assert from "node:assert/strict";
import test from "node:test";
import type { ITeamChatService } from "./contract.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import { createTeamChatAppService } from "./app/service.js";
import {
  buildRemoteWorkspaceIdentity,
  teamMemberSchema,
  teamRoomSchema,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";
import { createTeamSessionCleanup } from "./adapters/teamSessionCleanup.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";

const project = { workspaceKey: "/repo", workspacePath: "/repo", isolation: "worktree" as const };

const members = ["chief", "tester"].map((memberId) => ({
  memberId,
  roleName: memberId,
  displayName: memberId,
  isAdmin: memberId === "chief",
}));

async function confirm(service: ITeamChatService, roomId: string) {
  const { confirmationToken } = await service.previewRoomDeletion({ roomId });
  return service.mutateRoom({ kind: "delete", roomId, confirmationToken });
}

test("restored active members require an acknowledged stop or a missing resident before permanent cleanup", async (t) => {
  const store = new TeamChatSqliteStore(":memory:");
  const roomId = "restored";
  store.createRoom(
    teamRoomSchema.parse({
      roomId,
      name: "小队",
      createdAt: 1,
      updatedAt: 1,
      status: "running",
      project,
    }),
    [
      teamMemberSchema.parse({
        ...members[0],
        updatedAt: 1,
        status: "working",
        boundSessionId: "cold",
      }),
    ],
  );
  let outcome = "offline";
  let purges = 0;
  const host: Pick<ILCodeAgentService, "sendConversationCommandV4"> = {
    async sendConversationCommandV4({ envelope }) {
      assert.equal(envelope.type, "stop");
      return {
        commandId: envelope.commandId,
        revisionAtDecision: 1,
        status: "rejected",
        reasonCode: outcome === "stale" ? "proto.sessionNotFound" : "proto.invalidCommand",
      };
    },
  };
  const bridge = createAgentSessionBridge({
    resolveAgentService: () => (outcome === "offline" ? null : (host as ILCodeAgentService)),
  });
  const { service, dispose } = createTeamChatAppService({
    store,
    runner: bridge,
    sessionCleanup: {
      async countMessages() {
        return 1;
      },
      async purge() {
        purges++;
      },
    },
  });
  t.after(() => {
    dispose();
    store.close();
  });
  await assert.rejects(confirm(service, roomId), /TEAM_DELETE_UNAVAILABLE/);
  outcome = "rejected";
  await assert.rejects(confirm(service, roomId), /TEAM_DELETE_BUSY/);
  assert.equal(purges, 0);
  assert.equal(store.listMembers(roomId)[0]?.status, "working");
  outcome = "stale";
  await confirm(service, roomId);
  assert.equal(purges, 1);
});

for (const frozen of [false, true]) {
  test(`unconfirmed turns without room approvals are stopped before cleanup (frozen=${frozen})`, async (t) => {
    const store = new TeamChatSqliteStore(":memory:");
    const roomId = "unconfirmed";
    store.createRoom(
      teamRoomSchema.parse({ roomId, name: "待确认", createdAt: 1, updatedAt: 1, project }),
      members.map((m) =>
        teamMemberSchema.parse({
          ...m,
          updatedAt: 1,
          status: "failed",
          boundSessionId: m.memberId,
          lastErrorCode: m.isAdmin ? "member_turn_unconfirmed" : "session_busy_before_send",
        }),
      ),
    );
    if (frozen) {
      store.beginRoomDeletion(roomId, () => {});
      store.markRoomSessionDeleted(store.listRoomSessions(roomId)[0]!);
    }
    const events: string[] = [];
    const { service, dispose } = createTeamChatAppService({
      store,
      runner: {
        async runMemberTurn() {
          throw new Error("must not replay");
        },
        async resolveMemberApproval() {
          throw new Error("must not approve");
        },
        async stopMemberSession({ sessionId, forDeletion, room }) {
          assert.equal(forDeletion, true);
          assert.equal(room.project?.workspaceKey, project.workspaceKey);
          events.push("stop:" + sessionId);
        },
      },
      sessionCleanup: {
        async countMessages() {
          return 1;
        },
        async purge({ sessionId }) {
          if (!events.includes("stop:" + sessionId)) throw new Error("TASK_CLEANUP_BUSY");
          events.push("purge:" + sessionId);
        },
      },
    });
    t.after(() => {
      dispose();
      store.close();
    });
    const preview = await service.previewRoomDeletion({ roomId });
    assert.equal(preview.hasActive, true);
    assert.equal(preview.pending, frozen);
    assert.deepEqual(events, []);
    await service.mutateRoom({
      kind: "delete",
      roomId,
      confirmationToken: preview.confirmationToken,
    });
    assert.deepEqual(
      events,
      frozen
        ? ["stop:tester", "purge:tester"]
        : ["stop:chief", "stop:tester", "purge:chief", "purge:tester"],
    );
  });
}

test(
  "the deletion owner stops a currently observed member exactly once",
  { timeout: 5000 },
  async (t) => {
    const store = new TeamChatSqliteStore(":memory:");
    const reading = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const events: string[] = [];
    const agent: Pick<ILCodeAgentService, "readSession" | "sendConversationCommandV4"> = {
      async readSession() {
        reading.resolve();
        await stopped.promise;
        return { runtime: { pendingRequestIds: ["pending"] } } as LCodeSessionStateSnapshot;
      },
      async sendConversationCommandV4({ envelope }) {
        events.push(envelope.type);
        if (envelope.type === "stop") stopped.resolve();
        return {
          commandId: envelope.commandId,
          revisionAtDecision: 1,
          status: "accepted",
          result:
            envelope.type === "createSession"
              ? { type: "createSession", sessionId: "child" }
              : undefined,
        };
      },
    };
    const { service, dispose } = createTeamChatAppService({
      store,
      runner: createAgentSessionBridge({ resolveAgentService: () => agent as ILCodeAgentService }),
      sessionCleanup: {
        async countMessages() {
          return 1;
        },
        async purge() {
          events.push("purge");
        },
      },
    });
    t.after(() => {
      stopped.resolve();
      dispose();
      store.close();
    });
    const { room } = await service.createRoom({ name: "执行", members: [members[0]!] });
    await service.sendMessage({ roomId: room.roomId, text: "执行" });
    await reading.promise;
    await confirm(service, room.roomId);
    assert.deepEqual(events, ["createSession", "sendText", "stop", "purge"]);
  },
);

test("foreground stop after reconnect uses the current attachment of the original workspace", async (t) => {
  const store = new TeamChatSqliteStore(":memory:");
  const roomId = "remote";
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/repo", { kind: "wsl", distro: "test" });
  const original = {
    workspacePath: "/repo",
    workspaceIdentity,
    workspaceKey: workspaceIdentity,
    remoteSessionId: "expired",
    isolation: "shared",
  };
  store.createRoom(
    teamRoomSchema.parse({ roomId, name: "重连", createdAt: 1, updatedAt: 1, project: original }),
    [
      teamMemberSchema.parse({
        ...members[0],
        updatedAt: 1,
        status: "working",
        boundSessionId: "child",
      }),
    ],
  );
  const calls: string[] = [];
  let attached = "preview";
  const agent: Pick<ILCodeAgentService, "sendConversationCommandV4" | "cleanupTaskSessions"> = {
    async cleanupTaskSessions() {
      return { sessionIds: ["child"] };
    },
    async sendConversationCommandV4({ envelope, remoteSessionId, workspaceIdentity: identity }) {
      assert.equal(identity, workspaceIdentity);
      assert.equal(envelope.sessionId, "child");
      calls.push(envelope.type + ":" + remoteSessionId);
      return { commandId: envelope.commandId, revisionAtDecision: 1, status: "accepted" };
    },
  };
  const target = {
    agentService: agent,
    taskService: {
      async deleteTask() {
        calls.push("purge");
      },
    },
  };
  const { service, dispose } = createTeamChatAppService({
    store,
    runner: createAgentSessionBridge({ resolveAgentService: () => agent as ILCodeAgentService }),
    sessionCleanup: createTeamSessionCleanup(target, () => ({
      ...target,
      remoteSessionId: attached,
    })),
  });
  t.after(() => {
    dispose();
    store.close();
  });
  const { confirmationToken } = await service.previewRoomDeletion({ roomId });
  attached = "current";
  await service.mutateRoom({ kind: "delete", roomId, confirmationToken });
  assert.deepEqual(calls, ["stop:current", "purge"]);
});

test("only confirmed resident work can be stopped, stale scopes and outstanding work prevent deletion", async (t) => {
  const store = new TeamChatSqliteStore(":memory:");
  const roomId = "residents";
  const original = { ...project, isolation: "shared" as const };
  store.createRoom(
    teamRoomSchema.parse({
      roomId,
      name: "后台任务",
      createdAt: 1,
      updatedAt: 1,
      project: original,
    }),
    [
      teamMemberSchema.parse({
        ...members[0],
        updatedAt: 1,
        status: "idle",
        boundSessionId: "child",
      }),
    ],
  );
  const events: string[] = [];
  let activeId = "first";
  let pending = true;
  let mismatch = false;
  let changeDuringRead = false;
  let rejectCancel = true;
  let busy = true;
  const agent: Pick<
    ILCodeAgentService,
    "readSession" | "cleanupTaskSessions" | "sendConversationCommandV4"
  > = {
    async readSession({ sessionId, runtimePolicy, messageLimit, projectionProfile }) {
      if (changeDuringRead) store.updateRoom(store.getRoom(roomId)!);
      assert.equal(runtimePolicy, "existing-only");
      assert.equal(messageLimit, 1);
      assert.equal(projectionProfile, "task-index");
      const backgroundJobs: LCodeSessionStateSnapshot["projection"]["backgroundJobs"] = [
        { taskId: "already-done", status: "completed", cancellable: true },
        { taskId: "uncancellable", status: "running", cancellable: false },
        { taskId: activeId, taskKind: "subagent", status: "running", cancellable: true },
      ];
      return {
        session: { sessionId, workspace: { workspacePath: mismatch ? "/other" : "/repo" } },
        runtime: { pendingRequestIds: pending ? ["confirm"] : [] },
        projection: { backgroundJobs },
      } as LCodeSessionStateSnapshot;
    },
    async cleanupTaskSessions({ cleanup }) {
      assert.equal(cleanup.includeMessageCount, true);
      return { sessionIds: ["child"], messageCount: 2 };
    },
    async sendConversationCommandV4({ envelope }) {
      assert.equal(envelope.sessionId, "child");
      assert.ok(envelope.type === "stop" || envelope.type === "cancelBackgroundWork");
      if (envelope.type === "stop") {
        events.push("stop");
        pending = false;
      } else {
        assert.deepEqual(envelope.payload, { workId: "second" });
        events.push("cancel");
        if (rejectCancel) throw new Error("unavailable");
      }
      return { commandId: envelope.commandId, revisionAtDecision: 1, status: "accepted" };
    },
  };
  const { service, dispose } = createTeamChatAppService({
    store,
    runner: createAgentSessionBridge({ resolveAgentService: () => agent as ILCodeAgentService }),
    sessionCleanup: createTeamSessionCleanup({
      agentService: agent,
      taskService: {
        async deleteTask() {
          events.push("purge");
          if (busy) throw Object.assign(new Error("busy"), { data: { code: "TASK_CLEANUP_BUSY" } });
        },
      },
    }),
  });
  t.after(() => {
    dispose();
    store.close();
  });
  const preview = await service.previewRoomDeletion({ roomId });
  assert.equal(preview.hasActive, true);
  activeId = "second";
  await assert.rejects(
    service.mutateRoom({ kind: "delete", roomId, confirmationToken: preview.confirmationToken }),
    /TEAM_DELETE_CHANGED/,
  );
  mismatch = true;
  await assert.rejects(confirm(service, roomId), /TEAM_DELETE_CONFLICT/);
  mismatch = false;
  const retry = await service.previewRoomDeletion({ roomId });
  changeDuringRead = true;
  await assert.rejects(
    service.mutateRoom({ kind: "delete", roomId, confirmationToken: retry.confirmationToken }),
    /TEAM_DELETE_CHANGED/,
  );
  changeDuringRead = false;
  assert.deepEqual(events, []);
  await assert.rejects(confirm(service, roomId), /TEAM_DELETE_BUSY/);
  assert.deepEqual(events, ["stop", "cancel"]);
  rejectCancel = false;
  await assert.rejects(confirm(service, roomId), /TEAM_DELETE_BUSY/);
  assert.equal((await service.previewRoomDeletion({ roomId })).pending, true);
  assert.deepEqual(events, ["stop", "cancel", "cancel", "purge"]);
  busy = false;
  assert.equal(await confirm(service, roomId), null);
  assert.deepEqual(events, ["stop", "cancel", "cancel", "purge", "cancel", "purge"]);
});
