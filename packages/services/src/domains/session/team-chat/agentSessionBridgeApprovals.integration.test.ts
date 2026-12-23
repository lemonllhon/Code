import assert from "node:assert/strict";
import test from "node:test";
import {
  commandPayloadSchemas,
  parseCommandEnvelope,
  type CommandEnvelope,
} from "@lcode/shared/lcode-protocol-v4";
import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import { createTeamChatService } from "./node.js";

function waitTick(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("agentSessionBridge extracts real pendingPermissions detail, sends optionId=allowOnce/allowAlways/deny on resolveInteraction, and forwards room permissionMode", async () => {
  const seenEnvelopes: CommandEnvelope[] = [];
  let approvalResolvedOption: string | undefined;
  let pendingApproved = false;
  let messageCount = 0;

  const fakeAgent = {
    async sendConversationCommandV4(params: { envelope: unknown }) {
      const parsed = parseCommandEnvelope(params.envelope);
      assert.equal(parsed.ok, true);
      const env = parsed.envelope;
      seenEnvelopes.push(env);

      if (env.type === "createSession") {
        return {
          status: "accepted" as const,
          commandId: env.commandId,
          result: { type: "createSession" as const, sessionId: "v4_perm_sess_1" },
        };
      }
      if (env.type === "resolveInteraction") {
        const payload = env.payload as { answer?: { optionId?: string; action?: string } };
        approvalResolvedOption = payload.answer?.optionId;
        pendingApproved =
          payload.answer?.optionId === "allowOnce" || payload.answer?.optionId === "allowAlways";
        messageCount = 1;
        return { status: "accepted" as const, commandId: env.commandId };
      }
      return { status: "accepted" as const, commandId: env.commandId };
    },
    async readSession() {
      if (!pendingApproved) {
        return {
          sessionId: "v4_perm_sess_1",
          runtime: {
            eventSeq: 1,
            activeTurnId: "turn_1",
            pendingRequestIds: ["perm_bash_1"],
          },
          projection: {
            status: "running",
            turnCount: 1,
            pendingPermissions: [
              {
                requestId: "perm_bash_1",
                toolCallId: "tc_1",
                toolName: "BashBatch",
                reason: "需要确认只读环境检查命令",
                riskLevel: "medium",
                input: { command: "lcode --version" },
                options: [
                  { optionId: "allowOnce", label: "允许本次", kind: "allow_once" },
                  { optionId: "allowAlways", label: "始终允许", kind: "allow_always" },
                  { optionId: "deny", label: "拒绝", kind: "reject_once" },
                ],
                requestedAt: Date.now(),
              },
            ],
          },
          messages: [],
        } as unknown as LCodeSessionStateSnapshot;
      }
      return {
        sessionId: "v4_perm_sess_1",
        runtime: { eventSeq: 2, activeTurnId: undefined, pendingRequestIds: [] },
        projection: { status: "idle", turnCount: 1, pendingPermissions: [] },
        messages:
          messageCount > 0
            ? [
                {
                  info: { id: "m_ok", role: "assistant" },
                  parts: [{ type: "text", text: "命令已批准并完成检查。" }],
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
      name: "审批与权限模式实跑群",
      project: null,
      permissionMode: "build",
      members: [{ roleName: "chief", displayName: "Chief", isAdmin: true }],
    });
    await service.mutateRoom({
      kind: "setPermissionMode",
      roomId: created.room.roomId,
      permissionMode: "yolo",
    });

    await service.sendMessage({ roomId: created.room.roomId, text: "检查 LSP" });

    let pendingApprovalId = "";
    for (let i = 0; i < 30; i += 1) {
      const snap = await service.getRoomSnapshot({ roomId: created.room.roomId });
      const pending = snap?.approvals.find((a) => a.status === "pending");
      if (pending) {
        pendingApprovalId = pending.approvalId;
        assert.match(pending.title, /BashBatch/);
        assert.match(pending.detail, /lcode --version/);
        assert.equal(pending.riskLevel, "medium");
        break;
      }
      await waitTick(30);
    }
    assert.ok(pendingApprovalId, "Pending approval with real tool detail must appear");

    await service.controlRoom({
      action: "resolveApproval",
      roomId: created.room.roomId,
      approvalId: pendingApprovalId,
      decision: "approve",
    });

    for (let i = 0; i < 30; i += 1) {
      const snap = await service.getRoomSnapshot({ roomId: created.room.roomId });
      if (snap?.messages.some((m) => m.text.includes("命令已批准并完成检查"))) break;
      await waitTick(30);
    }

    assert.equal(approvalResolvedOption, "allowOnce");
    // 缺少命令时先明确指出缺失的步骤，避免可选链返回 undefined 后被类型断言掩盖。
    const createEnv = seenEnvelopes.find((e) => e.type === "createSession");
    assert.ok(createEnv, "Expected a createSession command");
    assert.equal(commandPayloadSchemas.createSession.parse(createEnv.payload).config?.mode, "yolo");
    const sendEnv = seenEnvelopes.find((e) => e.type === "sendText");
    assert.ok(sendEnv, "Expected a sendText command");
    assert.equal(commandPayloadSchemas.sendText.parse(sendEnv.payload).mode, "yolo");
    const finalSnap = await service.getRoomSnapshot({ roomId: created.room.roomId });
    assert.ok(finalSnap?.messages.some((m) => m.text.includes("命令已批准并完成检查")));
  } finally {
    close();
  }
});
