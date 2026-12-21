import assert from "node:assert/strict";
import test from "node:test";
import { parseCommandEnvelope, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeSessionStateSnapshot, TeamMemberLiveTurn } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import { createTeamChatService } from "./node.js";

function waitTick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("agentSessionBridge serializes concurrent first-time worktree creation and persists executionBindingId for sibling reuse", async () => {
  const createPayloads: Array<{
    execution?: {
      mode?: string;
      taskName?: string;
      existingBinding?: { bindingId?: string };
    };
  }> = [];
  let createdCount = 0;
  const sentSessions = new Set<string>();

  const fakeAgent = {
    async sendConversationCommandV4(params: { envelope: unknown }) {
      const parsed = parseCommandEnvelope(params.envelope);
      assert.equal(parsed.ok, true);
      const env = parsed.envelope as CommandEnvelope;
      if (env.type === "sendText" && env.sessionId) sentSessions.add(env.sessionId);
      if (env.type === "createSession") {
        const payload = env.payload as (typeof createPayloads)[number];
        createPayloads.push(payload);
        createdCount += 1;
        const idx = createdCount;
        // 模拟首个成员建树较慢，验证并发第二个成员会等待并复用同一 Worktree binding。
        if (!payload.execution?.existingBinding?.bindingId) {
          await waitTick(120);
        }
        return {
          status: "accepted" as const,
          commandId: env.commandId,
          result: { type: "createSession" as const, sessionId: `wt_sess_${idx}` },
        };
      }
      return { status: "accepted" as const, commandId: env.commandId };
    },
    async readSession(params: { sessionId: string }) {
      return {
        session: {
          sessionId: params.sessionId,
          workspace: {
            workspacePath: "E:/checkout",
            workspaceKey: "E:/checkout",
            originWorkspacePath: "E:/demo-repo",
            executionBindingId: "wt_bind_shared_1",
          },
        },
        runtime: { eventSeq: 2, activeTurnId: undefined, pendingRequestIds: [] },
        projection: { status: "idle", turnCount: 1, pendingPermissions: [] },
        messages: sentSessions.has(params.sessionId)
          ? [
              {
                info: { id: `m_${params.sessionId}`, role: "assistant" },
                parts: [{ type: "text", text: `完成 ${params.sessionId}` }],
              },
            ]
          : [],
      } as unknown as LCodeSessionStateSnapshot;
    },
  } as unknown as ILCodeAgentService;

  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    resolveAgentService: () => fakeAgent,
  });

  try {
    const created = await service.createRoom({
      name: "Worktree 复用测试小队",
      project: {
        workspaceKey: "local:E:/demo-repo",
        workspacePath: "E:/demo-repo",
        projectLabel: "demo-repo",
        isolation: "worktree",
      },
      members: [
        { roleName: "chief", displayName: "Chief", isAdmin: true },
        { roleName: "backend", displayName: "后端工程师" },
        { roleName: "frontend", displayName: "前端工程师" },
      ],
    });

    await service.sendMessage({
      roomId: created.room.roomId,
      text: "@后端工程师 @前端工程师 并行开工",
    });

    for (let i = 0; i < 60; i += 1) {
      const snap = await service.getRoomSnapshot({ roomId: created.room.roomId });
      if (snap && snap.messages.filter((m) => m.senderType === "member").length >= 2) {
        break;
      }
      await waitTick(30);
    }

    assert.equal(createPayloads.length, 2);
    const freshCreates = createPayloads.filter((p) => !p.execution?.existingBinding?.bindingId);
    const reusedCreates = createPayloads.filter(
      (p) => p.execution?.existingBinding?.bindingId === "wt_bind_shared_1",
    );
    assert.equal(freshCreates.length, 1, "Only one member should create the room worktree");
    assert.equal(reusedCreates.length, 1, "Sibling member must reuse existingBinding");

    const finalSnap = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.equal(finalSnap?.room.project?.executionBindingId, "wt_bind_shared_1");
  } finally {
    close();
  }
});

