import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRemoteWorkspaceIdentity,
  teamMemberSchema,
  teamRoomSchema,
  type LCodeSessionStateSnapshot,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { MemberTurnRunRequest } from "./app/ports.js";
import { createAgentSessionBridge } from "./adapters/agentSessionBridge.js";

const sessionId = "chief-existing";
const origin = { workspacePath: "/project", workspaceKey: "/project" };
const tree = {
  workspaceKey: "/tree",
  workspacePath: "/tree",
  executionBindingId: "tree-1",
  originWorkspacePath: origin.workspacePath,
};

function snapshot(workspace: LCodeWorkspaceRef, ...replies: string[]) {
  return {
    session: { sessionId, workspace },
    runtime: { eventSeq: replies.length, pendingRequestIds: [] },
    projection: { status: "idle", turnCount: replies.length },
    messages: replies.map((text, i) => ({
      info: { id: String(i), role: "assistant" },
      parts: [{ type: "text", text }],
    })),
  } as unknown as LCodeSessionStateSnapshot;
}

function fixture(workspace: LCodeWorkspaceRef = origin) {
  const controller = new AbortController();
  const bindings: string[] = [];
  const operations: string[] = [];
  const request: MemberTurnRunRequest = {
    room: teamRoomSchema.parse({
      roomId: "room",
      name: "Team",
      createdAt: 1,
      updatedAt: 1,
      project: { ...origin, isolation: workspace.executionBindingId ? "worktree" : "shared" },
    }),
    member: teamMemberSchema.parse({
      memberId: "chief",
      displayName: "Chief",
      roleName: "chief",
      updatedAt: 1,
      boundSessionId: sessionId,
    }),
    prompt: "新问题",
    signal: controller.signal,
    onSessionBound: () => assert.fail("不得覆盖已有会话绑定"),
    onProjectWorktreeBound: ({ executionBindingId }) => {
      bindings.push(executionBindingId);
    },
  };
  const prior = snapshot(workspace, "历史回复");
  const after = snapshot(workspace, "历史回复", "本轮回复");
  const agent: Pick<
    ILCodeAgentService,
    "resumeSession" | "sendConversationCommandV4" | "readSession"
  > = {
    async resumeSession() {
      operations.push("resume");
      return prior;
    },
    async sendConversationCommandV4({ envelope }) {
      operations.push(envelope.type);
      assert.equal(envelope.sessionId, sessionId);
      return { commandId: envelope.commandId, status: "accepted", revisionAtDecision: 1 };
    },
    async readSession() {
      operations.push("read");
      if (!operations.includes("resume")) throw new Error("Session is not active");
      return after;
    },
  };
  const bridge = createAgentSessionBridge({
    resolveAgentService: () => agent as ILCodeAgentService,
  });
  return {
    request,
    controller,
    agent,
    prior,
    after,
    operations,
    bindings,
    run: (input = request) => bridge.runMemberTurn(input),
  };
}

test("cold Chief resumes on the scoped remote Host and adopts the original tree before sending", async () => {
  const remote = { kind: "wsl", distro: "fixture" } as const;
  const workspaceIdentity = buildRemoteWorkspaceIdentity(origin.workspacePath, remote);
  const checkoutIdentity = buildRemoteWorkspaceIdentity(tree.workspacePath, remote);
  const f = fixture({
    ...tree,
    originWorkspaceIdentity: workspaceIdentity,
    workspaceIdentity: checkoutIdentity,
    workspaceKey: checkoutIdentity,
  });
  const scope = {
    workspacePath: origin.workspacePath,
    workspaceIdentity,
    remoteSessionId: "connection",
  };
  f.request.room.project = { ...scope, workspaceKey: workspaceIdentity, isolation: "worktree" };
  const initial = { ...f.agent };
  f.agent.resumeSession = async (params) => {
    assert.deepEqual(params, { ...scope, sessionId });
    return initial.resumeSession(params);
  };
  f.agent.sendConversationCommandV4 = async ({ envelope, ...target }) => {
    assert.deepEqual(target, scope);
    assert.deepEqual(f.bindings, [tree.executionBindingId]);
    return initial.sendConversationCommandV4({ ...target, envelope });
  };
  f.agent.readSession = async (params) => {
    assert.deepEqual(params, { ...scope, sessionId });
    return initial.readSession(params);
  };
  const result = await f.run();
  assert.equal(result.text, "本轮回复");
  assert.deepEqual(f.operations, ["resume", "sendText", "read"]);
  assert.deepEqual(f.bindings, ["tree-1"]);
});

test("failed resume retains the original binding and a user retry can recover it", async () => {
  const f = fixture();
  const resume = f.agent.resumeSession;
  f.agent.resumeSession = async () => {
    throw new Error("sensitive diagnostic 429");
  };
  const result = await f.run();
  assert.equal(result.errorCode, "session_unavailable");
  assert.equal(result.sessionId, sessionId);
  assert.doesNotMatch(result.errorMessage!, /sensitive|429/);
  assert.deepEqual(f.operations, []);
  f.agent.resumeSession = resume;
  assert.equal((await f.run()).text, "本轮回复");
  assert.deepEqual(f.operations, ["resume", "sendText", "read"]);
});

