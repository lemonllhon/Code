import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import { createTeamChatService } from "./node.js";
import {
  memberId,
  modelSelection,
  question,
  roomId,
  seedTimeout,
  sessionId,
} from "./test-support/teamChatLateTurnFixture.js";

const lateAnswer = [
  "原任务已完成",
  "```lcode-team-actions",
  '{"delegate":[{"to":"tester","goal":"禁止在恢复后派发新的任务"}]}',
  "```",
].join("\n");
const progress = { action: "resumeCheckpoint", roomId, memberId } as const;
const session = {
  sessionId,
  workspace: {
    workspacePath: "/checkout",
    workspaceKey: "/checkout",
    originWorkspacePath: "/project",
    executionBindingId: "old-tree",
  },
};

function user(messageId: string, text: string, created: number) {
  return {
    info: { messageId, sessionId, role: "user", time: { created } },
    parts: [{ type: "text", text }],
  };
}

function notice(source: "todo_reminder" | "background_task", created: number) {
  const message = user(source, "不属于邀请的系统通知", created);
  return {
    ...message,
    info: {
      ...message.info,
      synthetic: true,
      source,
      visibility: "model-only",
      semantics: {
        origin: "agent_runtime",
        kind: source === "background_task" ? "background_notification" : "todo_reminder",
        uiVisibility: "hidden",
        providerVisibility: "visible",
        transcriptVisibility: "hidden",
      },
    },
  };
}

function answer(parentMessageId: string, text: string, created: number) {
  return {
    info: {
      messageId: "reply-" + created,
      sessionId,
      parentMessageId,
      role: "assistant",
      finish: "stop",
      time: { created, completed: created + 1 },
    },
    parts: [{ type: "text", text }],
  };
}

for (const unrelated of [false, true]) {
  test(
    unrelated
      ? "legacy timeout never recovers an earlier response behind another member session turn"
      : "legacy timeout followed by five busy retries recovers the original result exactly once",
    async (t) => {
      const temp = await mkdtemp(join(tmpdir(), "team-late-"));
      const dbPath = join(temp, "team.sqlite");
      t.after(() => rm(temp, { recursive: true, force: true }));
      const { prompt, otherPrompt } = seedTimeout(dbPath);
      const operations: string[] = [];
      const snapshot = {
        session,
        runtime: { eventSeq: 100, pendingRequestIds: [] },
        projection: { status: "idle", turnCount: unrelated ? 3 : 2 },
        messages: [
          user("old", "历史提问", 2),
          answer("old", "历史答复", 3),
          user("original", prompt, 11),
          answer("original", "开始检查", 12),
          notice("todo_reminder", 20),
          answer("original", lateAnswer, 700_000),
          notice("background_task", 700_100),
          answer("background_task", "后台通知答复", 700_110),
          ...(unrelated
            ? [user("other", otherPrompt, 800_000), answer("other", "无关答复", 800_010)]
            : []),
        ],
      } as unknown as LCodeSessionStateSnapshot;
      const resume = Promise.withResolvers<void>();
      const host: Pick<
        ILCodeAgentService,
        "resumeSession" | "readSession" | "sendConversationCommandV4"
      > = {
        async resumeSession(params) {
          operations.push(`resume:${params.workspacePath}:${params.sessionId}`);
          await resume.promise;
          return snapshot;
        },
        async sendConversationCommandV4({ envelope }) {
          operations.push(envelope.type);
          throw new Error("已受理的任务不应重新派发");
        },
        async readSession() {
          operations.push("read");
          return snapshot;
        },
      };
      const app = createTeamChatService({
        dbPath,
        now: () => 900_000,
        resolveAgentService: () => host as ILCodeAgentService,
      });
      try {
        // 两次点击之间阻塞恢复，第二次不能抢占首个观察者。
        await app.service.controlRoom(progress);
        await app.service.controlRoom(progress);
        assert.deepEqual(operations, ["resume:/project:" + sessionId]);
        resume.resolve();
        await setImmediate();
        if (!unrelated) {
          // 已入账后的旧界面再点一次，也不能新增回复或开启新回合。
          await app.service.controlRoom(progress);
          await setImmediate();
        }
        assert.deepEqual(operations, ["resume:/project:" + sessionId]);
      } finally {
        resume.resolve();
        app.close();
      }
      const reopened = createTeamChatService({ dbPath });
      try {
        const saved = await reopened.service.getRoomSnapshot({ roomId });
        const chief = saved?.members.find((member) => member.memberId === memberId);
        assert.deepEqual(saved?.calls, []);
        assert.equal(saved?.room.project?.executionBindingId, "old-tree");
        assert.equal(chief?.boundSessionId, sessionId);
        assert.deepEqual(chief?.modelSelection, modelSelection);
        assert.equal(chief?.status, unrelated ? "failed" : "idle");
        assert.deepEqual(
          saved?.messages.filter((m) => m.senderType !== "system").map((m) => m.text),
          unrelated ? [question] : [question, "开始检查\n原任务已完成"],
        );
        if (unrelated) {
          assert.equal(chief?.lastReadSeq, 0);
          assert.deepEqual(chief?.lastFailureSource, { kind: "invite", seq: 1 });
        }
      } finally {
        reopened.close();
      }
    },
  );
}

