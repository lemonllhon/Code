import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeWorkspaceRef, WorktreeExecutionBinding } from "@lcode/shared";
import { ConversationV4Gateway } from "../lcode-protocol-v4/v4-gateway.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { restoreProtocolExecution } from "./worktree-execution.js";

const taskId = "fixture-session";
const original = {
  workspacePath: "/source",
  workspaceKey: "source-id",
  workspaceIdentity: "source-id",
};
const tree = { workspacePath: "/tree", workspaceKey: "tree-id", workspaceIdentity: "tree-id" };
const reference = {
  ...tree,
  executionBindingId: "binding",
  originWorkspacePath: original.workspacePath,
  originWorkspaceIdentity: original.workspaceIdentity,
};
const health = { kind: "branch-changed", message: "Expected task/one, found other." } as const;
const binding: WorktreeExecutionBinding = {
  id: reference.executionBindingId,
  taskId,
  requestId: "request",
  workspacePath: tree.workspacePath,
  workspaceIdentity: tree.workspaceIdentity,
  originalWorkspacePath: original.workspacePath,
  originalWorkspaceIdentity: original.workspaceIdentity,
  repositoryRoot: "/source",
  commonDirectory: "/source/.git",
  checkoutPath: "/tree",
  branch: "task/one",
  baseCommit: "abc",
  targetBranch: "main",
  sourceFolderPaths: ["/tree"],
  status: "missing",
  error: "private binding detail",
  health,
  createdAt: "now",
  updatedAt: "now",
};

function restore(
  reply: WorktreeExecutionBinding | null,
  persistedWorkspace: LCodeWorkspaceRef = tree,
  stored: LCodeWorkspaceRef = reference,
  workspace: LCodeWorkspaceRef = original,
) {
  const context = {
    deps: { sessionStore: { sessionEntries: async () => [{ data: stored }] } },
    requestClient: async () => ({ binding: reply }),
  } as unknown as LCodeProtocolAgentServerContext;
  return restoreProtocolExecution(context, { taskId, workspace, persistedWorkspace });
}

test("cold restore verifies the binding owner, source and persisted checkout before disclosing health", async () => {
  const hidden = (error: unknown) =>
    error instanceof Error && !("reasonCode" in error) && !/private|task\/one/.test(error.message);
  for (const mismatch of [
    { id: "other" },
    { taskId: "other" },
    { workspaceIdentity: "other" },
    { workspacePath: "/other" },
    { originalWorkspaceIdentity: "other" },
    { originalWorkspacePath: "/other" },
  ]) {
    await assert.rejects(restore({ ...binding, ...mismatch }), hidden);
  }
  await assert.rejects(restore(null), hidden);
  await assert.rejects(restore(binding, { ...tree, workspaceIdentity: "other" }), hidden);
  await assert.rejects(restore(binding, { ...tree, workspacePath: "/other" }), hidden);
  await assert.rejects(
    restore(binding, tree, reference, { ...original, workspaceIdentity: "other" }),
    hidden,
  );
  await assert.rejects(
    restore(binding, tree, reference, { ...reference, executionBindingId: "other" }),
    hidden,
  );
});

test("cold restore keeps set members and old unclassified failures on their existing path", async () => {
  const member = { executionSetId: "a".repeat(32), repositoryId: "b".repeat(32) };
  const unclassified = (error: unknown) => error instanceof Error && !("reasonCode" in error);
  await assert.rejects(
    restore(
      { ...binding, taskId: undefined, ownerRef: { kind: "executionSet", ...member } },
      tree,
      { ...reference, executionSetMember: member },
    ),
    unclassified,
  );
  await assert.rejects(restore({ ...binding, health: undefined }), unclassified);
});

test("a cold send preserves verified worktree health without opening source checkout recovery", async (t) => {
  let resumed = 0;
  let preflights = 0;
  let executed = 0;
  let failure: Error | undefined;
  const gateway = new ConversationV4Gateway({
    sessionExists: () => false,
    emitWireFrame: () => {},
    validateConversationReadScope: async () => {},
    resumePersistedSession: async () => {
      resumed++;
      if (failure) throw failure;
      await restore(binding);
      return { status: "resumed" };
    },
    observeColdSessionForRead: async () => {
      preflights++;
      return { status: "deferred" };
    },
    loadPersistedEvents: async () => ({ events: [], synthesized: true }),
    executeCommand: async () => {
      executed++;
      return undefined;
    },
  });
  t.after(() => gateway.dispose());
  const common = { clientId: "fixture", sessionId: taskId, issuedAt: Date.now() };
  const send = (commandId: string) =>
    gateway.handleCommand({
      ...common,
      commandId,
      type: "sendText",
      payload: { text: "continue" },
      activationWorkspace: original,
    });
  const rejected = await send("send");
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.reasonCode, "guard.worktreeBinding.branch-changed");
  assert.equal(rejected.message, health.message);
  assert.equal(resumed, 1);
  for (const invalid of [
    { reasonCode: "guard.worktreeBinding.extra" },
    { reasonCode: rejected.reasonCode, extra: true },
    { reasonCode: rejected.reasonCode, code: "SOURCE_CHECKOUT_CHANGED" },
  ]) {
    failure = Object.assign(new Error("invalid cause"), invalid);
    assert.equal((await send("bad-" + resumed)).reasonCode, "fault.subscribe.resumeFailed");
  }
  const adopt = await gateway.handleCommand({
    ...common,
    type: "adoptSourceCheckout",
    commandId: "adopt",
    payload: {},
  });
  assert.equal(adopt.reasonCode, "proto.sessionNotFound");
  assert.equal(preflights, 0);
  assert.equal(executed, 0);
});

test("a concurrent cold sender cannot receive another scope's branch details", async (t) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const gateway = new ConversationV4Gateway({
    sessionExists: () => false,
    emitWireFrame: () => {},
    validateConversationReadScope: async (_id, workspace) => {
      if (workspace.workspaceIdentity !== original.workspaceIdentity)
        throw new Error("workspace mismatch");
    },
    resumePersistedSession: async () => {
      started.resolve();
      await release.promise;
      await restore(binding);
      return { status: "resumed" };
    },
    executeCommand: async () => assert.fail("no cold command may run"),
  });
  t.after(() => gateway.dispose());
  const send = (commandId: string, activationWorkspace: LCodeWorkspaceRef) =>
    gateway.handleCommand({
      clientId: "fixture",
      sessionId: taskId,
      issuedAt: Date.now(),
      commandId,
      type: "sendText",
      payload: { text: "continue" },
      activationWorkspace,
    });
  const first = send("first", original);
  await started.promise;
  const other = send("other", { ...original, workspaceIdentity: "other", workspaceKey: "other" });
  release.resolve();
  assert.equal((await first).reasonCode, "guard.worktreeBinding.branch-changed");
  const refused = await other;
  assert.equal(refused.status, "rejected");
  assert.equal(refused.message, "workspace mismatch");
});