test("a local room missing its binding adopts the original checkout by origin path", async () => {
  const f = fixture(tree);
  assert.equal((await f.run()).text, "本轮回复");
  assert.deepEqual(f.bindings, ["tree-1"]);
});

function unboundMember() {
  const f = fixture(tree);
  const createdId = "new-member";
  const created = snapshot(tree);
  created.session.sessionId = createdId;
  const sent = snapshot(tree, "新成员回复");
  sent.session.sessionId = createdId;
  delete f.request.member.boundSessionId;
  f.request.worktreeSourceSessionId = sessionId;
  f.request.onSessionBound = (id) => {
    assert.equal(id, createdId);
    f.operations.push("bound");
  };
  f.agent.sendConversationCommandV4 = async ({ envelope }) => {
    f.operations.push(envelope.type);
    const ack = {
      commandId: envelope.commandId,
      status: "accepted",
      revisionAtDecision: 1,
    } as const;
    if (envelope.type === "createSession") {
      if (f.request.worktreeSourceSessionId) {
        assert.equal(f.bindings[0], tree.executionBindingId);
        assert.deepEqual((envelope.payload as { execution?: unknown }).execution, {
          mode: "worktree",
          existingBinding: { bindingId: tree.executionBindingId },
        });
      }
      return { ...ack, result: { type: "createSession", sessionId: createdId } };
    }
    assert.equal(envelope.sessionId, createdId);
    return ack;
  };
  f.agent.readSession = async ({ sessionId: id }) => {
    assert.equal(id, createdId);
    return f.operations.includes("sendText") ? sent : created;
  };
  return { ...f, created, createdId };
}

test("a new member borrows only the existing tree even when the source member is running", async () => {
  const f = unboundMember();
  f.prior.runtime.activeTurnId = "source-turn";
  const result = await f.run();
  assert.equal(result.sessionId, f.createdId);
  assert.equal(result.text, "新成员回复");
  assert.deepEqual(f.operations, ["resume", "createSession", "bound", "sendText"]);
});

test("unavailable, mismatched or stale source binding never falls back to a fresh tree or adopts another member's session", async () => {
  for (const failure of ["unavailable", "missing-tree", "wrong-source", "stale"]) {
    const f = unboundMember();
    if (failure === "unavailable")
      f.agent.resumeSession = async () => {
        throw new Error("inactive");
      };
    if (failure === "missing-tree") f.prior.session.workspace = origin;
    if (failure === "wrong-source") f.prior.session.sessionId = "different-member";
    if (failure === "stale") f.request.onProjectWorktreeBound = () => false;
    const result = await f.run();
    assert.equal(result.errorCode, "session_unavailable");
    assert.equal(result.sessionId, undefined);
    assert.ok(f.operations.every((op) => op === "resume"));
  }
});

test("stale room rejects even a matching restored binding before dispatch", async () => {
  const f = fixture(tree);
  f.request.room.project!.executionBindingId = tree.executionBindingId;
  f.request.onProjectWorktreeBound = () => false;
  assert.equal((await f.run()).errorCode, "session_unavailable");
  assert.deepEqual(f.operations, ["resume"]);
});

test("a just-created worktree session must confirm its binding and room before sending", async () => {
  for (const failure of ["missing-tree", "stale", "unavailable", "different-tree"]) {
    const f = unboundMember();
    if (failure !== "different-tree") delete f.request.worktreeSourceSessionId;
    if (failure === "missing-tree") f.created.session.workspace = origin;
    if (failure === "stale") f.request.onProjectWorktreeBound = () => false;
    if (failure === "unavailable")
      f.agent.readSession = async () => {
        throw new Error("unavailable");
      };
    if (failure === "different-tree")
      f.created.session.workspace = { ...tree, executionBindingId: "other" };
    const result = await f.run();
    assert.equal(result.errorCode, "session_unavailable");
    assert.equal(result.sessionId, f.createdId);
    assert.ok(!f.operations.includes("sendText"));
  }
});

test("a parallel member must not create another tree if the first checkout cannot be verified", async () => {
  const f = unboundMember();
  delete f.request.worktreeSourceSessionId;
  f.created.session.workspace = origin;
  const [first, sibling] = await Promise.all([
    f.run(),
    f.run({ ...f.request, member: { ...f.request.member, memberId: "second" } }),
  ]);
  assert.equal(first.errorCode, "session_unavailable");
  assert.equal(first.sessionId, f.createdId);
  assert.equal(sibling.errorCode, "session_unavailable");
  assert.equal(sibling.sessionId, undefined);
  assert.deepEqual(f.operations, ["createSession", "bound"]);
});

test("creation must recheck the current room before dispatch after finding a source tree", async () => {
  const f = unboundMember();
  f.request.onProjectWorktreeBound = ({ executionBindingId }) => {
    if (f.operations.includes("bound")) return false;
    f.bindings.push(executionBindingId);
  };
  assert.equal((await f.run()).errorCode, "session_unavailable");
  assert.deepEqual(f.operations, ["resume", "createSession", "bound"]);
});