test("observing a still active legacy turn waits through repeated pending snapshots and delivers its result after approval", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "team-approval-"));
  const dbPath = join(temp, "team.sqlite");
  t.after(() => rm(temp, { recursive: true, force: true }));
  const { prompt } = seedTimeout(dbPath);
  const operations: string[] = [];
  const snapshot = (phase: "running" | "pending" | "done") =>
    ({
      session,
      runtime: {
        eventSeq: operations.length,
        activeTurnId: phase === "running" ? "original-turn" : undefined,
        pendingRequestIds: phase === "pending" ? ["confirm"] : [],
      },
      projection: { status: phase === "done" ? "idle" : "running", turnCount: 1 },
      messages: [
        user("original", prompt, 11),
        // 审批中的阶段性回复本身已有结束标记，仍不能当成本轮终态。
        answer("original", phase === "done" ? "审批后完成" : "正在等待", 700_000),
      ],
    }) as unknown as LCodeSessionStateSnapshot;
  let approved = false;
  const finish = Promise.withResolvers<void>();
  const host: Pick<
    ILCodeAgentService,
    "resumeSession" | "readSession" | "sendConversationCommandV4"
  > = {
    async resumeSession(params) {
      operations.push("resume:" + params.sessionId);
      return snapshot("running");
    },
    async readSession(params) {
      operations.push("read:" + params.sessionId);
      if (!approved) return snapshot("pending");
      await finish.promise;
      return snapshot("done");
    },
    async sendConversationCommandV4({ envelope }) {
      operations.push(envelope.type + ":" + envelope.sessionId);
      assert.equal(envelope.type, "resolveInteraction");
      assert.equal((envelope.payload as { interactionId: string }).interactionId, "confirm");
      approved = true;
      return { commandId: envelope.commandId, status: "accepted", revisionAtDecision: 1 };
    },
  };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 900_000 });
  const app = createTeamChatService({
    dbPath,
    resolveAgentService: () => host as ILCodeAgentService,
  });
  const state = () => app.service.getRoomSnapshot({ roomId });
  const poll = async () => {
    t.mock.timers.tick(1_000);
    await setImmediate();
  };
  try {
    await app.service.controlRoom(progress);
    await setImmediate();
    assert.equal((await state())?.members[0]?.status, "working");
    await poll();
    await poll();
    const pending = await state();
    assert.equal(pending?.members[0]?.status, "awaiting_approval");
    assert.equal(pending?.room.status, "paused_approval");
    assert.equal(pending?.approvals.length, 1);
    assert.ok(pending?.approvals[0]);
    assert.equal(pending.approvals[0].interactionId, "confirm");
    assert.equal(pending.approvals[0].status, "pending");
    assert.equal(
      pending.messages.some((msg) => msg.senderType === "member"),
      false,
    );
    const next = await app.service.controlRoom({
      roomId,
      action: "resolveApproval",
      approvalId: pending.approvals[0].approvalId,
      decision: "approve",
    });
    assert.equal(next.approvals[0]?.status, "approved");
    await poll();
    assert.equal((await state())?.members[0]?.status, "working");
    finish.resolve();
    await setImmediate();
    const completed = await state();
    assert.equal(completed?.room.status, "idle");
    assert.equal(completed?.members[0]?.boundSessionId, sessionId);
    assert.equal(completed?.room.project?.executionBindingId, "old-tree");
    assert.deepEqual(
      completed?.messages.filter((msg) => msg.senderType === "member").map((msg) => msg.text),
      ["审批后完成"],
    );
    assert.deepEqual(operations, [
      "resume:" + sessionId,
      "read:" + sessionId,
      "read:" + sessionId,
      "resolveInteraction:" + sessionId,
      "read:" + sessionId,
    ]);
  } finally {
    finish.resolve();
    await setImmediate();
    app.close();
  }
});

