import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { teamMessageSchema, type TeamApproval, type TeamMember } from "@lcode/shared";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";
import type { TeamMemberExecutionPort } from "./app/ports.js";
import { createTeamChatAppService } from "./app/service.js";
import { shouldObserveMemberTurn } from "./app/shouldObserveMemberTurn.js";

const model = { providerId: "fixture", modelId: "original" };
const replacement = { providerId: "fixture", modelId: "other" };

async function setup(t: TestContext, overrides: Partial<TeamMemberExecutionPort>) {
  const store = new TeamChatSqliteStore(":memory:");
  const { service, dispose } = createTeamChatAppService({
    store,
    runner: {
      async runMemberTurn() {
        return { text: "done" };
      },
      async stopMemberSession() {},
      async resolveMemberApproval() {},
      ...overrides,
    },
  });
  t.after(async () => {
    await setImmediate();
    dispose();
    store.close();
  });
  const { room, members } = await service.createRoom({
    name: "test",
    members: ["chief", "tester", "backend"].map((role) => ({
      memberId: role,
      roleName: role,
      displayName: role,
      isAdmin: role === "chief",
      modelSelection: model,
    })),
  });
  const { roomId } = room;
  const approval = (
    key: string,
    status: TeamMember["status"] = "awaiting_approval",
    childSessionId = "original",
  ) => {
    store.updateRoom({ ...store.getRoom(roomId)!, status: "paused_approval" });
    store.upsertMember(roomId, {
      ...members[0]!,
      status,
      boundSessionId: childSessionId,
      lastErrorCode: status === "failed" ? "member_turn_timeout" : undefined,
    });
    const entry: TeamApproval = {
      roomId,
      memberId: "chief",
      approvalId: key,
      interactionId: "interaction-" + key,
      childSessionId,
      title: "test",
      detail: "",
      riskLevel: "high",
      status: "pending",
      createdAt: 1,
    };
    store.upsertApproval(entry);
    return (decision: "approve" | "reject" = "approve") =>
      service.controlRoom({ roomId, action: "resolveApproval", approvalId: key, decision });
  };
  return { service, store, roomId, approval, snapshot: () => store.getRoomSnapshot(roomId)! };
}

test("approval stays pending until the Host accepts, sharing the first decision and permitting retry after failure", async (t) => {
  const gate = Promise.withResolvers<void>();
  const decisions: string[] = [];
  const f = await setup(t, {
    async resolveMemberApproval({ decision }) {
      decisions.push(decision);
      if (decisions.length === 1) await gate.promise;
    },
  });
  const resolve = f.approval("one");
  const first = resolve();
  const duplicate = resolve("reject");
  const pending = f.snapshot();
  gate.reject(new Error("offline"));
  await Promise.all([assert.rejects(first, /offline/), assert.rejects(duplicate, /offline/)]);
  for (const snap of [pending, f.snapshot()]) {
    assert.equal(snap.approvals[0]?.status, "pending");
    assert.equal(snap.members[0]?.status, "awaiting_approval");
    assert.equal(snap.room.status, "paused_approval");
    assert.equal(snap.messages.length, 0);
  }
  const accepted = await resolve("reject");
  await resolve();
  assert.deepEqual(decisions, ["approve", "reject"]);
  assert.equal(accepted.approvals[0]?.status, "rejected");
  assert.equal(f.snapshot().messages.length, 1);
});

test("an absent Host never closes an approval or records an undelivered decision", async (t) => {
  const f = await setup(t, createAgentSessionBridge({ resolveAgentService: () => null }));
  await assert.rejects(f.approval("offline")(), /TEAM_APPROVAL_HOST_UNAVAILABLE/);
  assert.equal(f.snapshot().approvals[0]?.status, "pending");
  assert.equal(f.snapshot().messages.length, 0);
});

test("an acknowledged approval preserves newer room edits and another pending request", async (t) => {
  const gate = Promise.withResolvers<void>();
  const f = await setup(t, {
    async resolveMemberApproval() {
      await gate.promise;
    },
  });
  const one = f.approval("one");
  const two = f.approval("two");
  const first = one();
  await f.service.mutateRoom({ kind: "rename", roomId: f.roomId, name: "new" });
  gate.resolve();
  const after = await first;
  assert.equal(after.room.status, "paused_approval");
  assert.equal(after.members[0]?.status, "awaiting_approval");
  assert.equal(after.approvals.filter((a) => a.status === "pending").length, 1);
  assert.equal((await two()).room.name, "new");
});

test("late approval delivery cannot overwrite a project change or post in the next part", async (t) => {
  const gate = Promise.withResolvers<void>();
  const f = await setup(t, {
    async resolveMemberApproval() {
      await gate.promise;
    },
  });
  const resolve = f.approval("old", "failed");
  const answer = resolve();
  const changed = await f.service.mutateRoom({
    kind: "bindProject",
    roomId: f.roomId,
    project: { isolation: "shared", workspacePath: "/next", workspaceKey: "/next" },
  });
  gate.resolve();
  await answer;
  const latest = f.snapshot();
  assert.equal(latest.room.partIndex, changed?.room.partIndex);
  assert.equal(latest.room.status, "idle");
  assert.equal(latest.members[0]?.boundSessionId, undefined);
  assert.equal(latest.messages.length, changed?.messages.length);
  await assert.rejects(resolve(), /原会话已变更/);
  const current = await f.approval("current", "failed", "next")();
  assert.equal(current.room.status, "idle");
  assert.equal(current.approvals.find((a) => a.approvalId === "current")?.status, "approved");
});