test("team-chat emits progress liveTurns with stripped lcode-team-actions fence and clears them on settle", async () => {
  const settledMessage = Promise.withResolvers<void>();
  const observedLiveSnapshots: TeamMemberLiveTurn[] = [];
  const sent: string[] = [];
  let pollStep = 0;

  const fakeAgent = {
    async sendConversationCommandV4(params: { envelope: unknown }) {
      const parsed = parseCommandEnvelope(params.envelope);
      assert.equal(parsed.ok, true);
      const env = parsed.envelope as CommandEnvelope;
      if (env.type === "sendText") sent.push((env.payload as { text: string }).text);
      if (env.type === "createSession") {
        return {
          status: "accepted" as const,
          commandId: env.commandId,
          result: { type: "createSession" as const, sessionId: "live_sess_1" },
        };
      }
      return { status: "accepted" as const, commandId: env.commandId };
    },
    async readSession({ sessionId, workspacePath }: { sessionId: string; workspacePath: string }) {
      pollStep += 1;
      const settled = pollStep >= 5;
      const active = pollStep < 3;
      const status = pollStep === 1 ? "pending" : "running";
      const text = settled
        ? "最终回复已完成。"
        : (pollStep === 3 ? "正在输出前半段内容" : "正在输出后半段内容") +
          '\n```lcode-team-actions\n{"tasks":[{"title":"hidden';
      return {
        session: { sessionId, workspace: { workspacePath } },
        runtime: {
          eventSeq: pollStep,
          activeTurnId: settled ? undefined : "turn_1",
          pendingRequestIds: [],
        },
        projection: {
          status: settled ? "idle" : "running",
          turnCount: 1,
          activeToolCalls: active ? [{ toolCallId: "tc_1", toolName: "Read", status }] : [],
        },
        messages: [
          {
            info: { messageId: "user", sessionId, role: "user", time: { created: 1 } },
            parts: [{ type: "text", text: sent[0] }],
          },
          {
            info: {
              messageId: "m_live",
              sessionId,
              role: "assistant",
              parentMessageId: "user",
              time: { created: 2 },
            },
            parts: [
              {
                type: "tool",
                callId: "tc_1",
                tool: "Read",
                state: {
                  input: { file_path: "/private/main.ts" },
                  ...(active
                    ? { status: "pending", raw: "" }
                    : { status: "completed", output: "hidden" }),
                },
              },
              ...(active ? [] : [{ type: "text", text }]),
            ],
          },
        ],
      } as unknown as LCodeSessionStateSnapshot;
    },
  } as unknown as ILCodeAgentService;

  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    resolveAgentService: () => fakeAgent,
  });

  const sub = service.onDidChange((event) => {
    // 已完成消息通知发生在清理 liveTurns 之后，不用固定延时猜测最后一次轮询是否返回。
    if (event.kind === "message" && event.seq > 1) settledMessage.resolve();
    if (event.kind === "progress") {
      void service.getRoomSnapshot({ roomId: event.roomId, afterSeq: 1 }).then((snap) => {
        const live = snap?.liveTurns?.[0];
        if (live) observedLiveSnapshots.push(live);
      });
    }
  });

  try {
    const created = await service.createRoom({
      name: "流式进度测试小队",
      project: null,
      members: [{ roleName: "chief", displayName: "Chief", isAdmin: true }],
    });

    await service.sendMessage({ roomId: created.room.roomId, text: "hi" });

    await settledMessage.promise;
    assert.ok(
      observedLiveSnapshots.some(
        (s) => s.phase === "running_tools" && s.activeTools.includes("Read"),
      ),
      "Expected running_tools live phase with Read tool",
    );
    const streamingSnap = observedLiveSnapshots.find((s) => s.phase === "streaming");
    assert.ok(streamingSnap, "Expected streaming live phase");
    assert.equal(streamingSnap.text, "正在输出前半段内容");
    assert.equal(streamingSnap.text.includes("lcode-team-actions"), false);
    assert.ok(observedLiveSnapshots.some((s) => s.text === "正在输出后半段内容"));
    const progress = observedLiveSnapshots.filter((s) => s.toolCount > 0);
    assert.ok(progress.every((s) => s.toolCount === 1 && s.recentTools?.[0]?.target === "main.ts"));
    assert.deepEqual(
      progress.map((s) => s.recentTools?.[0]?.status),
      ["pending", "running", "completed", "completed"],
    );
    assert.doesNotMatch(JSON.stringify(progress), /hidden|private|lcode-team-actions/u);
    assert.equal(sent.length, 1);

    const finalSnap = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.equal(finalSnap?.liveTurns?.length ?? 0, 0, "liveTurns must be cleared after settle");
    assert.ok(finalSnap?.messages.some((m) => m.text.includes("最终回复已完成")));
    assert.deepEqual(
      finalSnap?.messages.find((m) => m.senderType === "member")?.toolSummary?.details,
      ["Read main.ts (completed)"],
    );
  } finally {
    sub.dispose();
    close();
  }
});
