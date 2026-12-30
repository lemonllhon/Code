import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type PermissionBrokerRequest,
  type SessionEvent,
} from "@lcode/contracts";
import { cuaTurnGate } from "@lcode/core";
import { parseCommandEnvelope, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import type { SendInputOptions } from "../app/types.js";
import { createInteractionRegistrationOptions } from "../lcode-protocol/interaction-registration.js";
import { sessionFlowHandlers } from "./commands/handlers/session-flow.js";
import { interactionBackgroundHandlers } from "./commands/handlers/interaction-background.js";
import type { V4CommandCoreHost } from "./commands/types.js";
import { V4InteractionRegistry } from "./interaction-registry.js";

function fixture() {
  const approvals = new V4InteractionRegistry();
  const state = {
    active: "t",
    cua: "t",
    delivery: "guide",
    rejected: false,
    sourceCommandId: "cmd",
    pendingOwner: "t",
    workspace: { workspacePath: "local", workspaceIdentity: " local-id ", remoteSessionId: "" },
    changeTurn: false,
    parentSessionId: "",
    beforeAcceptance: undefined as (() => void) | undefined,
  };
  const record = {
    workspace: state.workspace,
    get parentSessionId() {
      return state.parentSessionId;
    },
    app: {
      sessionId: "s",
      runtime: { getActiveTurnInfo: () => ({ turnId: state.active }) },
      async sendInput(_input: unknown, options: SendInputOptions) {
        if (state.rejected) return { kind: "rejected", reason: "turn_not_steerable" };
        state.beforeAcceptance?.();
        if (state.changeTurn) state.active = state.cua = "next";
        await options.onEvent?.({
          type: SessionEventType.TurnSteerQueued,
          sessionId: "s",
          turnId: state.pendingOwner,
          payload: {
            inputId: "cmd",
            targetTurnId: state.pendingOwner,
            delivery: state.delivery,
            intent: {
              ...options.intent,
              sourceCommandId: state.sourceCommandId,
              admittedDelivery: state.delivery,
            },
          },
        } as SessionEvent);
        return { kind: "queued", turnId: state.pendingOwner, pendingInputId: "queue_cmd" };
      },
    },
  };
  const host = {
    getRecord: () => record,
    getActiveCuaTurn: () => state.cua || null,
    interactions: approvals,
  } as unknown as V4CommandCoreHost;
  const envelope: CommandEnvelope = {
    commandId: "cmd",
    clientId: "fixture",
    type: "sendText",
    issuedAt: 1,
    sessionId: "s",
    localCuaGuide: true,
    payload: {
      text: "不要提交",
      requestedDelivery: "guide",
      modelSelection: { providerId: "p", modelId: "m" },
    },
  };
  const send = () => sessionFlowHandlers.sendText(host, envelope);
  return { state, host, envelope, send, approvals };
}

test("local CUA provenance is a strict optional host fact on the V4 wire", () => {
  const { envelope } = fixture();
  const parsed = parseCommandEnvelope(envelope);
  assert.ok(parsed.ok);
  assert.equal(parsed.envelope.localCuaGuide, true);
  assert.equal(parseCommandEnvelope({ ...envelope, localCuaGuide: "true" }).ok, false);
  assert.equal(parseCommandEnvelope({ ...envelope, localCuaGuide: undefined }).ok, true);
});

test("live runtime ownership permits manual takeover without a legacy abort controller", async (t) => {
  const { host, envelope, state } = fixture();
  const release = t.mock.method(cuaTurnGate, "takeOver", async () => true);
  const invoke = () =>
    interactionBackgroundHandlers.takeOverComputerUse(host, {
      ...envelope,
      type: "takeOverComputerUse",
      payload: { expectedTurnId: "t" },
    });
  await invoke();
  envelope.sessionId = "different";
  await assert.rejects(invoke(), { reasonCode: "fault.command.cuaStaleTurn" });
  envelope.sessionId = "s";
  state.active = "later";
  await assert.rejects(invoke(), { reasonCode: "fault.command.cuaStaleTurn" });
  assert.equal(release.mock.callCount(), 1);
});

test("a local guide seals the original CUA turn without waiting for a release acknowledgement", async (t) => {
  const { send } = fixture();
  const pending = Promise.withResolvers<boolean>();
  const release = t.mock.method(cuaTurnGate, "takeOver", () => pending.promise);
  const ack = await send();
  assert.deepEqual(ack, { type: "inputAccepted", delivery: "queue", inputId: "cmd" });
  assert.equal(release.mock.callCount(), 1);
  assert.deepEqual(release.mock.calls[0].arguments[0], {
    workingDirectory: "local",
    workspaceIdentity: " local-id ",
    sessionId: "s",
    turnId: "t",
  });
  pending.resolve(false);
});

function permission(sessionId: string, turnId: string, browser = false) {
  return createInteractionRegistrationOptions(
    {
      sessionId,
      turnId,
      toolName: "mcp__node_repl__js",
      input: { code: browser ? "await agent.browsers.list()" : "await setupComputerUseRuntime()" },
    } as PermissionBrokerRequest,
    "other",
  );
}

test("stale approvals are denied only for the same session and CUA turn before the first write", async (t) => {
  const { send, approvals, state } = fixture();
  state.cua = "";
  const replies: string[] = [];
  for (const [id, sessionId, turn] of [
    ["old", "s", "t"],
    ["different", "other", "t"],
    ["new", "s", "next"],
    ["browser", "s", ""],
  ]) {
    approvals.register(
      id,
      (answer) => replies.push(id + "-" + answer.optionId),
      permission(sessionId, turn || "t", id === "browser"),
    );
  }
  const release = t.mock.method(cuaTurnGate, "takeOver", async () => false);
  await send();
  assert.deepEqual(replies, ["old-deny"]);
  assert.equal(approvals.resolve("old", { optionId: "allowOnce" }), false);
  assert.equal(release.mock.callCount(), 1);
});

test("an approval resolved while the guide is admitted cannot reopen the original turn", async (t) => {
  const { send, approvals, state } = fixture();
  state.cua = "";
  approvals.register("old", () => {}, permission("s", "t"));
  state.beforeAcceptance = () => {
    assert.equal(approvals.resolve("old", { optionId: "allowOnce" }), true);
  };
  const release = t.mock.method(cuaTurnGate, "takeOver", async () => true);
  await send();
  assert.equal(release.mock.callCount(), 1);
});

test("untrusted, downgraded, stale or unrelated input must not stop desktop control", async (t) => {
  const release = t.mock.method(cuaTurnGate, "takeOver", async () => true);
  for (const field of [
    "untrusted",
    "foreignSession",
    "remote",
    "queue",
    "active",
    "change",
    "child",
    "browser",
    "other",
    "auto",
    "rejected",
  ]) {
    const { state, envelope, send } = fixture();
    if (field === "untrusted") delete envelope.localCuaGuide;
    if (field === "foreignSession") envelope.sessionId = "foreign";
    if (field === "remote") state.workspace.remoteSessionId = "ssh";
    if (field === "queue") state.delivery = "queue";
    if (field === "active") state.pendingOwner = "another";
    if (field === "change") state.changeTurn = true;
    if (field === "child") state.parentSessionId = "parent";
    if (field === "browser") state.cua = "";
    if (field === "other") state.sourceCommandId = "foreign";
    if (field === "auto")
      envelope.payload = { ...(envelope.payload as object), automationId: "task" };
    if (field === "rejected") {
      state.rejected = true;
      await assert.rejects(send());
    } else await send();
    assert.equal(release.mock.callCount(), 0, field);
  }
});
