import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { MemberTurnRunRequest } from "./app/ports.js";
import { createTeamChatService } from "./node.js";

const original = { providerId: "p", modelId: "original" };
const replacement = { providerId: "p", modelId: "replacement" };
const members = ["chief", "backend", "tester", "reviewer"].map((role) => ({
  memberId: role,
  roleName: role,
  displayName: role,
  isAdmin: role === "chief",
  modelSelection: original,
}));
const delegation = {
  delegate: members.slice(1).map(({ memberId }) => ({
    to: memberId,
    goal: memberId + " task",
  })),
};

test("parallel direct invite can retry a second failure without replacing another active invite", async () => {
  const other = Promise.withResolvers<void>();
  const requests: MemberTurnRunRequest[] = [];
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner: {
      async runMemberTurn(req) {
        requests.push(req);
        if (req.member.memberId === "tester") {
          await other.promise;
          return { text: "done" };
        }
        return req.modelSelection?.modelId === "original"
          ? { text: "", errorCode: "provider.failed", sessionId: "original-session" }
          : { text: "ok" };
      },
      async stopMemberSession() {
        assert.fail("no cancellation");
      },
      async resolveMemberApproval() {
        assert.fail("no approval");
      },
    },
  });
  try {
    const {
      room: { roomId },
    } = await service.createRoom({ name: "parallel", members });
    await service.sendMessage({ roomId, text: "@backend 原始请求" });
    await setImmediate();
    await service.sendMessage({ roomId, text: "@tester 另一个请求" });
    await setImmediate();
    const input = { roomId, action: "resumeCheckpoint" as const, memberId: "backend" };
    await service.controlRoom(input);
    await setImmediate();
    const failed = await service.getRoomSnapshot({ roomId });
    assert.equal(failed?.room.status, "running");
    assert.equal(failed?.members.find((m) => m.memberId === "backend")?.status, "failed");
    await service.controlRoom({ ...input, modelSelection: replacement });
    await setImmediate();
    assert.deepEqual(
      requests.map((r) => r.member.memberId),
      ["backend", "tester", "backend", "backend"],
    );
    for (const req of requests.slice(2)) {
      assert.match(req.prompt, /原始请求/u);
      assert.doesNotMatch(req.prompt, /另一个请求/u);
      assert.equal(req.member.boundSessionId, "original-session");
    }
    other.resolve();
    await setImmediate();
    assert.equal((await service.getRoomSnapshot({ roomId }))?.room.status, "idle");
  } finally {
    other.resolve();
    await setImmediate();
    close();
  }
});

for (const order of ["retry first", "sibling first", "together"]) {
  test(`parallel failed delegation retries only its original call and summarizes once: ${order}`, async () => {
    const sibling = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const requests: MemberTurnRunRequest[] = [];
    const { service, close } = createTeamChatService({
      dbPath: ":memory:",
      memberRunner: {
        async runMemberTurn(req) {
          requests.push(req);
          const id = req.member.memberId;
          if (id === "chief" && !req.prompt.includes("<verified_completed_work>")) {
            return { text: "```lcode-team-actions\n" + JSON.stringify(delegation) + "\n```" };
          }
          if (id === "tester") await sibling.promise;
          if (id === "backend") {
            if (!req.member.boundSessionId) {
              return {
                text: "",
                sessionId: "original-session",
                errorCode: "provider.failed",
                errorMessage: "409 reserve-unverifiable",
              };
            }
            await retry.promise;
          }
          return { text: id + " finished" };
        },
        async stopMemberSession() {
          assert.fail("no cancellation");
        },
        async resolveMemberApproval() {
          assert.fail("no approval");
        },
      },
    });
    try {
      const {
        room: { roomId },
      } = await service.createRoom({
        name: "parallel",
        members,
        project: { workspacePath: "/demo", workspaceKey: "/demo", isolation: "shared" },
      });
      const snapshot = async () => (await service.getRoomSnapshot({ roomId }))!;
      await service.sendMessage({ roomId, text: "开始" });
      await setImmediate();
      const before = await snapshot();
      const failed = before.calls.find((call) => call.targetMemberId === "backend")!;
      assert.equal(failed.status, "failed");
      assert.equal(before.room.status, "running");
      await service.controlRoom({ roomId, action: "resumeCheckpoint" });
      await service.controlRoom({ roomId, action: "resumeCheckpoint", memberId: "tester" });
      const directive = await service.sendMessage({ roomId, text: "继续" });
      assert.equal(directive.resumedCheckpoint, false);
      assert.equal(requests.length, 4);
      const switchModel = order !== "retry first";
      const resume = () =>
        service.controlRoom({
          action: "resumeCheckpoint",
          roomId,
          memberId: "backend",
          ...(switchModel ? { modelSelection: replacement } : {}),
        });
      await Promise.all([resume(), resume()]);
      await setImmediate();
      const active = await snapshot();
      assert.equal(requests.length, 5);
      assert.equal(requests.at(-1)?.member.boundSessionId, "original-session");
      assert.deepEqual(requests.at(-1)?.modelSelection, switchModel ? replacement : original);
      assert.match(requests.at(-1)!.prompt, /backend task/u);
      assert.match(requests.at(-1)!.prompt, /reviewer finished/u);
      assert.equal(active.tasks.length, 3);
      assert.equal(active.calls.find((c) => c.callId === failed.callId)?.attempt, 2);
      assert.equal(
        active.tasks.find((c) => c.taskId === "task_" + failed.callId)?.status,
        "active",
      );
      for (const call of before.calls.filter((c) => c !== failed)) {
        assert.deepEqual(
          active.calls.find((c) => c.callId === call.callId),
          call,
        );
      }
      if (order !== "together") {
        (order === "retry first" ? retry : sibling).resolve();
        await setImmediate();
        assert.equal(requests.length, 5);
        assert.equal((await snapshot()).room.status, "running");
      }
      retry.resolve();
      sibling.resolve();
      await setImmediate();
      assert.equal(requests.length, 6);
      assert.equal(requests.at(-1)?.member.memberId, "chief");
      for (const id of ["backend", "tester", "reviewer"]) {
        assert.ok(requests.at(-1)!.prompt.includes(id + " finished"));
      }
      const settled = await snapshot();
      assert.equal(settled.room.status, "idle");
      assert.ok(settled.calls.every((c) => c.status === "done"));
      assert.ok(settled.tasks.every((task) => task.status === "done"));
    } finally {
      retry.resolve();
      sibling.resolve();
      await setImmediate();
      close();
    }
  });
}
