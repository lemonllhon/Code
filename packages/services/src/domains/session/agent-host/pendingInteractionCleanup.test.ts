import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeSessionEvent } from "@lcode/shared";
import {
  V4_WIRE_PROTOCOL_VERSION,
  type ConversationTopicWireCandidate,
} from "@lcode/shared/lcode-protocol-v4";
import {
  createPendingInteractionCleanup,
  type PendingInteractionEntry,
} from "./pendingInteractionCleanup.js";

function createHarness() {
  const pendingPermissions = new Map<string, PendingInteractionEntry<string>>();
  const pendingUserInputs = new Map<string, PendingInteractionEntry<string>>();
  const sessionKey = (target: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }) => `${target.workspaceIdentity ?? target.workspacePath}\u0000${target.sessionId}`;
  const keyOf = (
    target: { workspacePath: string; workspaceIdentity?: string; sessionId: string },
    requestId: string,
  ) => `${sessionKey(target)}\u0000${requestId}`;
  const cleanup = createPendingInteractionCleanup({
    pendingPermissions,
    pendingUserInputs,
    sessionKey,
  });
  return { cleanup, keyOf, pendingPermissions, pendingUserInputs };
}

test("reconcileConversationWireFrame prunes settled interactions for matching session and client only", () => {
  const { cleanup, keyOf, pendingPermissions, pendingUserInputs } = createHarness();
  const wsA = { workspacePath: "/ws/a", workspaceIdentity: "local:/ws/a" };
  const wsB = { workspacePath: "/ws/b", workspaceIdentity: "local:/ws/b" };

  pendingPermissions.set(keyOf({ ...wsA, sessionId: "s1" }, "perm_settled"), { client: "c1" });
  pendingPermissions.set(keyOf({ ...wsA, sessionId: "s1" }, "perm_active"), { client: "c1" });
  pendingPermissions.set(keyOf({ ...wsA, sessionId: "s1" }, "perm_other_client"), { client: "c2" });
  pendingPermissions.set(keyOf({ ...wsA, sessionId: "s2" }, "perm_other_session"), {
    client: "c1",
  });
  pendingPermissions.set(keyOf({ ...wsB, sessionId: "s1" }, "perm_other_ws"), { client: "c1" });
  pendingUserInputs.set(keyOf({ ...wsA, sessionId: "s1" }, "input_settled"), { client: "c1" });

  // 非 pendingInteractions 增量与分片帧不误删。
  cleanup.reconcileFrame(wsA, "c1", {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "deltas" as never,
    logicalFrameId: "f0",
    logicalFrameOrdinal: 1,
    topic: "conversation/s1",
    subscriptionId: "sub-1",
  } as unknown as ConversationTopicWireCandidate);
  cleanup.reconcileFrame(wsA, "c1", {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "complete",
    logicalFrameId: "f1",
    logicalFrameOrdinal: 1,
    topic: "conversation/s1",
    subscriptionId: "sub-1",
    frame: {
      payload: {
        kind: "deltas",
        deltas: [{ op: "state.updated", patch: { status: "running" } }],
      },
    },
  });
  assert.equal(pendingPermissions.size, 5);
  assert.equal(pendingUserInputs.size, 1);

  // 取同帧最后一个含 pendingInteractions 的 state.updated 为准。
  cleanup.reconcileFrame(wsA, "c1", {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "complete",
    logicalFrameId: "f2",
    logicalFrameOrdinal: 2,
    topic: "conversation/s1",
    subscriptionId: "sub-1",
    frame: {
      payload: {
        kind: "deltas",
        deltas: [
          {
            op: "state.updated",
            patch: {
              pendingInteractions: [
                { interactionId: "perm_settled" },
                { interactionId: "perm_active" },
              ],
            },
          },
          {
            op: "state.updated",
            patch: { pendingInteractions: [{ interactionId: "perm_active" }] },
          },
        ],
      },
    },
  });

  assert.equal(pendingPermissions.has(keyOf({ ...wsA, sessionId: "s1" }, "perm_settled")), false);
  assert.equal(pendingUserInputs.has(keyOf({ ...wsA, sessionId: "s1" }, "input_settled")), false);
  assert.equal(pendingPermissions.has(keyOf({ ...wsA, sessionId: "s1" }, "perm_active")), true);
  assert.equal(
    pendingPermissions.has(keyOf({ ...wsA, sessionId: "s1" }, "perm_other_client")),
    true,
  );
  assert.equal(
    pendingPermissions.has(keyOf({ ...wsA, sessionId: "s2" }, "perm_other_session")),
    true,
  );
  assert.equal(pendingPermissions.has(keyOf({ ...wsB, sessionId: "s1" }, "perm_other_ws")), true);

  // snapshot 权威列表为空时清掉同一 client 下同会话残留项。
  cleanup.reconcileFrame(wsA, "c1", {
    wireVersion: V4_WIRE_PROTOCOL_VERSION,
    kind: "complete",
    logicalFrameId: "f3",
    logicalFrameOrdinal: 3,
    topic: "conversation/s1",
    subscriptionId: "sub-1",
    frame: { payload: { kind: "snapshot", snapshot: { pendingInteractions: [] } } },
  });
  assert.equal(pendingPermissions.has(keyOf({ ...wsA, sessionId: "s1" }, "perm_active")), false);
});

test("onSessionEvent, onV4CommandAck, and clearClient clear settled or disconnected entries", () => {
  const { cleanup, keyOf, pendingPermissions, pendingUserInputs } = createHarness();
  const ws = { workspacePath: "/ws/a" };

  pendingPermissions.set(keyOf({ ...ws, sessionId: "s1" }, "perm_legacy"), { client: "c1" });
  pendingPermissions.set(keyOf({ ...ws, sessionId: "s1" }, "perm_v4"), { client: "c1" });
  pendingUserInputs.set(keyOf({ ...ws, sessionId: "s1" }, "input_v4"), { client: "c1" });
  pendingPermissions.set(keyOf({ ...ws, sessionId: "s1" }, "perm_c2"), { client: "c2" });

  cleanup.onSessionEvent(ws, {
    eventId: "e1",
    sessionId: "s1",
    type: "permission.resolved",
    payload: { requestId: "perm_legacy", toolCallId: "tc1", decision: "allow" },
  } as LCodeSessionEvent);
  assert.equal(pendingPermissions.has(keyOf({ ...ws, sessionId: "s1" }, "perm_legacy")), false);

  cleanup.onCommandAck(
    ws,
    { type: "resolveInteraction", sessionId: "s1", payload: { interactionId: "perm_v4" } },
    { status: "rejected" },
  );
  assert.equal(pendingPermissions.has(keyOf({ ...ws, sessionId: "s1" }, "perm_v4")), true);

  cleanup.onCommandAck(
    ws,
    { type: "resolveInteraction", sessionId: "s1", payload: { interactionId: "perm_v4" } },
    { status: "accepted" },
  );
  cleanup.onCommandAck(
    ws,
    { type: "resolveInteraction", sessionId: "s1", payload: { interactionId: "input_v4" } },
    { status: "duplicate" },
  );
  assert.equal(pendingPermissions.has(keyOf({ ...ws, sessionId: "s1" }, "perm_v4")), false);
  assert.equal(pendingUserInputs.has(keyOf({ ...ws, sessionId: "s1" }, "input_v4")), false);

  cleanup.clearClient("c2");
  assert.equal(pendingPermissions.size, 0);
  assert.equal(pendingUserInputs.size, 0);
});
