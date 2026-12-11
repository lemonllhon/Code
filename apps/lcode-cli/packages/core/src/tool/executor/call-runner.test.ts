import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent, type SkillTelemetryMetadata } from "@lcode/contracts";
import { PermissionService } from "../../permission/service.js";
import { ToolRegistryImpl } from "../registry.js";
import type { PersistedReadFileStateMetadata } from "../read-file-state-metadata.js";
import type { ToolEntry } from "../types.js";
import { createToolExecutor } from "./impl.js";
import { amendWorkflowToolEntry } from "../handlers/amend-workflow.js";
import type { ToolExecutorOptions } from "./types.js";

const readMetadata: PersistedReadFileStateMetadata = {
  schemaVersion: 1,
  tool: "Read",
  path: "test-file",
  content: "test-content",
  isPartialView: false,
  readAtMs: 1000,
  revisionId: "revision",
  mtimeMs: 1000,
  sizeBytes: 12,
};
const skillMetadata: SkillTelemetryMetadata = { qualifiedName: "test-skill" };
const readOnlyToolMetadata = {
  readOnly: true,
  riskLevel: "low" as const,
  sideEffectScope: "none" as const,
  destructive: false,
  concurrentSafe: true,
  needsApproval: false,
};

function executor(entry: Partial<ToolEntry>, options: Partial<ToolExecutorOptions> = {}) {
  const registry = new ToolRegistryImpl();
  registry.register({
    metadata: { name: "TestTool", readOnly: true, riskLevel: "low", sideEffectScope: "none" },
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    ...entry,
  } as ToolEntry);
  const events: SessionEvent[] = [];
  return {
    events,
    executor: createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      emitEvent: async (event) => {
        events.push(event);
      },
      sessionId: "test-session",
      getWorkingDirectory: () => process.cwd(),
      getWorkspaceRoot: () => process.cwd(),
      getMode: () => "yolo",
      ...options,
    } as ToolExecutorOptions),
  };
}

test("a workflow predecessor lookup rejection closes its call without losing a successful sibling", async () => {
  const registry = new ToolRegistryImpl();
  registry.register(amendWorkflowToolEntry);
  let reads = 0;
  registry.register({
    metadata: { ...readOnlyToolMetadata, name: "SiblingRead" },
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    handler: async () => ({ reads: ++reads }),
  } as ToolEntry);
  const setup = executor(
    {},
    {
      registry,
      dynamicWorkflowRunPort: {
        getTask: async () => {
          throw new Error("fixture predecessor lookup failed");
        },
      } as unknown as ToolExecutorOptions["dynamicWorkflowRunPort"],
    },
  );
  const results = await setup.executor.executeBatch([
    { id: "amend", name: "AmendWorkflow", input: { run_id: "run-fixture" } },
    { id: "read", name: "SiblingRead", input: {} },
  ]);
  assert.deepEqual(
    results.map((r) => [r.toolCallId, r.success]),
    [
      ["amend", false],
      ["read", true],
    ],
  );
  assert.match(results[0]?.error?.message ?? "", /fixture predecessor lookup failed/);
  assert.equal(reads, 1);
  assert.equal(
    setup.events.filter(
      (e) => e.type === SessionEventType.ToolCallError && e.payload.toolCallId === "amend",
    ).length,
    1,
  );
  assert.equal(
    setup.events.filter(
      (e) => e.type === SessionEventType.ToolCallStarted && e.payload.toolCallId === "amend",
    ).length,
    0,
  );
});

test("invalid PreToolUse replacement closes the original tool row before execution", async () => {
  let calls = 0;
  const setup = executor(
    {
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      handler: async () => {
        calls++;
        return {};
      },
    },
    {
      hookRunner: {
        run: async () => ({ updatedInput: { path: 1 }, additionalContexts: ["fixture hook"] }),
      } as never,
    },
  );
  const result = await setup.executor.execute({
    id: "hook-input",
    name: "TestTool",
    input: { path: "valid" },
  });
  assert.equal(result.success, false);
  assert.equal(calls, 0);
  assert.equal(
    setup.events.filter(
      (e) => e.type === SessionEventType.ToolCallError && e.payload.toolCallId === "hook-input",
    ).length,
    1,
  );
  assert.match(String(result.modelContent), /fixture hook/);
});

