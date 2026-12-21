import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import {
  isTeamSessionFailure,
  resolveTeamCheckpoint,
  teamMemberSchema,
  type TeamCall,
} from "@lcode/shared";
import type { MemberTurnRunRequest, TeamMemberExecutionPort } from "./app/ports.js";
import { createTeamChatService } from "./node.js";

const original = { providerId: "provider-a", modelId: "model-a" };
const replacement = { providerId: "provider-b", modelId: "model-b" };
const legacyError = "v4 command sendText rejected (proto.sessionNotFound) — send team member turn";

test("legacy session failures and new direct invites are isolated from old delegation failures", () => {
  assert.equal(isTeamSessionFailure("execution_error", legacyError), true);
  assert.equal(
    isTeamSessionFailure("execution_error", legacyError.replace("rejected", "failed")),
    false,
  );
  assert.equal(isTeamSessionFailure("provider.rate_limited", "429 Too Many Requests"), false);
  assert.equal(isTeamSessionFailure("execution_error", "provider session not found"), false);
  const member = teamMemberSchema.parse({
    memberId: "chief",
    displayName: "Chief",
    roleName: "chief",
    status: "failed",
    updatedAt: 10,
    lastErrorCode: "execution_error",
    lastErrorMessage: legacyError,
  });
  const call: TeamCall = {
    callId: "old",
    roomId: "room",
    batchId: "batch",
    callerMemberId: "other",
    targetMemberId: "chief",
    goal: "old",
    status: "failed",
    attempt: 1,
    startedAt: 1,
    endedAt: 10,
    errorCode: "execution_error",
    errorMessage: legacyError,
  };
  assert.equal(resolveTeamCheckpoint([member], [call]).blockedCalls.length, 1);
  const direct = {
    ...member,
    updatedAt: 20,
    lastFailureSource: { kind: "invite" as const, seq: 2 },
  };
  const checkpoint = resolveTeamCheckpoint(
    [direct],
    [call, { ...call, callId: "other", targetMemberId: "tester", status: "done" }],
  );
  assert.deepEqual(checkpoint, { blockedMembers: [direct], blockedCalls: [], doneCalls: [] });
});

function createTeam(runMemberTurn: TeamMemberExecutionPort["runMemberTurn"]) {
  return createTeamChatService({
    dbPath: ":memory:",
    memberRunner: {
      runMemberTurn,
      async stopMemberSession() {},
      async resolveMemberApproval() {},
    },
  });
}

const participants = ["chief", "tester"].map((role) => ({
  memberId: role,
  roleName: role,
  displayName: role,
  isAdmin: role === "chief",
}));

test("continue never acknowledges a retry while a parallel member is still working", async () => {
  const gate = Promise.withResolvers<void>();
  const { service, close } = createTeam(async (req) => {
    if (req.member.isAdmin) return { text: "", errorCode: "provider.rate_limited" };
    await gate.promise;
    return { text: "done" };
  });
  try {
    const {
      room: { roomId },
    } = await service.createRoom({ name: "测试", members: participants });
    await service.sendMessage({ roomId, text: "@所有人 执行" });
    await setImmediate();
    const receipt = await service.sendMessage({ roomId, text: "继续" });
    assert.equal(receipt.resumedCheckpoint, false);
    assert.deepEqual(receipt.invitedMemberIds, []);
    assert.match((await service.getRoomSnapshot({ roomId }))!.messages.at(-1)!.text, /未重试/);
  } finally {
    gate.resolve();
    await setImmediate();
    close();
  }
});

test("retrying a failed summary preserves the completed batch without redispatching it", async () => {
  const requests: MemberTurnRunRequest[] = [];
  const { service, close } = createTeam(async (req) => {
    requests.push(req);
    if (requests.length === 1)
      return {
        text: '执行\n```lcode-team-actions\n{"delegate":[{"to":"tester","goal":"测试"}]}\n```',
      };
    if (requests.length === 2) return { text: "测试已通过" };
    if (requests.length === 3) return { text: "", errorCode: "session_unavailable" };
    return { text: "汇总通过" };
  });
  try {
    const {
      room: { roomId },
    } = await service.createRoom({ name: "测试", members: participants });
    await service.sendMessage({ roomId, text: "安排测试" });
    await setImmediate();
    await service.controlRoom({ roomId, action: "resumeCheckpoint", memberId: "chief" });
    await setImmediate();
    assert.equal(requests.length, 4);
    assert.match(requests.at(-1)!.prompt, /<verified_completed_work>/);
    assert.equal(requests.filter((r) => r.member.memberId === "tester").length, 1);
  } finally {
    close();
  }
});

