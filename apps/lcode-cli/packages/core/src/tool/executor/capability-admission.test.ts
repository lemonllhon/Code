import assert from "node:assert/strict";
import test from "node:test";
import { CapabilityExposure } from "../capability-exposure.js";
import { createToolRegistry } from "../registry.js";
import { toolSearchToolEntry } from "../handlers/tool-search.js";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "./impl.js";
import type { ToolEntry } from "../types.js";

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