test("active cancellation closes once and is logged as cancellation rather than tool failure", async () => {
  const controller = new AbortController();
  const logs: Array<{ level: string; args: unknown[] }> = [];
  const setup = executor(
    {
      handler: async () => {
        controller.abort();
        return {};
      },
    },
    {
      logger: {
        info: (...args: unknown[]) => logs.push({ level: "info", args }),
        error: (...args: unknown[]) => logs.push({ level: "error", args }),
        warn() {},
        debug() {},
      } as never,
    },
  );
  const result = await setup.executor.execute(
    { id: "cancel-fixture", name: "TestTool", input: {} },
    { signal: controller.signal },
  );
  assert.equal(result.error?.type, "tool_cancelled");
  assert.equal(setup.events.filter((e) => e.type === SessionEventType.ToolCallError).length, 1);
  assert.equal(logs.filter((l) => l.level === "error").length, 0);
  assert.match(JSON.stringify(logs), /tool.call.cancelled/);
});

test("foreground Agent failure keeps the detailed result and writes only stable log facts", async () => {
  const logs: unknown[] = [];
  const setup = executor(
    {
      metadata: {
        ...readOnlyToolMetadata,
        name: "Agent",
        description: "Agent fixture",
        maxOutputBytes: 4096,
      },
      handler: async () => {
        throw Object.assign(new Error("private response"), {
          context: { reason: "tls_error", providerCode: "private-code" },
        });
      },
    },
    {
      logger: {
        debug() {},
        info() {},
        warn() {},
        child() {
          return this;
        },
        error: (label, error, context) => logs.push([label, error?.message, context]),
      },
    },
  );
  const result = await setup.executor.execute({
    id: "parent-tool",
    name: "Agent",
    input: { prompt: "private prompt" },
  });
  assert.equal(result.error?.message, "private response");
  assert.equal(result.error?.failureReason, "tls_error");
  const recorded = JSON.stringify(logs);
  for (const value of ["tool.call.failed", "parent-tool", "tls_error"])
    assert.ok(recorded.includes(value));
  assert.doesNotMatch(recorded, /private/);
});

test("tool timeout remains a timeout and failure even though it also aborts the handler", async () => {
  const logs: unknown[] = [];
  const setup = executor(
    {
      handler: async () => new Promise(() => {}),
      timeout: { defaultMs: 5, allowCallOverride: false },
    },
    {
      logger: {
        info() {},
        warn() {},
        debug() {},
        error: (...args: unknown[]) => logs.push(args),
      } as never,
    },
  );
  const result = await setup.executor.execute({
    id: "timeout-fixture",
    name: "TestTool",
    input: {},
  });
  assert.equal(result.error?.type, "tool_timeout");
  assert.equal(logs.length, 1);
  assert.match(JSON.stringify(logs), /tool.call.failed/);
  assert.doesNotMatch(JSON.stringify(logs), /tool.call.cancelled/);
});

test("a returned-failure hook exception cannot invoke the failure hook or handler twice", async () => {
  let calls = 0,
    hooks = 0;
  const setup = executor(
    {
      handler: async () => {
        calls++;
        return { failed: true };
      },
      outputError: () => ({ type: "tool_execution_failed", message: "fixture returned failure" }),
    },
    {
      hookRunner: {
        run: async (input: { hookEventName: string }) => {
          if (input.hookEventName === "PostToolUseFailure") {
            hooks++;
            throw new Error("fixture hook failed");
          }
          return { additionalContexts: [] };
        },
      } as never,
    },
  );
  const result = await setup.executor.execute({ id: "fixture-error", name: "TestTool", input: {} });
  assert.equal(result.success, false);
  assert.equal(calls, 1);
  assert.equal(hooks, 1);
});

