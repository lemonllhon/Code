import assert from "node:assert/strict";
import test from "node:test";
import type { ITeamChatService } from "./contract.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import { createTeamChatAppService } from "./app/service.js";
import { teamMemberSchema, teamRoomSchema } from "@lcode/shared";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";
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