test("a reopened room observes the original turn after its prior window closes during readSession", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "team-reopen-"));
  const dbPath = join(temp, "team.sqlite");
  t.after(() => rm(temp, { recursive: true, force: true }));
  const { prompt } = seedTimeout(dbPath);
  const lateRead = Promise.withResolvers<void>();
  const operations: string[] = [];
  const snapshot = (reply?: string) =>
    ({
      session,
      runtime: {
        eventSeq: reply ? 2 : 1,
        activeTurnId: reply ? undefined : "first",
        pendingRequestIds: [],
      },
      projection: { status: reply ? "idle" : "running", turnCount: 1 },
      messages: [
        user("original", prompt, 11),
        ...(reply ? [answer("original", reply, 900_010)] : []),
      ],
    }) as unknown as LCodeSessionStateSnapshot;
  const open = (owner: "old" | "new") => {
    const host: Pick<
      ILCodeAgentService,
      "resumeSession" | "readSession" | "sendConversationCommandV4"
    > = {
      async resumeSession(params) {
        operations.push(owner + ":resume:" + params.sessionId);
        return snapshot(owner === "old" ? undefined : "原任务成功");
      },
      async readSession(params) {
        operations.push(owner + ":read:" + params.sessionId);
        await lateRead.promise;
        return snapshot("旧窗口迟到的结果");
      },
      async sendConversationCommandV4({ envelope }) {
        operations.push(owner + ":" + envelope.type);
        throw new Error("关闭观察窗口不能停止或重发原任务");
      },
    };
    return createTeamChatService({ dbPath, resolveAgentService: () => host as ILCodeAgentService });
  };
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 900_000 });
  const old = open("old");
  try {
    await old.service.controlRoom(progress);
    await setImmediate();
    t.mock.timers.tick(1_000);
    await setImmediate();
    assert.deepEqual(operations, ["old:resume:" + sessionId, "old:read:" + sessionId]);
    // 有活动租约时其他窗口不能拿走观察权。
    const peer = open("new");
    try {
      await peer.service.controlRoom(progress);
      assert.deepEqual(operations, ["old:resume:" + sessionId, "old:read:" + sessionId]);
    } finally {
      peer.close();
    }
  } finally {
    old.close();
  }
  const reopened = open("new");
  try {
    await reopened.service.getRoomSnapshot({ roomId });
    await reopened.service.controlRoom(progress);
    await setImmediate();
    // 旧窗口此时已关闭，迟到的响应不能再触碰关闭的库，也不能覆盖新观察者的结果。
    lateRead.resolve();
    await setImmediate();
    const saved = await reopened.service.getRoomSnapshot({ roomId });
    assert.deepEqual(operations, [
      "old:resume:" + sessionId,
      "old:read:" + sessionId,
      "new:resume:" + sessionId,
    ]);
    assert.equal(saved?.room.status, "idle");
    assert.equal(saved?.room.project?.executionBindingId, "old-tree");
    assert.equal(saved?.members[0]?.boundSessionId, sessionId);
    assert.deepEqual(
      saved?.messages
        .filter((message) => message.senderType === "member")
        .map((message) => message.text),
      ["原任务成功"],
    );
  } finally {
    lateRead.resolve();
    await setImmediate();
    reopened.close();
  }
});