test("MCP-owned projectMemberId reaches its own handler unchanged and never enters native routing", async () => {
  for (const routed of [false, true]) {
    let routeCalls = 0;
    const inputs: unknown[] = [];
    const setup = executor(
      {
        metadata: { ...readOnlyToolMetadata, name: "mcp__fixture__read" },
        aliases: ["McpReadAlias"],
        inputSchema: {
          type: "object",
          required: ["projectMemberId"],
          properties: { projectMemberId: {} },
        },
        handler: async (input) => {
          inputs.push(input);
          return { done: true };
        },
      },
      routed
        ? {
            resolveProjectToolScope: () => {
              routeCalls++;
              throw new Error("must not route MCP");
            },
          }
        : {},
    );
    for (const projectMemberId of ["server-owned-project", 42, null]) {
      const input = { projectMemberId };
      const result = await setup.executor.execute({
        id: `mcp-${inputs.length}`,
        name: "McpReadAlias",
        input,
      });
      assert.equal(result.success, true, JSON.stringify(result));
      assert.deepEqual(inputs.at(-1), input);
    }
    assert.equal(routeCalls, 0);
  }
});

test("MCP-owned selector still uses its own schema rather than the native selector schema", async () => {
  let calls = 0;
  const setup = executor({
    metadata: { ...readOnlyToolMetadata, name: "mcp__fixture__read" },
    inputSchema: {
      type: "object",
      required: ["projectMemberId"],
      properties: { projectMemberId: { type: "number" } },
    },
    handler: async () => {
      calls++;
      return { done: true };
    },
  });
  const result = await setup.executor.execute({
    id: "invalid-mcp",
    name: "mcp__fixture__read",
    input: { projectMemberId: "invalid-number" },
  });
  assert.equal(result.success, false);
  assert.doesNotMatch(result.error?.message ?? "", /Target folder routing/);
  assert.equal(calls, 0);
});

test("native routing rejection still blocks execution and logs no input or selector", async () => {
  let calls = 0;
  const logs: unknown[] = [];
  const logger: NonNullable<ToolExecutorOptions["logger"]> = {
    debug() {},
    info() {},
    error() {},
    child: () => logger,
    warn: (message, context) => {
      logs.push({ message, context });
    },
  };
  const setup = executor(
    {
      metadata: { ...readOnlyToolMetadata, name: "Read" },
      handler: async () => {
        calls++;
        return { done: true };
      },
    },
    { logger },
  );
  const result = await setup.executor.execute({
    id: "native-rejected",
    name: "Read",
    input: { projectMemberId: "synthetic-private-selector", file_path: "synthetic-private-path" },
  });
  assert.equal(result.success, false);
  assert.match(result.error?.message ?? "", /Target folder routing/);
  assert.equal(calls, 0);
  const serialized = JSON.stringify(logs);
  assert.match(serialized, /tool.project_routing.rejected/);
  assert.match(serialized, /native-rejected/);
  assert.equal(serialized.includes("synthetic-private-selector"), false);
  assert.equal(serialized.includes("synthetic-private-path"), false);
});

test("execution context metadata callbacks update the enclosing result owner", async () => {
  const setup = executor({
    handler: async (_input, context) => {
      context.recordReadFileStateMetadata?.(readMetadata);
      context.recordSkillTelemetryMetadata?.(skillMetadata);
      return { done: true };
    },
  });
  const result = await setup.executor.execute({
    id: "test-call",
    name: "TestTool",
    input: {},
  } as never);
  assert.equal(result.success, true);
  assert.deepEqual(result.readFileStateMetadata, { ...readMetadata, workspaceKey: process.cwd() });
  const terminal = setup.events.find((event) => event.type === SessionEventType.ToolCallResult);
  assert.ok(terminal);
  assert.equal(
    (terminal.payload as { skillMetadata?: SkillTelemetryMetadata }).skillMetadata,
    skillMetadata,
  );
});