test("new members use a bound teammate to locate a legacy tree even during parallel recovery", async () => {
  const requests: MemberTurnRunRequest[] = [];
  const { service, close } = createTeam(async (req) => {
    requests.push(req);
    if (requests.length === 1) return { sessionId: "old-chief", text: "ok" };
    await Promise.resolve();
    req.onProjectWorktreeBound?.({ executionBindingId: "original-tree" });
    return { text: "done" };
  });
  try {
    const {
      room: { roomId },
    } = await service.createRoom({
      name: "测试",
      members: participants,
      project: { workspaceKey: "demo", workspacePath: "/demo", isolation: "worktree" },
    });
    await service.sendMessage({ roomId, text: "先邀请管理员" });
    await setImmediate();
    await service.sendMessage({ roomId, text: "@所有人 并行执行" });
    await setImmediate();
    const tester = requests.find((r) => r.member.roleName === "tester");
    assert.equal(tester?.worktreeSourceSessionId, "old-chief");
    assert.equal(tester?.member.boundSessionId, undefined);
    assert.equal(tester?.onProjectWorktreeBound?.({ executionBindingId: "conflicting" }), false);
    assert.equal(
      (await service.getRoomSnapshot({ roomId }))?.room.project?.executionBindingId,
      "original-tree",
    );
    await service.mutateRoom({
      kind: "bindProject",
      roomId,
      project: { workspacePath: "/next", workspaceKey: "next", isolation: "worktree" },
    });
    assert.equal(tester?.onProjectWorktreeBound?.({ executionBindingId: "original-tree" }), false);
    assert.equal(
      (await service.getRoomSnapshot({ roomId }))?.room.project?.executionBindingId,
      undefined,
    );
  } finally {
    close();
  }
});

test("different invites retry separately, repeated failures retain the question and switching projects retires the checkpoint", async () => {
  const requests: MemberTurnRunRequest[] = [];
  let recoverChief = false;
  const { service, close } = createTeam(async (req) => {
    requests.push(req);
    if (recoverChief && req.member.isAdmin) return { text: "已恢复" };
    return { sessionId: req.member.memberId, text: "", errorCode: "session_unavailable" };
  });
  try {
    const {
      room: { roomId },
    } = await service.createRoom({ name: "测试", members: participants });
    await service.sendMessage({ roomId, text: "@tester 测试任务" });
    await setImmediate();
    await service.sendMessage({
      roomId,
      text: "@chief 汇总任务",
      attachments: [{ id: "a", name: "file.md" }],
    });
    await setImmediate();
    for (let i = 0; i < 12; i++) {
      recoverChief = i === 11;
      await service.controlRoom({ roomId, action: "resumeCheckpoint", memberId: "chief" });
      await setImmediate();
    }
    assert.equal(requests.length, 14);
    assert.equal(requests.at(-1)?.member.memberId, "chief");
    assert.match(requests.at(-1)!.prompt, /汇总任务/);
    await service.controlRoom({ roomId, action: "resumeCheckpoint", memberId: "tester" });
    await setImmediate();
    assert.equal(requests.at(-1)?.member.memberId, "tester");
    assert.doesNotMatch(requests.at(-1)!.prompt, /汇总任务/);
    assert.equal(requests.at(-1)?.attachments, undefined);
    await service.mutateRoom({
      kind: "bindProject",
      roomId,
      project: { workspacePath: "/next", workspaceKey: "next", isolation: "shared" },
    });
    const after = await service.controlRoom({
      roomId,
      action: "resumeCheckpoint",
      memberId: "tester",
    });
    await setImmediate();
    assert.equal(requests.length, 15);
    assert.ok(after.members.every((m) => !m.boundSessionId && m.status === "idle"));
    assert.ok(after.messages.some((m) => m.text.includes("测试任务")));
  } finally {
    close();
  }
});

