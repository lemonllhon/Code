import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { TeamRoomSnapshot } from "@lcode/shared";
import type { MemberTurnRunRequest, TeamMemberExecutionPort } from "./app/ports.js";
import { createTeamChatService } from "./node.js";

function action(body: unknown) {
  return "\n```lcode-team-actions\n" + JSON.stringify(body) + "\n```";
}

const roster = [
  { memberId: "lead", roleName: "chief", displayName: "Chief", isAdmin: true },
  { memberId: "m1", roleName: "dev", displayName: "开发" },
  { memberId: "m2", roleName: "review", displayName: "评审", readOnly: true },
];

async function setup(
  t: TestContext,
  run: TeamMemberExecutionPort["runMemberTurn"],
  members = roster,
) {
  const requests: MemberTurnRunRequest[] = [];
  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    memberRunner: {
      async runMemberTurn(r) {
        requests.push(r);
        return run(r);
      },
      async stopMemberSession() {},
      async resolveMemberApproval() {},
    },
  });
  t.after(close);
  const {
    room: { roomId },
  } = await service.createRoom({ name: "协作", members });
  const snapshot = async (afterSeq = 0) => (await service.getRoomSnapshot({ roomId, afterSeq }))!;
  const send = async (text: string) => {
    const receipt = await service.sendMessage({ roomId, text });
    await setImmediate();
    return receipt;
  };
  return { service, roomId, requests, snapshot, send };
}

test("a task-only action reaches message subscribers without polling or another invite", async (t) => {
  const { service, snapshot, send } = await setup(t, async () => ({
    text: action({ tasks: [{ action: "open", title: "记录复核" }] }),
  }));
  const snapshots: Promise<TeamRoomSnapshot>[] = [];
  const sub = service.onDidChange((e) => {
    snapshots.push(snapshot(e.seq));
  });
  t.after(() => sub.dispose());
  await send("@Chief 在任务板记录复核");
  assert.equal((await snapshot()).tasks.length, 1);
  assert.equal((await Promise.all(snapshots)).at(-1)?.tasks[0]?.title, "记录复核");
});

test("cards follow each assigned call before the barrier and through 429 retry", async (t) => {
  const finish = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  let attempt = 0;
  const { requests, send, snapshot } = await setup(t, async (r) => {
    if (r.member.isAdmin)
      return {
        text: r.prompt.includes("<verified_completed_work>")
          ? "已汇总"
          : action({
              delegate: [
                { to: "dev", goal: "实现接口", taskTitle: "实现" },
                { to: "review", goal: "审核协议" },
              ],
            }),
      };
    if (r.member.memberId === "m1") await finish.promise;
    else if (!attempt++) return { text: "", errorCode: "provider.rate_limited" };
    else await retry.promise;
    return { text: "通过" };
  });
  const receipt = await send("请实现接口并审核协议");
  const early = await snapshot(receipt.seq);
  assert.equal(early.tasks.length, 2);
  assert.equal(early.tasks.find((task) => task.ownerMemberId === "m1")?.status, "active");
  const review = early.tasks.find((task) => task.ownerMemberId === "m2");
  assert.equal(review?.status, "blocked");
  finish.resolve();
  await setImmediate();
  const resumed = await send("继续");
  assert.equal(resumed.resumedCheckpoint, true);
  const during = await snapshot(resumed.seq);
  assert.equal(during.tasks.find((task) => task.taskId === review.taskId)?.status, "active");
  assert.equal(during.tasks.find((task) => task.title === "实现")?.status, "done");
  retry.resolve();
  await setImmediate();
  const end = await snapshot();
  assert.equal(end.tasks.length, 2);
  assert.ok(end.tasks.every((task) => task.status === "done" && task.resultSummary === "通过"));
  assert.deepEqual(
    requests.map((r) => r.member.memberId),
    ["lead", "m1", "m2", "m2", "lead"],
  );
});

