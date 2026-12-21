import assert from "node:assert/strict";
import test from "node:test";
import {
  isTeamTurnObservation,
  teamMemberSchema,
  teamRoomSchema,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { MemberTurnRunRequest } from "./app/ports.js";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";

test("legacy timeout or busy checkpoints are not retriable sends", () => {
  assert.ok(isTeamTurnObservation("member_turn_unconfirmed"));
  assert.ok(isTeamTurnObservation("member_turn_timeout"));
  assert.ok(
    isTeamTurnObservation(
      "session_unavailable",
      "原会话仍在执行或等待审批，消息未发送。请先处理上一轮任务再重试。",
    ),
  );
  assert.equal(isTeamTurnObservation("session_unavailable", "未能恢复成员的原会话"), false);
  assert.equal(
    isTeamTurnObservation("session_busy_before_send", "原会话仍在执行或等待审批"),
    false,
  );
});

function fixture() {
  const sessionId = "original";
  const workspace = { workspaceKey: "/project", workspacePath: "/project" };
  const request: MemberTurnRunRequest = {
    member: teamMemberSchema.parse({
      memberId: "chief",
      roleName: "chief",
      displayName: "Chief",
      boundSessionId: sessionId,
      updatedAt: 1,
    }),
    room: teamRoomSchema.parse({
      roomId: "group",
      name: "room",
      project: { ...workspace, isolation: "shared" },
      createdAt: 1,
      updatedAt: 1,
    }),
    signal: new AbortController().signal,
    prompt: "fixture",
  };
  let sends = 0;
  const snapshot = (finish?: string) =>
    ({
      session: { sessionId, workspace },
      runtime: { eventSeq: 1, pendingRequestIds: [] },
      projection: { status: "idle", turnCount: 1 },
      messages: [
        {
          info: { role: "user", sessionId, messageId: "input", time: { created: 1 } },
          parts: [{ type: "text", text: "fixture" }],
        },
        {
          info: {
            role: "assistant",
            sessionId,
            parentMessageId: "input",
            messageId: "output",
            time: { created: 2, completed: 3 },
            finish,
          },
          parts: [{ type: "text", text: "result" }],
        },
      ],
    }) as unknown as LCodeSessionStateSnapshot;
  const agent: Pick<
    ILCodeAgentService,
    "readSession" | "resumeSession" | "sendConversationCommandV4"
  > = {
    async resumeSession() {
      return { ...snapshot(), messages: [] };
    },
    async readSession() {
      throw new Error("connection lost");
    },
    async sendConversationCommandV4({ envelope }) {
      sends++;
      return { commandId: envelope.commandId, revisionAtDecision: 1, status: "accepted" };
    },
  };
  const service = createAgentSessionBridge({
    resolveAgentService: () => agent as ILCodeAgentService,
  });
  return {
    request,
    agent,
    snapshot,
    run: () => service.runMemberTurn(request),
    sends: () => sends,
  };
}

test("fresh long jobs never adopt later notification approvals or assistant messages", async () => {
  const f = fixture();
  let reads = 0;
  const approvals: string[] = [];
  f.request.onApprovalRequired = ({ interactionId }) => approvals.push(interactionId);
  f.agent.readSession = async () => {
    const s = f.snapshot("stop");
    const [user, reply] = s.messages;
    const background = {
      ...user,
      info: {
        ...user!.info,
        messageId: "bg",
        synthetic: true,
        semantics: { kind: "background_notification" },
      },
    };
    const unrelated = {
      ...reply,
      info: { ...reply!.info, parentMessageId: "bg" },
      parts: [{ type: "text", text: "unrelated" }],
    };
    return {
      ...s,
      messages: [...s.messages, background, unrelated],
      runtime: { ...s.runtime, pendingRequestIds: reads++ ? [] : ["not-ours"] },
    } as unknown as LCodeSessionStateSnapshot;
  };
  assert.equal((await f.run()).text, "result");
  assert.deepEqual(approvals, []);
  assert.equal(reads, 1);
});

test("the observed message ID survives a disconnected read and restricts subsequent recovery", async () => {
  const f = fixture();
  let reads = 0;
  f.agent.readSession = async () => {
    if (reads++) throw new Error("offline");
    const snap = f.snapshot();
    snap.runtime.activeTurnId = "active";
    return snap;
  };
  const pending = await f.run();
  assert.equal(pending.errorCode, "member_turn_unconfirmed");
  assert.equal(pending.observedMessageId, "input");
  f.request.observeTurn = { messageId: pending.observedMessageId };
  f.agent.resumeSession = async () => f.snapshot("tool-calls");
  assert.equal((await f.run()).errorCode, "member_turn_unconfirmed");
  f.agent.resumeSession = async () => f.snapshot("stop");
  assert.equal((await f.run()).text, "result");
  assert.equal(f.sends(), 1);
});

test("observations without matching session, input, or project never fall through to send", async () => {
  for (const failure of [
    "missing-binding",
    "missing-input",
    "changed-input",
    "changed-origin",
    "disconnect",
  ]) {
    const f = fixture();
    f.request.observeTurn = failure === "missing-input" ? {} : { messageId: "input" };
    if (failure === "missing-binding") f.request.member.boundSessionId = undefined;
    f.agent.resumeSession = async () => {
      if (failure === "disconnect") throw new Error("disconnected");
      const s = f.snapshot("stop");
      if (failure === "changed-input") s.messages[0]!.info.messageId = "other";
      if (failure === "changed-origin") s.session.workspace.workspacePath = "/other";
      return s;
    };
    assert.equal((await f.run()).errorCode, "member_turn_unconfirmed");
    assert.equal(f.sends(), 0);
  }
});