test("a restored turn that is still running or awaiting approval cannot be mistaken for the new turn", async () => {
  for (const status of ["running", "approval"]) {
    const f = fixture();
    if (status === "running") f.prior.runtime.activeTurnId = "other-turn";
    else f.prior.runtime.pendingRequestIds = ["permission"];
    assert.equal((await f.run()).errorCode, "session_busy_before_send");
    assert.deepEqual(f.operations, ["resume"]);
  }
});

test("mismatched session, workspace identity, origin or tree cannot receive the turn", async () => {
  const wrongMember = fixture();
  wrongMember.prior.session.sessionId = "someone-else";
  const localForRemote = fixture();
  localForRemote.request.room.project!.workspaceIdentity = buildRemoteWorkspaceIdentity(
    "/project",
    {
      kind: "wsl",
    },
  );
  const wrongTree = fixture(tree);
  wrongTree.request.room.project!.executionBindingId = "another-tree";
  const wrongOrigin = fixture({ ...tree, originWorkspacePath: "/other" });
  const lostBinding = fixture(tree);
  lostBinding.prior.session.workspace = origin;
  const unexpectedTree = fixture();
  unexpectedTree.prior.session.workspace = tree;
  for (const f of [
    wrongMember,
    localForRemote,
    wrongTree,
    wrongOrigin,
    lostBinding,
    unexpectedTree,
  ]) {
    const result = await f.run();
    assert.equal(result.errorCode, "session_unavailable");
    assert.equal(result.sessionId, sessionId);
    assert.deepEqual(f.bindings, []);
    assert.deepEqual(f.operations, ["resume"]);
  }
});

test("cancellation during resume cannot publish a binding, submit text or stop the earlier turn", async () => {
  const f = fixture(tree);
  f.agent.resumeSession = async () => {
    f.controller.abort();
    return f.prior;
  };
  assert.equal((await f.run()).cancelled, true);
  assert.deepEqual(f.operations, []);
  assert.deepEqual(f.bindings, []);
});

test("a cancelled request cannot reopen the member session", async () => {
  const f = fixture();
  f.controller.abort();
  assert.deepEqual(await f.run(), { sessionId, text: "", cancelled: true });
  assert.deepEqual(f.operations, []);
});

test("only explicit sendText rejection maps to session_not_found and no outcome is retried automatically", async () => {
  for (const outcome of ["rejected", "failed", "disconnected"] as const) {
    const f = fixture();
    const send = f.agent.sendConversationCommandV4;
    f.agent.sendConversationCommandV4 = async (params) => {
      const ack = await send(params);
      if (outcome === "disconnected") throw new Error("lost ACK");
      return { ...ack, status: outcome, reasonCode: "proto.sessionNotFound" };
    };
    if (outcome === "rejected") {
      const result = await f.run();
      assert.equal(result.errorCode, "session_not_found");
      assert.equal(result.sessionId, sessionId);
    } else if (outcome === "failed") await assert.rejects(f.run(), /sendText failed/);
    else assert.equal((await f.run()).errorCode, "member_turn_unconfirmed");
    assert.deepEqual(f.operations, ["resume", "sendText"]);
  }
});

test("an unchanged error on a restored snapshot cannot close the next turn after two polls", async () => {
  const f = fixture();
  f.prior.projection.status = "error";
  f.prior.projection.lastError = { type: "error", message: "old error" };
  let reads = 0;
  f.agent.readSession = async () => (++reads <= 4 ? f.prior : f.after);
  const result = await f.run();
  assert.equal(result.text, "本轮回复");
  assert.equal(result.errorMessage, undefined);
  assert.equal(reads, 5);
});

test("a long-running Chief with pending approval remains observable beyond ten minutes", async (t) => {
  const f = fixture(tree);
  const approvals: string[] = [];
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  f.request.onApprovalRequired = ({ interactionId }) => approvals.push(interactionId);
  let reads = 0;
  f.agent.readSession = async () => {
    now += 11 * 60_000;
    const snap = snapshot(tree, "历史回复", "部分回复");
    if (++reads === 1) snap.runtime.activeTurnId = "long";
    else if (reads <= 3) snap.runtime.pendingRequestIds = ["permission"];
    else return f.after;
    return snap;
  };
  const result = await f.run();
  assert.equal(result.text, "本轮回复");
  assert.equal(reads, 4);
  assert.deepEqual(approvals, ["permission"]);
  assert.deepEqual(f.operations, ["resume", "sendText"]);
});

test("loss of an accepted turn is an observation checkpoint, never an ordinary retry", async () => {
  const f = fixture();
  f.agent.readSession = async () => {
    throw new Error("connection closed");
  };
  const lost = await f.run();
  assert.equal(lost.errorCode, "member_turn_unconfirmed");
  assert.deepEqual(f.operations, ["resume", "sendText"]);
});