test("session recovery keeps the unread invite, binding and model, and ignores duplicate retries", async () => {
  const requests: MemberTurnRunRequest[] = [];
  const gate = Promise.withResolvers<void>();
  const { service, close } = createTeam(async (request) => {
    requests.push(request);
    if (requests.length === 1) {
      request.onSessionBound?.("original-session");
      request.onProjectWorktreeBound?.({ executionBindingId: "original-tree" });
      return { text: "前一轮已结束" };
    }
    if (requests.length === 2) throw new Error(legacyError);
    if (requests.length === 3) {
      return { text: "", errorCode: "session_unavailable", errorMessage: "session_429abc" };
    }
    await gate.promise;
    return { text: "共四个角色" };
  });
  try {
    const { room } = await service.createRoom({
      name: "恢复测试",
      project: { workspaceKey: "local:/demo", workspacePath: "/demo", isolation: "worktree" },
      members: [
        {
          memberId: "chief",
          roleName: "chief",
          displayName: "Chief",
          isAdmin: true,
          modelSelection: original,
          fallbackSelection: replacement,
        },
      ],
    });
    const roomId = room.roomId;
    const retry = () =>
      service.controlRoom({
        action: "resumeCheckpoint",
        roomId,
        memberId: "chief",
        modelSelection: replacement,
        applyToAllBlocked: true,
      });
    await service.sendMessage({ roomId, text: "建立会话" });
    await setImmediate();
    await service.sendMessage({ roomId, text: "团队有几个角色？" });
    await setImmediate();
    const failed = await service.getRoomSnapshot({ roomId });
    assert.equal(failed?.members[0]?.lastErrorCode, "session_not_found");
    await retry();
    await setImmediate();
    const stillFailed = await service.getRoomSnapshot({ roomId });
    assert.equal(stillFailed?.members[0]?.status, "failed");
    assert.equal(stillFailed?.members[0]?.lastReadSeq, failed?.members[0]?.lastReadSeq);
    assert.equal(stillFailed?.members[0]?.lastErrorCode, "session_unavailable");
    assert.equal(requests.length, 3);
    assert.ok(stillFailed?.messages.every((msg) => !/已从断点恢复|限流/.test(msg.text)));
    await Promise.all([retry(), retry()]);
    const pending = await service.getRoomSnapshot({ roomId });
    assert.equal(pending?.members[0]?.status, "working");
    gate.resolve();
    await setImmediate();
    const settled = await retry();
    assert.equal(requests.length, 4);
    assert.equal(settled.members[0]?.status, "idle");
    assert.equal(settled.messages.at(-1)?.text, "共四个角色");
    for (const request of requests.slice(1)) {
      assert.equal(request.member.boundSessionId, "original-session");
      assert.equal(request.room.project?.executionBindingId, "original-tree");
      assert.deepEqual(request.modelSelection, original);
      assert.match(request.prompt, /团队有几个角色/);
    }
  } finally {
    gate.resolve();
    await setImmediate();
    close();
  }
});

test("mixed recovery switches only eligible members, preserves completed results and summarizes once", async () => {
  const requests: MemberTurnRunRequest[] = [];
  const { service, close } = createTeam(async (request) => {
    requests.push(request);
    const role = request.member.roleName;
    if (requests.filter((r) => r.member.roleName === role).length === 1) {
      if (role === "chief") {
        return {
          text: '并行执行\n```lcode-team-actions\n{"delegate":[{"to":"backend","goal":"后端"},{"to":"frontend","goal":"前端"},{"to":"tester","goal":"验证"}]}\n```',
        };
      }
      if (role === "backend") {
        return {
          text: "",
          sessionId: "bound-be",
          errorCode: "execution_error",
          errorMessage: legacyError,
        };
      }
      if (role === "frontend") {
        return {
          text: "",
          errorCode: "provider.rate_limited",
          errorMessage: "429 Too Many Requests",
        };
      }
    }
    return { text: role + " completed" };
  });
  try {
    const { room } = await service.createRoom({
      name: "同批恢复",
      members: ["chief", "backend", "frontend", "tester"].map((role) => ({
        memberId: role,
        roleName: role,
        displayName: role,
        isAdmin: role === "chief",
        modelSelection: original,
      })),
    });
    const roomId = room.roomId;
    await service.sendMessage({ roomId, text: "并行处理" });
    await setImmediate();
    const snapshot = await service.getRoomSnapshot({ roomId });
    assert.equal(snapshot?.room.status, "paused_rate_limit");
    await service.controlRoom({
      action: "resumeCheckpoint",
      roomId,
      memberId: "backend",
      modelSelection: replacement,
      applyToAllBlocked: true,
    });
    await setImmediate();
    const settled = await service.getRoomSnapshot({ roomId });
    assert.equal(settled?.room.status, "idle");
    assert.equal(settled?.calls.filter((c) => c.status === "done").length, 3);
    assert.equal(requests.filter((r) => r.member.roleName === "tester").length, 1);
    assert.equal(requests.filter((r) => r.member.roleName === "chief").length, 2);
    const backend = requests.filter((r) => r.member.roleName === "backend").at(-1)!;
    assert.equal(backend.member.boundSessionId, "bound-be");
    assert.deepEqual(backend.modelSelection, original);
    assert.match(backend.prompt, /tester completed/);
    assert.deepEqual(
      requests.filter((r) => r.member.roleName === "frontend").at(-1)?.modelSelection,
      replacement,
    );
  } finally {
    close();
  }
});
