import assert from "node:assert/strict";
import test from "node:test";
import {
  LCODE_MCP_ERROR_PRESENTATION_MESSAGE_ONLY,
  LCODE_MCP_ERROR_PRESENTATION_META_KEY,
  HookEventName,
  PermissionCapabilityGroup,
  type McpPort,
  type McpToolDescriptor,
} from "@lcode/contracts";
import {
  LCODE_CUA_OFFICIAL_MCP_NAMESPACE_NAME,
  OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME,
} from "@lcode/shared";
import { PermissionService } from "../permission/service.js";
import { createInMemoryHookRunner } from "../hooks/runner.js";
import { createToolExecutor } from "../tool/executor/impl.js";
import { ToolRegistryImpl } from "../tool/registry.js";
import { ToolScheduler } from "../tool/scheduler.js";
import { scheduleTools } from "../runtime/methods/tools.js";
import type { AgentRuntimeInternal } from "../runtime/internal.js";
import type { ToolExecutionContext } from "../tool/types.js";
import { registerMcpTools, toMcpToolName } from "./index.js";

const descriptor: McpToolDescriptor = {
  serverName: LCODE_CUA_OFFICIAL_MCP_NAMESPACE_NAME,
  toolName: "get_app_state",
  inputSchema: { type: "object", properties: { app: { type: "string" } } },
};

function register(verified: boolean) {
  const registry = new ToolRegistryImpl();
  const calls: unknown[] = [];
  const mcpPort = {
    callTool: async (request: unknown) => {
      calls.push(request);
      return { content: [{ type: "text", text: "mock observation" }] };
    },
  } as unknown as McpPort;
  const names = registerMcpTools(
    registry,
    mcpPort,
    [descriptor],
    verified
      ? {
          officialCuaServerNames: new Set([descriptor.serverName]),
        }
      : {},
  );
  return { registry, calls, mcpPort, names, entry: registry.get(names[0]!)! };
}

test("MCP name alone cannot acquire official CUA authority or permission grants", () => {
  const ordinary = register(false);
  const trusted = register(true);
  assert.equal(ordinary.names[0], toMcpToolName(descriptor));
  assert.equal(ordinary.entry.permissionCapabilityGroup, undefined);
  assert.equal(ordinary.entry.modelContentProtection, undefined);
  assert.equal(ordinary.registry.has("mcp__computer_use__get_app_state"), false);
  assert.equal(trusted.names[0], "mcp__computer-use__get_app_state");
  assert.equal(trusted.entry.permissionCapabilityGroup, PermissionCapabilityGroup.OfficialCua);
  assert.equal(trusted.registry.get("mcp__computer_use__get_app_state"), trusted.entry);
  const rules = {
    version: 1 as const,
    allow: [{ toolName: OFFICIAL_CUA_PERMISSION_RULE_TOOL_NAME }],
  };
  const service = new PermissionService();
  for (const [entry, decision] of [
    [ordinary.entry, "ask"],
    [trusted.entry, "allow"],
  ] as const) {
    assert.equal(
      service.checkPermission(
        {
          toolName: entry.metadata.name,
          input: {},
          mode: "build",
          riskLevel: "medium",
        },
        {
          permission: entry.permission,
          permissionCapabilityGroup: entry.permissionCapabilityGroup,
        },
        rules,
      ).decision,
      decision,
    );
  }
  const denied = new ToolRegistryImpl();
  assert.deepEqual(
    registerMcpTools(denied, trusted.mcpPort, [descriptor], {
      officialCuaServerNames: new Set([descriptor.serverName]),
      disallowedTools: [toMcpToolName(descriptor)],
    }),
    [],
  );
});

