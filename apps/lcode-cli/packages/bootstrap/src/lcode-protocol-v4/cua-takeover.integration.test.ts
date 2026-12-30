import test from "node:test";
import assert from "node:assert/strict";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import {
  commandPayloadSchemas,
  type CommandEnvelope,
  type ToolCallRow,
} from "@lcode/shared/lcode-protocol-v4";
import { interactionBackgroundHandlers } from "./commands/handlers/interaction-background.js";
import type { V4CommandCoreHost } from "./commands/types.js";
import { reduce } from "./product-projection-events.js";
import { cuaTurnGate } from "@lcode/core";

test("only a running CUA cell exposes the runtime turn for takeover", () => {
  const row = {
    kind: "toolCall",
    rowId: 1,
    toolCallId: "id",
    toolName: "mcp__node_repl__js",
    input: { code: "await setupComputerUseRuntime()" },
    turnId: "product-split",
  } as ToolCallRow;
  const host = {
    currentTurnId: "runtime",
    snapshot: {
      sessionId: "s",
      config: {},
      control: { phase: "running", activeWorks: [], activity: { phase: "preparing" } },
      rows: { window: [row] },
      queue: { items: [] },
    },
    rowIndexById: new Map([[1, 0]]),
    toolRowIdByCallId: new Map([["id", 1]]),
  } as unknown as Parameters<typeof reduce>[0];
  const event = {
    type: SessionEventType.ToolCallStarted,
    timestamp: new Date(),
    sessionId: "s",
    turnId: "runtime",
    payload: { toolCallId: "id" },
  } as unknown as SessionEvent;
  const fact = { event } as Parameters<typeof reduce>[1];
  const result = reduce(host, fact);
  const last = result.at(-1);
  assert.ok(last?.op === "state.updated");
  assert.deepEqual(last.patch.control?.cuaTurn, { turnId: "runtime", toolCallId: "id" });
  row.input = { code: "await agent.browsers.list()" };
  assert.equal(last.patch.control?.activity, undefined);
  const browser = reduce(host, fact).at(-1);
  assert.ok(browser?.op === "state.updated" && !browser.patch.control?.cuaTurn);
});
test("only a current, local, live CUA owner can request release", async (t) => {
  const workspace: { workspacePath: string; remoteSessionId?: string } = {
    workspacePath: "fixture",
  };
  const record = {
    workspace,
    activeAbortController: new AbortController(),
    app: { sessionId: "session" },
  };
  const host = {
    getRecord: () => record,
    getActiveCuaTurn: () => "live",
  } as unknown as V4CommandCoreHost;
  const command = (expectedTurnId: string) =>
    interactionBackgroundHandlers.takeOverComputerUse(host, {
      type: "takeOverComputerUse",
      sessionId: "session",
      payload: { expectedTurnId },
    } as CommandEnvelope);
  assert.equal(commandPayloadSchemas.takeOverComputerUse.safeParse({}).success, false);
  const stub = t.mock.method(cuaTurnGate, "takeOver", async () => true);
  await assert.rejects(command("old"));
  workspace.remoteSessionId = "r";
  await assert.rejects(command("live"));
  delete workspace.remoteSessionId;
  assert.equal(stub.mock.callCount(), 0);
  await command("live");
  assert.equal(stub.mock.callCount(), 1);
  stub.mock.mockImplementation(async () => false);
  await assert.rejects(command("live"), { reasonCode: "fault.command.cuaReleaseUnconfirmed" });
});

test("takeover confirms release if the aborted turn finishes while awaiting Helper, but rejects if superseded by a new turn", async (t) => {
  let activeTurn: string | undefined = "turn-1";
  let activeCuaTurn: string | null = "turn-1";
  const record = {
    workspace: { workspacePath: "fixture" },
    app: {
      sessionId: "session",
      runtime: {
        getActiveTurnInfo: () => (activeTurn ? { turnId: activeTurn } : undefined),
      },
    },
  };
  const host = {
    getRecord: () => record,
    getActiveCuaTurn: () => activeCuaTurn,
  } as unknown as V4CommandCoreHost;

  const firstGate = Promise.withResolvers<boolean>();
  const stub = t.mock.method(cuaTurnGate, "takeOver", () => firstGate.promise);
  const firstPending = interactionBackgroundHandlers.takeOverComputerUse(host, {
    type: "takeOverComputerUse",
    sessionId: "session",
    payload: { expectedTurnId: "turn-1" },
  } as CommandEnvelope);

  // Turn ends due to our abort while Helper release receipt is still in flight.
  activeTurn = undefined;
  activeCuaTurn = null;
  firstGate.resolve(true);
  await firstPending;
  assert.equal(stub.mock.callCount(), 1);

  // Now turn-2 starts, then turn-3 replaces it while turn-2 release is still in flight -> must reject.
  activeTurn = "turn-2";
  activeCuaTurn = "turn-2";
  const secondGate = Promise.withResolvers<boolean>();
  stub.mock.mockImplementation(() => secondGate.promise);
  const secondPending = interactionBackgroundHandlers.takeOverComputerUse(host, {
    type: "takeOverComputerUse",
    sessionId: "session",
    payload: { expectedTurnId: "turn-2" },
  } as CommandEnvelope);
  activeTurn = "turn-3";
  activeCuaTurn = "turn-3";
  secondGate.resolve(true);
  await assert.rejects(secondPending, { reasonCode: "fault.command.cuaReleaseUnconfirmed" });
});
