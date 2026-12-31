import assert from "node:assert/strict";
import test from "node:test";
import {
  hostCuaOperationStateResponseSchema,
  lcodeComputerUseOperationEventSchema,
} from "@lcode/shared";
import {
  createCuaOperationTurnTracker,
  type CuaOperationState,
} from "./cuaOperationTurnTracker.js";

const workspace = { workspacePath: "/project", workspaceIdentity: "local-project" };
const identity = { turnId: "turn", sessionId: "session" };

function started() {
  const states: CuaOperationState[] = [];
  const tracker = createCuaOperationTurnTracker({
    reporter: { onStateChanged: (event) => states.push(event) },
  });
  let seq = 0;
  const accept = (input: object) => {
    seq++;
    tracker.accept(
      workspace,
      lcodeComputerUseOperationEventSchema.parse({
        eventId: String(seq),
        sessionId: identity.sessionId,
        timestamp: seq,
        sequenceNumber: seq,
        ...input,
      }),
    );
  };
  const tool = { turnId: identity.turnId, toolName: "mcp__node_repl__js", toolCallId: "tool" };
  accept({ kind: "tool-scheduled", ...tool, computerUse: true });
  accept({ kind: "tool-started", ...tool });
  return { states, tracker, accept };
}

test("only ordinary completion preserves pending cursor feedback in the local Host projection", () => {
  for (const [terminal, interrupted] of [
    [{ kind: "turn-completed", turnId: "turn" }, false],
    [{ kind: "turn-completed", turnId: "turn", interrupted: true }, true],
    [{ kind: "turn-failed", turnId: "turn" }, true],
    [{ kind: "session-closed" }, true],
  ] as const) {
    const { states, accept } = started();
    accept(terminal);
    assert.equal(states.length, 2);
    const end = hostCuaOperationStateResponseSchema.parse({
      type: "cua-operation-state",
      ...states[1],
    });
    assert.deepEqual(end, {
      type: "cua-operation-state",
      ...workspace,
      ...identity,
      active: false,
      ...(interrupted ? { interrupted: true } : {}),
    });
  }
});

test("only a matching takeover revokes feedback, without claiming the turn has ended", () => {
  const { states, tracker, accept } = started();
  const stop = {
    ...identity,
    workspaceKey: workspace.workspaceIdentity,
    state: "stopping",
    source: "main-ui",
    schemaVersion: 1,
    seq: 1,
    occurredAt: 10,
  } as const;
  tracker.onTakeoverState({ ...stop, turnId: "old" });
  tracker.onTakeoverState({ ...stop, workspaceKey: workspace.workspacePath });
  tracker.onTakeoverState({ ...stop, sessionId: "other" });
  assert.equal(states.length, 1);
  tracker.onTakeoverState(stop);
  tracker.onTakeoverState(stop);
  assert.equal(states.length, 2);
  assert.equal(tracker.hasActiveTurn(), true);
  assert.deepEqual(states[1], { ...workspace, ...identity, active: true, interrupted: true });
  accept({ kind: "turn-completed", turnId: identity.turnId });
  assert.deepEqual(states[2], { ...workspace, ...identity, active: false, interrupted: true });
});