test("an unaddressed work request routes through a tool-free coordinator, unique members, and one summary", async (t) => {
  const finish = Promise.withResolvers<void>();
  const { requests, send, snapshot } = await setup(t, async (r) => {
    if (r.member.isAdmin)
      return r.prompt.includes("<verified_completed_work>")
        ? { text: "已汇总" }
        : {
            sessionId: "original",
            text: action({
              delegate: [
                { to: "m1", goal: "检查接口", taskTitle: "查接口" },
                { to: "@开发", goal: "重复" },
                { to: "m2", goal: "只读评审" },
                { to: "不存在", goal: "无效" },
                { to: "lead", goal: "自派" },
              ],
            }),
          };
    await finish.promise;
    return { text: r.member.displayName + "完成" };
  });
  await send("检查项目接口并出具审计报告");
  assert.equal(requests[0]?.coordinationOnly, true);
  assert.match(requests[0]!.prompt, /"memberId":"m1"/);
  assert.match(requests[0]!.prompt, /"memberId":"m2".*"readOnly":true/);
  assert.doesNotMatch(requests[0]!.prompt, /"to":"backend"/);
  assert.deepEqual(
    requests.slice(1).map((r) => r.member.memberId),
    ["m1", "m2"],
  );
  assert.ok(requests.slice(1).every((r) => !r.coordinationOnly));
  const running = await snapshot();
  assert.equal(running.room.status, "running");
  assert.equal(running.calls.length, 2);
  assert.equal(running.tasks.length, 2);
  assert.ok(running.tasks.every((task) => task.status === "active"));
  assert.ok(!running.messages.some((m) => m.text === "已完成任务。"));
  await send("继续");
  assert.equal(requests.length, 3);
  finish.resolve();
  await setImmediate();
  assert.equal(requests.length, 4);
  assert.equal(requests.at(-1)?.coordinationOnly, true);
  assert.equal(requests.at(-1)?.member.boundSessionId, "original");
  assert.match(requests.at(-1)!.prompt, /开发完成/);
  assert.match(requests.at(-1)!.prompt, /评审完成/);
  assert.equal((await snapshot()).room.status, "idle");
});

test("direct invitations, including @all, and solo rooms retain their own tool permissions", async (t) => {
  const direct = await setup(t, async () => ({ text: "直接回答" }));
  await direct.send("@Chief 检查这个文件");
  await direct.send("@开发 检查接口");
  await direct.send("@所有人 报告进度");
  assert.deepEqual(
    direct.requests.map((r) => r.member.memberId),
    ["lead", "m1", "lead", "m1", "m2"],
  );
  assert.ok(direct.requests.every((r) => !r.coordinationOnly));
  const solo = await setup(t, async () => ({ text: "完成" }), roster.slice(0, 1));
  await solo.send("检查这个文件");
  assert.ok(!solo.requests[0]?.coordinationOnly);
});

test("continue observes a previously sent turn in an idle room and ignores the late delegation", async (t) => {
  const { send, snapshot, requests } = await setup(t, async (req) =>
    req.observeTurn
      ? {
          text: "原结果" + action({ delegate: [{ to: "dev", goal: "禁止再次派发" }] }),
        }
      : {
          text: "",
          sessionId: "original",
          errorCode: "member_turn_unconfirmed",
          observedMessageId: "old-id",
        },
  );
  const invite = await send("检查项目");
  const check = await send("继续");
  assert.equal(check.resumedCheckpoint, true);
  assert.deepEqual(check.invitedMemberIds, []);
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.observeTurn?.invite?.seq, invite.seq);
  assert.equal(requests[1]?.observeTurn?.messageId, "old-id");
  assert.equal((await snapshot()).tasks.length, 0);
});

