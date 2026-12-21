import test from "node:test";
import assert from "node:assert/strict";
import { teamRoomSummarySchema } from "@lcode/shared";
import { teamChatEnUS } from "../../../shared/i18n/locales/teamChat.en-US.js";
import { teamChatZhCN } from "../../../shared/i18n/locales/teamChat.zh-CN.js";
import { buildTeamChatFeedbackDraft } from "./teamChatFeedbackDraft.js";

for (const [mode, messages, label] of [
  ["worktree", teamChatZhCN, "独立工作树"],
  ["shared", teamChatEnUS, teamChatEnUS["teamChat.builder.isolationShared"]],
  [null, teamChatZhCN, "自由群"],
] as const) {
  test(`feedback includes only the selected room's diagnostic fields (${mode ?? "free"})`, () => {
    const summary = teamRoomSummarySchema.parse({
      room: {
        roomId: "room_example_12",
        name: "PRIVATE room",
        announcement: "PRIVATE announcement",
        project: mode
          ? {
              workspacePath: "/PRIVATE/project",
              workspaceKey: "PRIVATE key",
              remoteSessionId: "PRIVATE remote",
              isolation: mode,
              worktreeBranch: "PRIVATE branch",
            }
          : null,
        partIndex: 7,
        status: "paused_approval",
        createdAt: 1,
        updatedAt: 2,
      },
      members: [
        {
          memberId: "PRIVATE member",
          roleName: "PRIVATE role",
          displayName: "PRIVATE name",
          lastErrorMessage: "PRIVATE stack",
          systemPrompt: "PRIVATE instructions",
          boundSessionId: "PRIVATE session",
          updatedAt: 1,
        },
      ],
      latestSeq: 41,
      pendingApprovalCount: 3,
      rateLimitedMemberCount: 2,
      activeGoalTitle: "PRIVATE goal",
      lastMessagePreview: "PRIVATE message",
    });
    const draft = buildTeamChatFeedbackDraft(summary, (key, values) =>
      (messages[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => values?.[name] ?? ""),
    );
    assert.equal(draft.includeActiveModel, false);
    assert.equal(draft.includeLogs, true);
    assert.equal(draft.module, "Agent任务执行失败");
    assert.deepEqual(draft.screenshots, []);
    assert.doesNotMatch(JSON.stringify(draft), /PRIVATE/);
    assert.ok(draft.description.includes(label!));
    assert.match(draft.description, /room_example_12.*7.*41/);
    assert.match(draft.description, /1.*3.*2/);
    assert.match(draft.description, /section.problem/);
    assert.match(draft.description, /section.expectedResult/);
    assert.ok(
      draft.description.indexOf("section.expectedResult") <
        draft.description.indexOf("room_example_12"),
    );
  });
}
