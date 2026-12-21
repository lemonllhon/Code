import { teamMemberSchema, teamRoomSchema } from "@lcode/shared";
import { TeamChatSqliteStore } from "../adapters/sqliteStore.js";
import { buildMemberTurnPrompt } from "../domain/promptBuilder.js";

export const roomId = "legacy-team";
export const memberId = "chief";
export const sessionId = "original-chief";
export const modelSelection = { providerId: "example", modelId: "original" };
const busy = "原会话仍在执行或等待审批，消息未发送。请先处理上一轮任务再重试。";
export const question = "修复测试中发现的问题";

export function seedTimeout(dbPath: string) {
  const store = new TeamChatSqliteStore(dbPath);
  try {
    const room = teamRoomSchema.parse({
      roomId,
      name: "交付小队",
      adminMemberId: memberId,
      createdAt: 1,
      updatedAt: 2,
      project: {
        workspaceKey: "/project",
        workspacePath: "/project",
        isolation: "worktree",
        executionBindingId: "old-tree",
      },
    });
    const chief = teamMemberSchema.parse({
      memberId,
      displayName: "Chief",
      roleName: "chief",
      isAdmin: true,
      updatedAt: 2,
      boundSessionId: sessionId,
      modelSelection,
    });
    const tester = teamMemberSchema.parse({
      memberId: "tester",
      displayName: "Tester",
      roleName: "tester",
      updatedAt: 2,
    });
    const members = [chief, tester];
    store.createRoom(room, members);
    const fields = { roomId, partIndex: 1, mentions: [], attachments: [] };
    const invite = store.appendMessage(roomId, {
      ...fields,
      messageId: "invite",
      envelope: "invite",
      senderType: "user",
      senderName: "你",
      text: question,
      createdAt: 10,
    });
    let at = 600_010;
    const event = (kind: "member_failed" | "checkpoint_retrying", text: string) =>
      store.appendMessage(roomId, {
        ...fields,
        messageId: String(++at),
        envelope: "event",
        senderType: "system",
        senderName: "系统协调",
        text,
        meta: kind === "member_failed" ? { kind, memberId } : { kind, skippedCount: 0 },
        createdAt: at,
      });
    // 旧版覆盖了首次超时错误，最后一次失败只保留“原会话忙”。
    event("member_failed", "Chief 执行失败：Member turn timed out waiting for completion.");
    for (let i = 0; i < 5; i++) {
      event("checkpoint_retrying", "正在重试未完成的任务。");
      event("member_failed", "Chief 执行失败：" + busy);
    }
    store.upsertMember(roomId, {
      ...chief,
      status: "failed",
      lastErrorCode: "session_unavailable",
      lastErrorMessage: busy,
      lastFailureSource: { kind: "invite", seq: invite.seq },
      updatedAt: at,
    });
    const context = {
      room,
      member: chief,
      members,
      goal: null,
      tasks: [],
      memories: [],
    };
    return {
      prompt: buildMemberTurnPrompt({ ...context, unreadMessages: [invite] }),
      // 后续真实用户即使重复提了相同的问题，邀请序号不同也不能归到原轮次。
      otherPrompt: buildMemberTurnPrompt({
        ...context,
        unreadMessages: [{ ...invite, seq: 14, messageId: "another", createdAt: 800_000 }],
      }),
    };
  } finally {
    store.close();
  }
}
