import assert from "node:assert/strict";
import test from "node:test";
import {
  canResumeTeamCheckpoint,
  teamApprovalSchema,
  teamCallSchema,
  teamMemberSchema,
  teamRoomSchema,
} from "./teamChatRequests.js";

const room = teamRoomSchema.parse({
  roomId: "group",
  name: "group",
  status: "running",
  createdAt: 1,
  updatedAt: 1,
});
const failed = teamMemberSchema.parse({
  memberId: "a",
  roleName: "a",
  displayName: "a",
  status: "failed",
  updatedAt: 2,
  lastErrorCode: "provider.failed",
  lastFailureSource: { kind: "invite", seq: 1 },
});
const sibling = teamMemberSchema.parse({
  memberId: "b",
  roleName: "b",
  displayName: "b",
  status: "working",
  updatedAt: 1,
  boundSessionId: "live",
});
const approval = teamApprovalSchema.parse({
  roomId: room.roomId,
  memberId: "b",
  childSessionId: "live",
  approvalId: "approval",
  interactionId: "interaction",
  title: "approve",
  createdAt: 3,
});

test("parallel checkpoint admission requires a settled ordinary failure and no current approval", () => {
  const members = [failed, sibling];
  assert.ok(canResumeTeamCheckpoint(room, members, [], []));
  assert.ok(!canResumeTeamCheckpoint(room, members, [], [], false));
  assert.ok(!canResumeTeamCheckpoint(room, members, [], [approval]));
  assert.ok(canResumeTeamCheckpoint(room, members, [], [{ ...approval, childSessionId: "old" }]));
  assert.ok(
    !canResumeTeamCheckpoint(room, [failed, { ...sibling, status: "awaiting_approval" }], [], []),
  );
  for (const status of ["running", "queued"]) {
    const own = teamCallSchema.parse({
      roomId: room.roomId,
      callId: "work",
      batchId: "batch",
      callerMemberId: "b",
      targetMemberId: "a",
      goal: "work",
      startedAt: 3,
      status,
    });
    assert.ok(!canResumeTeamCheckpoint(room, members, [own], []));
  }
  for (const status of [
    "paused_stagnant",
    "paused_approval",
    "archived",
    "paused_rate_limit",
  ] as const) {
    assert.ok(!canResumeTeamCheckpoint({ ...room, status }, members, [], []));
  }
  assert.ok(!canResumeTeamCheckpoint({ ...room, deletionPending: true }, members, [], []));
  assert.ok(!canResumeTeamCheckpoint({ ...room, archivedAt: 4 }, members, [], []));
});

test("rate limits and uncertain turns retain their wait barrier even in a mixed checkpoint", () => {
  for (const lastErrorCode of [
    "member_turn_unconfirmed",
    "session_unavailable",
    "session_not_found",
    "member_turn_timeout",
    "provider.rate_limited",
  ]) {
    const unsafe = teamMemberSchema.parse({
      ...failed,
      memberId: "c",
      lastErrorCode,
      status: lastErrorCode === "provider.rate_limited" ? "rate_limited" : "failed",
    });
    assert.ok(!canResumeTeamCheckpoint(room, [unsafe, sibling], [], []));
    assert.ok(!canResumeTeamCheckpoint(room, [failed, unsafe, sibling], [], []));
    assert.ok(canResumeTeamCheckpoint({ ...room, status: "idle" }, [unsafe], [], []));
  }
});