test("resolving a legacy timeout approval leaves the original checkpoint usable", async (t) => {
  const f = await setup(t, {});
  const result = await f.approval("old", "failed")();
  assert.equal(result.room.status, "idle");
  assert.equal(result.members[0]?.status, "failed");
  assert.equal(result.members[0]?.lastErrorCode, "member_turn_timeout");
});

test("typing continue with a legacy timeout keeps the original invite even without source metadata", async (t) => {
  const observed: (number | undefined)[] = [];
  const f = await setup(t, {
    async runMemberTurn(req) {
      observed.push(req.observeTurn?.invite?.seq);
      return { text: "原回合已完成" };
    },
  });
  const { roomId, store } = f;
  const fields = { roomId, partIndex: 1, mentions: [], attachments: [], createdAt: 1 };
  const original = store.appendMessage(roomId, {
    ...fields,
    messageId: "original",
    envelope: "invite",
    senderType: "user",
    senderName: "你",
    text: "查问题",
  });
  store.appendMessage(roomId, {
    ...fields,
    messageId: "timeout",
    envelope: "event",
    senderType: "system",
    senderName: "系统",
    text: "Member turn timed out waiting for completion.",
    meta: { kind: "member_failed", memberId: "chief" },
  });
  store.upsertMember(roomId, {
    ...f.snapshot().members[0]!,
    status: "failed",
    lastErrorCode: "session_unavailable",
    lastErrorMessage: "旧会话恢复失败",
    boundSessionId: "original",
  });
  const receipt = await f.service.sendMessage({ roomId, text: "继续" });
  await setImmediate();
  assert.deepEqual(observed, [original.seq]);
  assert.equal(receipt.resumedCheckpoint, true);
});

test("old, foreign and user-authored timeout text cannot turn an unsent invitation into a progress check", async (t) => {
  const f = await setup(t, {});
  const chief = {
    ...f.snapshot().members[0]!,
    lastErrorCode: "session_unavailable",
    lastReadSeq: 4,
  };
  const failed = teamMessageSchema.parse({
    roomId: f.roomId,
    seq: 6,
    messageId: "timeout",
    envelope: "event",
    senderType: "system",
    senderName: "system",
    text: "Chief 执行失败：Member turn timed out waiting for completion.",
    meta: { kind: "member_failed", memberId: "chief" },
    createdAt: 1,
  });
  assert.equal(shouldObserveMemberTurn(chief, [failed], 5), true);
  assert.equal(shouldObserveMemberTurn(chief, [{ ...failed, seq: 4 }], 3), false);
  assert.equal(
    shouldObserveMemberTurn(chief, [failed, { ...failed, seq: 8, senderType: "user" }]),
    false,
  );
  assert.equal(shouldObserveMemberTurn(chief, [{ ...failed, senderType: "user" }], 5), false);
  assert.equal(shouldObserveMemberTurn({ ...chief, memberId: "tester" }, [failed], 5), false);
});

for (const kind of [
  "invitation",
  "overwritten timeout",
  "mixed delegation",
  "completed delegation",
] as const) {
  test(`progress check isolates an uncertain turn without changing models or running a summary: ${kind}`, async (t) => {
    const roles: string[] = [];
    const observed: string[] = [];
    const invited = kind === "invitation" || kind === "overwritten timeout";
    const f = await setup(t, {
      async runMemberTurn(req) {
        const role = req.member.roleName;
        if (req.observeTurn) observed.push(role);
        const first = !roles.includes(role);
        roles.push(role);
        if (first && !invited && role === "chief") {
          return {
            text: '委派\n```lcode-team-actions\n{"delegate":[{"to":"tester","goal":"测试"},{"to":"backend","goal":"后端"}]}\n```',
          };
        }
        if (first && role === "tester") {
          const failure =
            kind === "invitation"
              ? {
                  errorCode: "session_unavailable",
                  errorMessage: "原会话仍在执行或等待审批，消息未发送。",
                }
              : {
                  errorCode:
                    kind === "completed delegation"
                      ? "member_turn_unconfirmed"
                      : "member_turn_timeout",
                  errorMessage: "Member turn timed out waiting for completion.",
                };
          return { text: "", ...failure, sessionId: "test-session" };
        }
        if (first && role === "backend" && kind !== "completed delegation") {
          return { text: "", errorCode: "execution_error" };
        }
        return { text: "done" };
      },
    });
    const { roomId } = f;
    await f.service.sendMessage({ roomId, text: invited ? "@所有人 处理" : "委派" });
    await setImmediate();
    if (kind === "overwritten timeout") {
      const tester = f.snapshot().members.find((m) => m.memberId === "tester")!;
      f.store.upsertMember(roomId, {
        ...tester,
        lastErrorCode: "session_unavailable",
        lastErrorMessage: "恢复失败",
      });
    }
    const count = roles.length;
    await f.service.controlRoom({
      action: "resumeCheckpoint",
      roomId,
      applyToAllBlocked: true,
      modelSelection: replacement,
    });
    await setImmediate();
    const settled = f.snapshot();
    assert.deepEqual(roles.slice(count), ["tester"]);
    assert.deepEqual(observed, ["tester"]);
    for (const member of settled.members) assert.deepEqual(member.modelSelection, model);
    assert.ok(settled.messages.some((msg) => /原任务进度/.test(msg.text)));
    if (!invited) {
      assert.ok(settled.calls.every((call) => call.attempt === 1));
      assert.equal(settled.calls.find((c) => c.targetMemberId === "tester")?.status, "done");
      assert.equal(settled.tasks.find((task) => task.ownerMemberId === "tester")?.status, "done");
      assert.equal(
        settled.calls.find((c) => c.targetMemberId === "backend")?.status,
        kind === "mixed delegation" ? "failed" : "done",
      );
    }
  });
}
