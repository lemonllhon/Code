import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, SessionEventType, type SessionEvent } from "@lcode/contracts";
import { CapabilityExposure } from "../capability-exposure.js";
import { createToolRegistry } from "../registry.js";
import { toolSearchToolEntry } from "../handlers/tool-search.js";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "./impl.js";
import type { ToolEntry } from "../types.js";

test("scope rejections explain corrections without changing deferred or missing tool errors", async () => {
  const events: SessionEvent[] = [];
  const executor = createToolExecutor({
    registry: createToolRegistry(),
    permissionService: new PermissionService(),
    sessionId: "fixture" as never,
    getMode: () => "build",
    getWorkingDirectory: () => ".",
    getWorkspaceRoot: () => ".",
    emitEvent: async (event) => {
      events.push(event);
    },
  });
  const input = { file_path: "outside.md" };
  const snapshot = { tools: [], candidateCount: 0, admit: () => "not_exposed" as const };
  const call = { id: "scoped", name: "Read", input };
  const hint = "Only the allowed file is readable during this command.";
  const result = await executor.execute(call, {
    capabilityRequest: {
      ...snapshot,
      explainRejection(name, args) {
        assert.equal(name, call.name);
        assert.deepEqual(args, input);
        return hint;
      },
    },
  });
  assert.equal(result.success, false);
  assert.equal(result.error?.type, CoreErrorType.ToolExecutionFailed);
  assert.equal(result.modelContent ?? result.error?.message, hint);
  assert.deepEqual(
    events.map((event) => event.type),
    [SessionEventType.ToolCallError],
  );
  const [event] = events;
  assert.ok(event?.type === SessionEventType.ToolCallError);
  assert.equal(event.payload.toolCallId, call.id);
  assert.equal(event.payload.error?.message, hint);
  const deferred = await executor.execute(
    { ...call, id: "deferred" },
    { capabilityRequest: snapshot },
  );
  assert.equal(deferred.error?.type, CoreErrorType.ToolNotFound);
  assert.match(deferred.error!.message, /Call ToolSearch first/u);
  for (const reason of ["not_registered", "stale_registration"] as const) {
    const missing = await executor.execute(
      { ...call, id: reason },
      {
        capabilityRequest: {
          ...snapshot,
          admit: () => reason,
          explainRejection: () =>
            assert.fail("unrelated rejections must not invoke scope feedback"),
        },
      },
    );
    assert.equal(missing.error?.type, CoreErrorType.ToolNotFound);
  }
});

test("a scope change during approval sends the correction and never calls the handler", async () => {
  const registry = createToolRegistry();
  const events: SessionEvent[] = [];
  let approved = false;
  let effects = 0;
  const name = "SaveWorkflow";
  registry.register({
    ...toolSearchToolEntry,
    metadata: { ...toolSearchToolEntry.metadata, name, readOnly: false, needsApproval: true },
    permission: { ...toolSearchToolEntry.permission!, alwaysAsk: true, needsApproval: true },
    inputSchema: { type: "object" },
    runtimeInputSchema: undefined,
    handler: async () => {
      effects++;
      return {};
    },
  } as ToolEntry);
  const executor = createToolExecutor({
    registry,
    permissionService: new PermissionService(),
    sessionId: "fixture" as never,
    getMode: () => "build",
    getWorkingDirectory: () => ".",
    getWorkspaceRoot: () => ".",
    emitEvent: async (event) => {
      events.push(event);
    },
    permissionBroker: {
      requestPermission: async () => {
        approved = true;
        return { decision: "allow" };
      },
    } as never,
  });
  const hint = "This request now only allows inspection.";
  const result = await executor.execute(
    { id: "save", name, input: {} },
    {
      capabilityRequest: {
        tools: registry.toContracts(),
        candidateCount: 1,
        admit: () => (approved ? "not_exposed" : undefined),
        explainRejection: () => hint,
      },
    },
  );
  assert.ok(approved);
  assert.equal(effects, 0);
  assert.equal(result.success, false);
  assert.equal(result.error?.type, CoreErrorType.ToolExecutionFailed);
  assert.equal(result.modelContent ?? result.error?.message, hint);
  const terminal = events.filter((event) => event.type === SessionEventType.ToolCallError);
  assert.equal(terminal.length, 1);
  assert.equal(terminal[0]?.payload.toolCallId, "save");
});

