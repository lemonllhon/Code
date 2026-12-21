import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { teamMemberSchema, teamRoomSchema, type LCodeSessionStateSnapshot } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import { createTeamChatService } from "./node.js";

const roomId = "room";
const sessionId = "original-chief";
const modelSelection = { providerId: "example", modelId: "original" };
const question = "团队共有几个角色？";

function seedLegacyTeam(dbPath: string) {
  const store = new TeamChatSqliteStore(dbPath);
  try {
    const room = teamRoomSchema.parse({
      roomId,
      name: "交付小队",
      adminMemberId: "chief",
      createdAt: 1,
      updatedAt: 2,
      project: { workspaceKey: "/project", workspacePath: "/project", isolation: "worktree" },
    });
    const chief = teamMemberSchema.parse({
      memberId: "chief",
      displayName: "Chief",
      roleName: "chief",
      isAdmin: true,
      updatedAt: 2,
      boundSessionId: sessionId,
      modelSelection,
      status: "failed",
      lastErrorCode: "execution_error",
      lastErrorMessage:
        "v4 command sendText rejected (proto.sessionNotFound) — send team member turn",
    });
    store.createRoom(room, [chief]);
    store.appendMessage(roomId, {
      roomId,
      messageId: "invite",
      partIndex: 1,
      envelope: "invite",
      senderType: "user",
      senderName: "用户",
      text: question,
      createdAt: 2,
      mentions: [],
      attachments: [],
    });
  } finally {
    store.close();
  }
}

test("reopening a legacy team recovers the same session and persists the original checkout after one send", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "team-cold-"));
  const dbPath = join(temp, "team.sqlite");
  t.after(() => rm(temp, { recursive: true, force: true }));
  seedLegacyTeam(dbPath);
  const operations: string[] = [];
  const snapshot = (...replies: string[]) =>
    ({
      session: {
        sessionId,
        workspace: {
          workspacePath: "/checkout",
          workspaceKey: "/checkout",
          originWorkspacePath: "/project",
          executionBindingId: "old-tree",
        },
      },
      runtime: { eventSeq: replies.length, pendingRequestIds: [] },
      projection: { status: "idle", turnCount: replies.length },
      messages: replies.map((text, i) => ({
        info: { id: String(i), role: "assistant" },
        parts: [{ type: "text", text }],
      })),
    }) as unknown as LCodeSessionStateSnapshot;
  const host: Pick<
    ILCodeAgentService,
    "resumeSession" | "readSession" | "sendConversationCommandV4"
  > = {
    async resumeSession(params) {
      operations.push("resume");
      assert.equal(params.sessionId, sessionId);
      return snapshot("历史结果");
    },
    async sendConversationCommandV4({ envelope }) {
      operations.push(envelope.type);
      assert.equal(envelope.sessionId, sessionId);
      assert.equal(envelope.type, "sendText");
      assert.ok(JSON.stringify(envelope.payload).includes(question));
      return { commandId: envelope.commandId, status: "accepted", revisionAtDecision: 1 };
    },
    async readSession() {
      operations.push("read");
      return snapshot("历史结果", "本次结果");
    },
  };
  const app = createTeamChatService({
    dbPath,
    resolveAgentService: () => host as ILCodeAgentService,
  });
  try {
    await app.service.controlRoom({
      action: "resumeCheckpoint",
      roomId,
      memberId: "chief",
      applyToAllBlocked: true,
      modelSelection: { providerId: "other", modelId: "other" },
    });
    await setImmediate();
    assert.deepEqual(operations, ["resume", "sendText", "read"]);
  } finally {
    app.close();
  }
  const reopened = createTeamChatService({ dbPath });
  try {
    const saved = await reopened.service.getRoomSnapshot({ roomId });
    assert.equal(saved?.room.project?.executionBindingId, "old-tree");
    assert.equal(saved?.members[0]?.boundSessionId, sessionId);
    assert.equal(saved?.members[0]?.status, "idle");
    assert.deepEqual(saved?.members[0]?.modelSelection, modelSelection);
    assert.deepEqual(
      saved?.messages.filter((m) => m.senderType !== "system").map((m) => m.text),
      [question, "本次结果"],
    );
  } finally {
    reopened.close();
  }
});
