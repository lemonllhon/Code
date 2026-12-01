import assert from "node:assert/strict";
import test from "node:test";
import type { SessionInfo } from "@lcode/contracts";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { observeColdSessionForRead } from "./v4-bridge-cold-read.js";
import { WORKTREE_BINDING_ENTRY } from "./workspace.js";

function makeContext(overrides: {
  session?: Partial<SessionInfo> | null;
  worktreeEntries?: unknown[];
  hasWorkflowOwnerOrActiveRun?: boolean;
  onWorkflowProbe?: (input: { parentSessionId: string; workspaceKey: string }) => void;
  omitReadOnlyWorkflowProbe?: boolean;
  hasAcquireWorkflowOwner?: boolean;
}) {
  const session: SessionInfo | null =
    overrides.session === null
      ? null
      : ({
          id: "sess-1",
          directory: "/repo",
          taskType: "chat",
          ...overrides.session,
        } as SessionInfo);
  const store: Record<string, unknown> = {
    getSession: async () => session,
    sessionEntries: async ({ type }: { type?: string }) =>
      type === WORKTREE_BINDING_ENTRY ? (overrides.worktreeEntries ?? []) : [],
  };
  if (overrides.hasAcquireWorkflowOwner) {
    store.acquireWorkflowExecutionOwner = () => ({ acquired: true });
  }
  if (!overrides.omitReadOnlyWorkflowProbe) {
    store.hasWorkflowExecutionOwnerOrActiveRun = async (input: {
      parentSessionId: string;
      workspaceKey: string;
    }) => {
      overrides.onWorkflowProbe?.(input);
      return overrides.hasWorkflowOwnerOrActiveRun === true;
    };
  }
  return {
    sessions: new Map(),
    deps: {
      sessionStore: store,
    },
  } as unknown as LCodeProtocolAgentServerContext;
}

test("observeColdSessionForRead classifies notFound, observed child, blockers, and deferred root sessions", async () => {
  assert.deepEqual(await observeColdSessionForRead(makeContext({ session: null }), "sess-1"), {
    status: "notFound",
  });

  assert.deepEqual(
    await observeColdSessionForRead(
      makeContext({ session: { taskType: "subagent_child" } }),
      "sess-1",
    ),
    { status: "observed" },
  );

  assert.deepEqual(
    await observeColdSessionForRead(
      makeContext({ session: { taskType: "worktree_repair" } }),
      "sess-1",
    ),
    { status: "requiresActivation" },
  );

  assert.deepEqual(
    await observeColdSessionForRead(makeContext({}), "sess-1", {
      workspacePath: "/repo",
      workspaceKey: "/repo",
      executionBindingId: "binding-1",
    }),
    { status: "requiresActivation" },
  );

  assert.deepEqual(
    await observeColdSessionForRead(
      makeContext({ worktreeEntries: [{ type: WORKTREE_BINDING_ENTRY, data: {} }] }),
      "sess-1",
    ),
    { status: "requiresActivation" },
  );

  assert.deepEqual(
    await observeColdSessionForRead(makeContext({ hasWorkflowOwnerOrActiveRun: true }), "sess-1"),
    { status: "requiresActivation" },
  );

  // 自定义 store 若未实现只读 workflow 探测，必须保守 fail-closed 回落完整 activation。
  assert.deepEqual(
    await observeColdSessionForRead(
      makeContext({ hasAcquireWorkflowOwner: true, omitReadOnlyWorkflowProbe: true }),
      "sess-1",
    ),
    { status: "requiresActivation" },
  );

  let probedInput: { parentSessionId: string; workspaceKey: string } | undefined;
  assert.deepEqual(
    await observeColdSessionForRead(
      makeContext({
        session: { workspaceID: "ws-identity-1" as SessionInfo["workspaceID"] },
        onWorkflowProbe: (input) => {
          probedInput = input;
        },
      }),
      "sess-1",
    ),
    { status: "deferred" },
  );
  assert.deepEqual(probedInput, { parentSessionId: "sess-1", workspaceKey: "ws-identity-1" });
});