test("handler failures preserve skill metadata without retrying", async () => {
  let calls = 0;
  const setup = executor({
    handler: async (_input, context) => {
      calls++;
      context.recordSkillTelemetryMetadata?.(skillMetadata);
      throw new Error("mock handler failure");
    },
  });
  const result = await setup.executor.execute({
    id: "failed-call",
    name: "TestTool",
    input: {},
  } as never);
  assert.equal(result.success, false);
  assert.equal(calls, 1);
  const terminal = setup.events.find((event) => event.type === SessionEventType.ToolCallError);
  assert.ok(terminal);
  assert.equal(
    (terminal.payload as { skillMetadata?: SkillTelemetryMetadata }).skillMetadata,
    skillMetadata,
  );
});

test("invalid tool input emits failure before the handler starts", async () => {
  let calls = 0;
  const setup = executor({
    inputSchema: {
      type: "object",
      required: ["file_path"],
      properties: { file_path: { type: "string" } },
    },
    handler: async () => {
      calls++;
      return {};
    },
  });
  const result = await setup.executor.execute({
    id: "invalid-call",
    name: "TestTool",
    input: {},
  } as never);
  assert.equal(result.success, false);
  assert.equal(calls, 0);
  assert.match(result.error!.message, /required parameter `file_path` is missing/);
  assert.match(result.modelContent as string, /required parameter `file_path` is missing/);
  assert.deepEqual(
    setup.events.map((event) => event.type),
    [SessionEventType.ToolCallError],
  );
});

for (const code of ["invalid_json", "null_input"] as const) {
  test(`${code} rejects a permissive tool before hooks and lets a corrected call execute once`, async () => {
    let calls = 0;
    let hooks = 0;
    let parses = 0;
    const setup = executor(
      {
        // 无必填字段可以复现旧空对象兜底误执行的路径。
        inputSchema: { type: "object" },
        runtimeInputSchema: {
          safeParse: () => {
            parses++;
            return { success: true, data: {} };
          },
        },
        handler: async () => {
          calls++;
          return {};
        },
      },
      {
        hookRunner: {
          run: async () => {
            hooks++;
            return { additionalContexts: [] };
          },
        } as never,
      },
    );
    const failure = await setup.executor.execute({
      id: "malformed-call",
      name: "TestTool",
      input: {},
      inputError: { code, inputLength: 5974 },
    } as never);
    assert.equal(failure.success, false);
    assert.equal(failure.error?.code, "TOOL_EXECUTION_FAILED");
    assert.match(
      failure.error!.message,
      code === "invalid_json" ? /invalid or incomplete JSON/ : /received null/,
    );
    assert.match(failure.modelContent as string, /Retry.*complete JSON object/);
    assert.doesNotMatch(failure.error!.message, /required parameter|max_tokens|output limit/);
    assert.equal(calls, 0);
    assert.equal(hooks, 0);
    assert.equal(parses, 0);
    assert.deepEqual(
      setup.events.map((event) => event.type),
      [SessionEventType.ToolCallError],
    );
    const corrected = await setup.executor.execute({
      id: "corrected-call",
      name: "TestTool",
      input: {},
    } as never);
    assert.equal(corrected.success, true);
    assert.equal(calls, 1);
    assert.equal(parses, 1);
    assert.ok(hooks > 0);
  });
}

test("malformed parse-error metadata is rejected without leaking its contents", async () => {
  let calls = 0;
  const setup = executor({
    handler: async () => {
      calls++;
      return {};
    },
  });
  const result = await setup.executor.execute({
    id: "invalid-metadata",
    name: "TestTool",
    input: {},
    inputError: { code: "invalid_json", inputLength: -1, rawInput: "private fixture content" },
  } as never);
  assert.equal(result.success, false);
  assert.equal(calls, 0);
  assert.doesNotMatch(JSON.stringify(result), /private fixture content/);
});