test("discovery visibility cannot authorize alwaysAsk tools, including yolo", async () => {
  let effects = 0;
  let approvals = 0;
  const registry = createToolRegistry();
  registry.register(toolSearchToolEntry);
  registry.register({
    ...toolSearchToolEntry,
    metadata: {
      ...toolSearchToolEntry.metadata,
      name: "SaveWorkflow",
      readOnly: false,
      needsApproval: true,
    },
    permission: { ...toolSearchToolEntry.permission!, alwaysAsk: true, needsApproval: true },
    inputSchema: { type: "object" },
    runtimeInputSchema: undefined,
    outputSchema: {},
    runtimeOutputSchema: undefined,
    handler: async () => {
      effects++;
      return {};
    },
  } as ToolEntry);
  const executor = createToolExecutor({
    registry,
    permissionService: new PermissionService(),
    sessionId: "fixture" as never,
    getMode: () => "yolo",
    getWorkingDirectory: () => ".",
    getWorkspaceRoot: () => ".",
    emitEvent: async () => {},
    permissionBroker: {
      requestPermission: async () => {
        approvals++;
        return { decision: "deny" };
      },
    } as never,
  });
  const snapshot = new CapabilityExposure(registry).project(
    registry.toContracts(),
    "SaveWorkflow",
    "grouped",
  );
  const result = await executor.execute(
    { id: "save", name: "SaveWorkflow", input: {} },
    { capabilityRequest: snapshot },
  );
  assert.equal(result.success, false);
  assert.equal(effects, 0);
  assert.equal(approvals, 1);
});

test(
  "replacement during approval cannot execute either the old or new handler",
  { timeout: 5000 },
  async () => {
    let effects = 0;
    let notifyRequested!: () => void;
    let answer!: (value: { decision: "allow" }) => void;
    const requested = new Promise<void>((resolve) => {
      notifyRequested = resolve;
    });
    const registry = createToolRegistry();
    registry.register(toolSearchToolEntry);
    const entry = {
      ...toolSearchToolEntry,
      metadata: {
        ...toolSearchToolEntry.metadata,
        name: "SaveWorkflow",
        readOnly: false,
        needsApproval: true,
      },
      permission: { ...toolSearchToolEntry.permission!, alwaysAsk: true, needsApproval: true },
      inputSchema: { type: "object" },
      runtimeInputSchema: undefined,
      outputSchema: {},
      runtimeOutputSchema: undefined,
      handler: async () => {
        effects++;
        return {};
      },
    } as ToolEntry;
    registry.register(entry);
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      sessionId: "fixture" as never,
      getMode: () => "build",
      getWorkingDirectory: () => ".",
      getWorkspaceRoot: () => ".",
      emitEvent: async () => {},
      permissionBroker: {
        requestPermission: () =>
          new Promise((resolve) => {
            answer = resolve;
            notifyRequested();
          }),
      } as never,
    });
    const snapshot = new CapabilityExposure(registry).project(
      registry.toContracts(),
      "SaveWorkflow",
      "grouped",
    );
    const pending = executor.execute(
      { id: "save", name: "SaveWorkflow", input: {} },
      { capabilityRequest: snapshot },
    );
    await requested;
    registry.register(
      {
        ...entry,
        handler: async () => {
          effects++;
          return {};
        },
      },
      { silentDuplicateWarning: true },
    );
    answer({ decision: "allow" });
    const result = await pending;
    assert.equal(result.success, false);
    assert.equal(effects, 0);
    assert.match(result.error!.message, /no longer valid/u);
  },
);
