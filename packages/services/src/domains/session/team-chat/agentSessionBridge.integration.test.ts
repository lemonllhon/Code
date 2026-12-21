import assert from "node:assert/strict";
import test from "node:test";
import { parseCommandEnvelope, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import {
  isVisibleSessionSummary,
  isVisibleTaskMeta,
} from "#src/domains/session/agent-host/hiddenInternalSessions.js";
import { completeTeamModelSelection, createTeamChatService } from "./node.js";

function waitTick(ms = 40): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("real agentSessionBridge validates V4 envelopes, worktree intent, read-only disallowlist, and attachments end-to-end", async () => {
  const receivedEnvelopes: CommandEnvelope[] = [];
  const resumedSessions: string[] = [];
  const sessions = new Map<string, LCodeSessionStateSnapshot>();
  let nextSessionIdx = 0;

  const fakeAgentService = {
    async sendConversationCommandV4(params: { envelope: unknown }) {
      const parsed = parseCommandEnvelope(params.envelope);
      assert.equal(
        parsed.ok,
        true,
        "Every TeamChat bridge command must pass strict V4 schema validation",
      );
      const env = parsed.envelope;
      receivedEnvelopes.push(env);

      if (env.type === "createSession") {
        const sessionId = `v4_sess_${++nextSessionIdx}`;
        sessions.set(sessionId, {
          session: {
            sessionId,
            workspace: {
              workspacePath: "E:/checkout",
              workspaceKey: "E:/checkout",
              originWorkspacePath: "E:/zcode-full",
              executionBindingId: "room-tree",
            },
          },
          runtime: { eventSeq: 0, activeTurnId: undefined, pendingRequestIds: [] },
          projection: { status: "idle", turnCount: 0 },
          messages: [],
        } as unknown as LCodeSessionStateSnapshot);
        return {
          status: "accepted" as const,
          commandId: env.commandId,
          result: { type: "createSession" as const, sessionId },
        };
      }

      if (env.type === "sendText" && env.sessionId) {
        const snap = sessions.get(env.sessionId)!;
        const payload = env.payload as { text: string; toolDisallowlist?: string[] };
        const isChief = payload.text.includes('You are "Chief"');
        const replyText =
          isChief && snap.messages.length === 0
            ? '收到需求，先请 @审查专家 看一下附件和登录鉴权方案。\n```lcode-team-actions\n{"delegate":[{"to":"reviewer","goal":"检查登录模块与附件设计图"}]}\n```'
            : isChief
              ? "全部成员已反馈，结论清晰可以推进。"
              : "只读审查通过：未发现越权写操作，接口与附件一致。";
        snap.messages.push({
          info: { id: `m_${snap.messages.length + 1}`, role: "assistant" },
          parts: [
            { type: "text", text: replyText },
            { type: "tool", tool: "Read", state: { status: "completed", title: "Read auth.ts" } },
          ],
        } as unknown as LCodeSessionStateSnapshot["messages"][number]);
        return { status: "accepted" as const, commandId: env.commandId };
      }

      return { status: "accepted" as const, commandId: env.commandId };
    },

    async resumeSession(params: { sessionId: string }) {
      resumedSessions.push(params.sessionId);
      return sessions.get(params.sessionId)!;
    },
    async readSession(params: { sessionId: string }) {
      const snap = sessions.get(params.sessionId);
      assert.ok(snap, `Session ${params.sessionId} should exist`);
      return { ...snap, messages: [...snap.messages] };
    },
  } as unknown as ILCodeAgentService;

  const { service, close } = createTeamChatService({
    dbPath: ":memory:",
    resolveAgentService: (room) =>
      room.project?.workspaceIdentity?.startsWith("ssh:") ? null : fakeAgentService,
  });

  try {
    // 1. 本地 Worktree 项目真实走通 createSession -> sendText(attachments) -> Admin 委派只读 reviewer(toolDisallowlist) -> Admin 汇总
    const created = await service.createRoom({
      name: "V4 协议实跑验证群",
      project: {
        workspaceKey: "local:E:/zcode-full",
        workspacePath: "E:/zcode-full",
        projectLabel: "zcode-full",
        isolation: "worktree",
      },
      members: [
        {
          roleName: "chief",
          displayName: "Chief",
          isAdmin: true,
          modelSelection: { providerId: "openai", modelId: "gpt-5.3" },
        },
        {
          roleName: "reviewer",
          displayName: "审查专家",
          readOnly: true,
          modelSelection: { providerId: "anthropic", modelId: "claude-4.5-sonnet" },
        },
      ],
    });

    await service.sendMessage({
      roomId: created.room.roomId,
      text: "请结合设计图检查登录接口",
      attachments: [
        {
          id: "att_1",
          name: "login-spec.png",
          path: "E:/staged/login-spec.png",
          mimeType: "image/png",
          isImage: true,
          bytes: 2048,
        },
      ],
    });

    for (let i = 0; i < 20; i += 1) {
      const snap = await service.getRoomSnapshot({ roomId: created.room.roomId });
      if (
        snap?.room.status === "idle" &&
        snap.messages.some((m) => m.text.includes("全部成员已反馈"))
      ) {
        break;
      }
      await waitTick(40);
    }

    const finalSnap = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.ok(finalSnap);
    assert.equal(finalSnap.room.status, "idle");
    assert.ok(finalSnap.messages.some((m) => m.text.includes("只读审查通过")));
    assert.ok(finalSnap.messages.some((m) => m.text.includes("全部成员已反馈")));

    const createCmds = receivedEnvelopes.filter((e) => e.type === "createSession");
    assert.equal(createCmds.length, 2);
    assert.deepEqual(resumedSessions, ["v4_sess_1"], "Chief should reuse the original session");
    assert.equal(
      (createCmds[0]!.payload as { execution?: { mode?: string } }).execution?.mode,
      "worktree",
    );

    const sendCmds = receivedEnvelopes.filter((e) => e.type === "sendText");
    assert.equal(sendCmds.length, 3);
    const chiefTurns = sendCmds.filter((command) => command.sessionId === "v4_sess_1");
    assert.equal(chiefTurns.length, 2);
    for (const turn of chiefTurns) {
      const denied = (turn.payload as { toolDisallowlist?: string[] }).toolDisallowlist;
      for (const tool of ["*", "BashBatch", "Edit", "NotebookEdit", "Task", "Agent"]) {
        assert.ok(denied?.includes(tool), `Chief coordination must disable ${tool}`);
      }
    }
    const firstSendPayload = sendCmds[0]!.payload as {
      attachments?: Array<{ ref: string; fileName: string; mime: string }>;
    };
    assert.equal(firstSendPayload.attachments?.[0]?.ref, "E:/staged/login-spec.png");
    assert.equal(firstSendPayload.attachments?.[0]?.fileName, "login-spec.png");

    const reviewerSend = sendCmds.find((c) =>
      (c.payload as { text: string }).text.includes('You are "审查专家"'),
    );
    assert.ok(reviewerSend);
    assert.deepEqual((reviewerSend.payload as { toolDisallowlist?: string[] }).toolDisallowlist, [
      "Edit",
      "Write",
      "NotebookEdit",
    ]);

    // 2. 断连远端 SSH 工作区严格 fail-closed，不得静默落到本机 Host
    const remoteRoom = await service.createRoom({
      name: "断连远端测试群",
      project: {
        workspaceKey: "ssh:devbox:/srv/app",
        workspacePath: "/srv/app",
        workspaceIdentity: "ssh:devbox:/srv/app",
        projectLabel: "remote-app",
        isolation: "shared",
      },
      members: [{ roleName: "chief", displayName: "Chief", isAdmin: true }],
    });
    await service.sendMessage({ roomId: remoteRoom.room.roomId, text: "检查远端日志" });
    await waitTick(80);
    const remoteSnap = await service.getRoomSnapshot({ roomId: remoteRoom.room.roomId });
    assert.equal(remoteSnap?.members[0]?.lastErrorCode, "remote_host_disconnected");
    assert.ok(remoteSnap?.messages.some((m) => m.text.includes("远端 SSH/WSL 工作区尚未连接")));
  } finally {
    close();
  }
});

test("agentSessionBridge completes required reasoningLevel, converges immediate projection.lastError without hanging, and hides bound member sessions", async () => {
  const catalogView = {
    providers: [
      {
        providerId: "oauth:workbuddy-ai",
        models: [
          {
            modelId: "hy4flash-free",
            config: {
              optionSpecs: {
                reasoningLevel: { values: ["low", "medium", "high"] },
                speed: { values: ["default", "fast"] },
              },
            },
          },
        ],
      },
    ],
  };

  // 1. 缺省 reasoningLevel 时自动补齐目录末档与默认速度，避免 CLI 报 Reasoning level is required
  const completed = completeTeamModelSelection(catalogView, {
    providerId: "oauth:workbuddy-ai",
    modelId: "hy4flash-free",
  });
  assert.equal(completed.options?.reasoningLevel, "high");
  assert.equal(completed.options?.speed, "default");

  // 2. CLI 在写入任何 message 前即报 projection.status="error" + lastError：必须立即收敛，不能假卡 10 分钟
  let sentModelSelection: unknown;
  let createdSid = "";
  const fakeFailingAgent = {
    async sendConversationCommandV4(params: { envelope: unknown }) {
      const parsed = parseCommandEnvelope(params.envelope);
      assert.equal(parsed.ok, true);
      const env = parsed.envelope;
      if (env.type === "createSession") {
        createdSid = "v4_err_sess_1";
        return {
          status: "accepted" as const,
          commandId: env.commandId,
          result: { type: "createSession" as const, sessionId: createdSid },
        };
      }
      if (env.type === "sendText") {
        assert.equal((env.payload as { toolDisallowlist?: string[] }).toolDisallowlist, undefined);
        sentModelSelection = (env.payload as { modelSelection?: unknown }).modelSelection;
      }
      return { status: "accepted" as const, commandId: env.commandId };
    },
    async readSession() {
      return {
        sessionId: createdSid,
        runtime: { eventSeq: 2, activeTurnId: undefined, pendingRequestIds: [] },
        projection: {
          status: "error",
          turnCount: 0,
          lastError: {
            type: "invalid_model_request",
            code: "invalid_model_request",
            message: "Reasoning level is required for oauth:workbuddy-ai/hy4flash-free",
          },
        },
        messages: [],
      } as unknown as LCodeSessionStateSnapshot;
    },
  } as unknown as ILCodeAgentService;

  const { service, isInternalSession, close } = createTeamChatService({
    dbPath: ":memory:",
    resolveAgentService: () => fakeFailingAgent,
    resolveModelSelection: async (sel) => completeTeamModelSelection(catalogView, sel),
  });

  try {
    const room = await service.createRoom({
      name: "错误收敛测试群",
      project: null,
      members: [
        {
          roleName: "chief",
          displayName: "Chief",
          isAdmin: true,
          modelSelection: { providerId: "oauth:workbuddy-ai", modelId: "hy4flash-free" },
        },
      ],
    });
    const started = Date.now();
    await service.sendMessage({ roomId: room.room.roomId, text: "你们谁在" });

    for (let i = 0; i < 30; i += 1) {
      const snap = await service.getRoomSnapshot({ roomId: room.room.roomId });
      if (snap?.members[0]?.status === "failed") break;
      await waitTick(30);
    }

    const elapsedMs = Date.now() - started;
    assert.ok(
      elapsedMs < 3000,
      `Immediate projection error should converge fast, got ${elapsedMs}ms`,
    );
    assert.deepEqual(sentModelSelection, {
      providerId: "oauth:workbuddy-ai",
      modelId: "hy4flash-free",
      options: { reasoningLevel: "high", speed: "default" },
    });

    const snap = await service.getRoomSnapshot({ roomId: room.room.roomId });
    assert.equal(snap?.members[0]?.status, "failed");
    assert.equal(snap?.members[0]?.lastErrorCode, "invalid_model_request");
    assert.equal(snap?.room.status, "idle");
    assert.ok(snap?.messages.some((m) => m.text.includes("Reasoning level is required")));

    // 3. 群成员绑定会话与 <lcode_team_context 标题必须被侧栏任务与索引彻底隐藏
    assert.equal(isInternalSession(createdSid, ""), true);
    assert.equal(
      isVisibleSessionSummary({ sessionId: createdSid, title: "", phase: "error" }),
      false,
    );
    assert.equal(
      isVisibleTaskMeta({
        taskId: "sess_legacy_leaked",
        title: '<lcode_team_context room="hoppscotch 协作小队" part="1"> You ...',
      }),
      false,
    );
    assert.equal(isVisibleTaskMeta({ taskId: "sess_normal", title: "排查 LSP 问题" }), true);
  } finally {
    close();
  }
});
