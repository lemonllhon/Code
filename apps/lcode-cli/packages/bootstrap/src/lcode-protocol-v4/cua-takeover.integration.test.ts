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
