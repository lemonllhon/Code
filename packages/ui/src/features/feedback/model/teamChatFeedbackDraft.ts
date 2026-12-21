import { redactFeedbackText, type TeamRoomSummary } from "@lcode/shared";
import type { FeedbackSubmitDraft } from "../feedbackStore.js";

export function buildTeamChatFeedbackDraft(
  { room, members, latestSeq, pendingApprovalCount, rateLimitedMemberCount }: TeamRoomSummary,
  formatMessage: (id: string, values?: Record<string, string>) => string,
) {
  // 工单正文可能公开。群名常带项目名，只取群标识和计数，不复制聊天预览、成员资料或路径。
  const mode = !room.project
    ? "teamChat.nav.freeGroupTag"
    : room.project.isolation === "worktree"
      ? "teamChat.feedback.worktree"
      : "teamChat.builder.isolationShared";
  const title = formatMessage("teamChat.feedback.heading");
  return {
    title,
    type: "bug",
    module: "Agent任务执行失败",
    severity: "P2-中",
    includeLogs: true,
    includeActiveModel: false,
    screenshots: [],
    description: redactFeedbackText(
      [
        title,
        "",
        formatMessage("feedback.submit.template.section.problem"),
        formatMessage("feedback.submit.template.section.supplement"),
        "",
        formatMessage("feedback.submit.template.section.expectedResult"),
        formatMessage("feedback.submit.template.section.supplement"),
        "",
        formatMessage("teamChat.feedback.room", {
          id: room.roomId,
          part: String(room.partIndex),
          seq: String(latestSeq),
        }),
        formatMessage(mode),
        formatMessage("teamChat.feedback.members", {
          count: String(members.length),
          pending: String(pendingApprovalCount),
          limited: String(rateLimitedMemberCount),
        }),
      ].join("\n"),
    ),
  } satisfies FeedbackSubmitDraft;
}