test("cancelled delegates settle their cards without starting a new Chief turn", async (t) => {
  const { service, roomId, send, snapshot, requests } = await setup(t, async (req) => {
    if (req.member.isAdmin)
      return {
        text: req.prompt.includes("<verified_completed_work>")
          ? "汇总"
          : action({ delegate: [{ to: "dev", goal: "验证" }] }),
      };
    await new Promise<void>((resolve) =>
      req.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { text: "", cancelled: true };
  });
  await send("请帮忙验证");
  await service.controlRoom({ roomId, action: "stopAll" });
  await setImmediate();
  assert.equal(requests.length, 2);
  assert.equal((await snapshot()).tasks[0]?.status, "cancelled");
});

test("a missing dispatch decision is requested once in the same session without resending the work", async (t) => {
  const { send, requests, snapshot } = await setup(t, async (req) => {
    if (!req.member.isAdmin) return { text: "已完成评审" };
    if (req.prompt.includes("<verified_completed_work>")) return { text: "汇总" };
    if (!req.member.boundSessionId) {
      req.onSessionBound?.("chief-session");
      req.onMessageObserved?.("first-message");
      return { sessionId: "chief-session", text: "我会自行运行并出具报告" };
    }
    return {
      sessionId: "chief-session",
      text: action({ delegate: [{ to: "m2", goal: "审查代码" }] }),
    };
  });
  await send("检查项目并出具专门审计报告");
  assert.deepEqual(
    requests.map((r) => r.member.memberId),
    ["lead", "lead", "m2", "lead"],
  );
  assert.equal(requests[1]?.coordinationOnly, true);
  assert.equal(requests[1]?.member.boundSessionId, "chief-session");
  assert.equal(requests[1]?.attachments, undefined);
  assert.doesNotMatch(requests[1]!.prompt, /专门审计报告/);
  const end = await snapshot();
  assert.equal(end.tasks.length, 1);
  assert.equal(end.tasks[0]?.ownerMemberId, "m2");
  assert.ok(!end.messages.some((m) => m.text.includes("自行运行")));
});

test("invalid actions and prose do not wake members, insert fake cards, or silently claim delegation", async (t) => {
  const { send, requests, snapshot } = await setup(t, async (req) => {
    req.onSessionBound?.("session");
    req.onMessageObserved?.("new-message");
    return { sessionId: "session", text: "已委派 @开发\n```lcode-team-actions\n{bad}\n```" };
  });
  await send("请修复问题");
  assert.equal(requests.length, 2);
  assert.ok(requests.every((r) => r.member.isAdmin));
  const end = await snapshot();
  assert.equal(end.tasks.length, 0);
  assert.ok(end.messages.some((m) => m.text.includes("未派发")));
});

test("explicit discussion decision does not trigger format followup or delegation", async (t) => {
  const { send, requests, snapshot } = await setup(t, async (req) => {
    req.onSessionBound?.("session");
    req.onMessageObserved?.("user-message");
    return { sessionId: "session", text: "大家好" + action({ delegate: [] }) };
  });
  await send("你好");
  assert.equal(requests.length, 1);
  assert.equal((await snapshot()).messages.at(-1)?.text, "大家好");
});

test("summary echo and model task actions cannot replay a finished assignment or overwrite its card", async (t) => {
  let chiefs = 0;
  const { send, requests, snapshot } = await setup(t, async (req) => {
    if (req.member.isAdmin)
      return ++chiefs > 2
        ? { text: "结束" }
        : {
            text: action({
              delegate: [
                {
                  to: chiefs === 1 ? "m1" : "@开发",
                  goal: chiefs === 1 ? "检查 接口" : "检查   接口",
                },
              ],
            }),
          };
    const taskId = (await snapshot()).tasks[0]!.taskId;
    return {
      text:
        "证据" +
        action({
          tasks: [
            { taskId, action: "cancel" },
            { taskId, action: "open", title: "恶意覆盖" },
          ],
        }),
    };
  });
  await send("检查接口");
  assert.equal(requests.length, 3);
  const end = await snapshot();
  assert.equal(end.tasks.length, 1);
  assert.equal(end.tasks[0]?.status, "done");
  assert.equal(end.tasks[0]?.resultSummary, "证据");
});

test("continue does not automatically replay a stale regular failure", async (t) => {
  const { send, requests } = await setup(t, async (req) =>
    req.member.isAdmin
      ? { text: "行" + action({ delegate: [] }) }
      : { text: "", errorCode: "execution_error" },
  );
  await send("@开发 检查");
  await send("打个招呼");
  assert.equal((await send("继续")).resumedCheckpoint, false);
  assert.equal(requests.filter((r) => !r.member.isAdmin).length, 1);
});

test("a quoted example, ambiguous role or pasted placeholder cannot start a real member turn", async (t) => {
  const replies = [
    action({ delegate: [{ to: "m1", goal: "示例" }] }) + "\n只是示例",
    action({ delegate: [{ to: "dev", goal: "身份不明确" }] }),
    action({ delegate: [{ to: "m1", goal: "<specific assignment>" }] }),
  ];
  const { send, snapshot, requests } = await setup(
    t,
    async () => ({ text: replies.shift() ?? "禁止派发" }),
    [...roster, { memberId: "m3", roleName: "dev", displayName: "开发二" }],
  );
  for (let i = 0; i < 3; i++) await send("说明如何委派");
  assert.equal(requests.length, 3);
  assert.equal((await snapshot()).calls.length, 0);
});

test("no format correction can get through after an error, tool work, or when checking a late result", async (t) => {
  for (const result of [
    { text: "", errorCode: "execution_error" },
    {
      text: "上一版已使用工具",
      toolSummary: { toolCount: 1, editedFiles: 1, elapsedMs: 123, details: [] },
    },
  ]) {
    const { requests, send, snapshot } = await setup(t, async (req) => {
      req.onSessionBound?.("legacy");
      req.onMessageObserved?.("message");
      return { sessionId: "legacy", ...result };
    });
    await send("检查文件");
    assert.equal(requests.length, 1);
    assert.equal((await snapshot()).tasks.length, 0);
  }
});

test("a redundant open action in the plan cannot add a duplicate Chief card", async (t) => {
  const { send, snapshot } = await setup(t, async (req) => ({
    text:
      req.member.isAdmin && !req.prompt.includes("<verified_completed_work>")
        ? action({
            delegate: [{ to: "m2", goal: "复核设计文档", taskTitle: "复核" }],
            tasks: [{ action: "open", title: "复核" }],
          })
        : "复核通过",
  }));
  await send("复核设计文档");
  const { tasks } = await snapshot();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]?.ownerMemberId, "m2");
});