test("MCP dispatch preserves original route, strips only title, and propagates replay identity", async () => {
  const setup = register(true);
  const context = {
    traceId: "mcp-trace",
    sessionId: "mcp-session",
    turnId: "mcp-turn",
    toolCallId: "mcp-call",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    workspaceIdentity: " workspace-key ",
    remoteSessionId: "remote-session",
    clientMode: "web-remote-replayable",
    deliveryKind: "web-remote-replayable",
  } as ToolExecutionContext;
  await setup.entry.handler({ title: "Inspect test app", app: "test-app" }, context);
  const request = setup.calls[0] as Record<string, unknown>;
  assert.equal(request.serverName, descriptor.serverName);
  assert.equal(request.toolName, descriptor.toolName);
  assert.deepEqual(request.arguments, { app: "test-app" });
  assert.equal(request.workspaceIdentity, "workspace-key");
  assert.equal(request.workspaceKey, "workspace-key");
  assert.equal(request.remoteSessionId, "remote-session");
  assert.equal(request.deliveryKind, "web-remote-replayable");
});

test("MCP result projection keeps media order and explicit message-only errors", () => {
  const { entry } = register(false);
  const output = {
    content: [
      { type: "text", text: "before" },
      { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
      { type: "text", text: "after" },
    ],
    structuredContent: {},
  };
  const content = entry.formatModelContent!(output);
  assert.ok(Array.isArray(content));
  assert.deepEqual(
    content.map((block) => block.type),
    ["text", "image", "text"],
  );
  const failure = { content: [{ type: "text", text: "denied" }], isError: true };
  assert.equal(entry.formatModelContent!(failure), "MCP tool returned an error:\ndenied");
  assert.equal(
    entry.formatModelContent!({
      ...failure,
      _meta: { [LCODE_MCP_ERROR_PRESENTATION_META_KEY]: LCODE_MCP_ERROR_PRESENTATION_MESSAGE_ONLY },
    }),
    "denied",
  );
});

test("MCP failure summary retains both server context and the final exit reason", () => {
  const { entry } = register(false);
  const text =
    "fixture installer started\n" +
    "progress\n".repeat(200) +
    "ERROR: outbound route blocked\n[exit status 1]";
  const output = { content: [{ type: "text", text }], isError: true };
  const error = entry.outputError!(output);
  assert.match(error?.message ?? "", /fixture installer started/);
  assert.match(error?.message ?? "", /outbound route blocked/);
  assert.match(error?.message ?? "", /exit status 1/);
  assert.ok(error!.message.length <= 500);
  assert.equal(entry.formatModelContent!(output), `MCP tool returned an error:\n${text}`);
  assert.equal(entry.outputError!({ content: [], isError: false }), undefined);
  assert.match(
    entry.outputError!({ content: [], isError: true })!.message,
    /MCP tool returned an error/,
  );
});

test("MCP server guidance reaches the model without replacing the original tool description", () => {
  const registry = new ToolRegistryImpl();
  const [name] = registerMcpTools(
    registry,
    {} as McpPort,
    [
      {
        ...descriptor,
        serverName: "idea",
        toolName: "build_project",
        description: "Build project files.",
        serverInstructions: "Select an open project first.",
      },
    ],
    {},
  );
  const entry = registry.get(name!);
  assert.match(
    entry?.metadata.description ?? "",
    /Build project files\.[\s\S]*Select an open project first\./,
  );
  assert.equal(entry?.metadata.mcpPresentation?.description, "Build project files.");
  assert.equal(entry?.permission.needsApproval, true);
});

test("MCP per-tool decisions preserve explicit denies, prompts and plan safety", () => {
  const registry = new ToolRegistryImpl();
  const modes = ["allow", "ask", "deny"] as const;
  const names = registerMcpTools(
    registry,
    {} as McpPort,
    modes.map((approval) => ({
      ...descriptor,
      serverName: "idea",
      toolName: approval,
      approval,
      annotations: { destructiveHint: approval === "allow" },
    })),
    {},
  );
  const service = new PermissionService();
  const check = (index: number, mode: "build" | "yolo" | "plan", deny = false) => {
    const toolName = names[index]!;
    const entry = registry.get(toolName)!;
    return service.checkPermission(
      { toolName, input: {}, mode, riskLevel: "medium" },
      { ...entry.metadata, permission: entry.permission },
      deny ? { version: 1, deny: [{ toolName }] } : undefined,
    );
  };
  assert.equal(check(0, "build").decision, "allow");
  assert.equal(check(0, "yolo", true).decision, "deny");
  assert.equal(check(0, "plan").decision, "deny");
  assert.equal(check(1, "yolo").decision, "ask");
  assert.equal(check(1, "yolo").approvalSource, "user");
  assert.equal(check(1, "yolo", true).decision, "deny");
  assert.equal(check(2, "yolo").decision, "deny");
});

test("server concurrency groups only safe calls which pass the existing permission check", async () => {
  const registry = new ToolRegistryImpl();
  const names = registerMcpTools(registry, {} as McpPort, [
    ...["one", "two"].map((toolName) => ({
      ...descriptor,
      serverName: "parallel",
      toolName,
      supportsParallelToolCalls: true,
      approval: "allow" as const,
    })),
    {
      ...descriptor,
      serverName: "parallel",
      toolName: "ask",
      supportsParallelToolCalls: true,
      approval: "ask",
    },
    {
      ...descriptor,
      serverName: "serial",
      toolName: "read",
      supportsParallelToolCalls: false,
      annotations: { readOnlyHint: true },
    },
  ]);
  const runtime = {
    registry,
    config: {
      mcp: {
        servers: {
          parallel: { supportsParallelToolCalls: true },
          serial: { supportsParallelToolCalls: false },
        },
      },
    },
    toolScheduler: new ToolScheduler(),
    hookRunner: createInMemoryHookRunner(),
    permissionService: new PermissionService(),
    workingDirectory: "/fixture",
    getMode: () => "build",
    getPlanEnabled: () => false,
  };
  runtime.hookRunner.register({
    event: HookEventName.PostToolUse,
    callback: async () => undefined,
    source: "test",
  });
  const schedule = () =>
    scheduleTools.call(
      runtime as unknown as AgentRuntimeInternal,
      names.map((name, index) => ({ id: String(index), name, input: {} })),
    );
  assert.deepEqual((await schedule()).parallelGroups, [["0", "1"], ["2"], ["3"]]);
  runtime.hookRunner.register({
    event: HookEventName.PreToolUse,
    callback: async () => undefined,
    source: "test",
  });
  assert.deepEqual((await schedule()).parallelGroups, [["0"], ["1"], ["2"], ["3"]]);
});

test("MCP approvals gate calls in desktop and remote replayable delivery", async () => {
  for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
    const registry = new ToolRegistryImpl();
    const calls: string[] = [];
    const approvals: string[] = [];
    const modes = ["allow", "ask", "deny"] as const;
    const names = registerMcpTools(
      registry,
      {
        async callTool(request: { toolName: string }) {
          calls.push(request.toolName);
          return { content: [{ type: "text", text: "ok" }] };
        },
      } as McpPort,
      modes.map((approval) => ({
        ...descriptor,
        serverName: "idea",
        toolName: approval,
        approval,
      })),
      {},
    );
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      permissionBroker: {
        async requestPermission(request) {
          approvals.push(request.toolName);
          return { decision: "allow" };
        },
      },
      emitEvent: async () => {},
      sessionId: "approval-fixture",
      getWorkingDirectory: () => process.cwd(),
      getWorkspaceRoot: () => process.cwd(),
      getMode: () => "yolo",
      clientMode: deliveryKind,
      deliveryKind,
    });
    for (const [i, name] of names.entries()) {
      const result = await executor.execute({ id: name, name, input: {} });
      assert.equal(result.success, modes[i] !== "deny", JSON.stringify(result.error));
    }
    assert.deepEqual(calls, ["allow", "ask"]);
    assert.deepEqual(approvals, [names[1]]);
  }
});
