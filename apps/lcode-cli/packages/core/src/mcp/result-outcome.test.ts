import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, SessionEventType, type McpPort, type SessionEvent } from "@lcode/contracts";
import { PermissionService } from "../permission/service.js";
import { ToolRegistryImpl } from "../tool/registry.js";
import { createToolExecutor } from "../tool/executor/impl.js";
import { registerMcpTools } from "./index.js";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`MCP returned errors retain structured/media content and fail once: ${deliveryKind}`, async () => {
    let calls = 0;
    const hooks: string[] = [];
    const events: SessionEvent[] = [];
    const registry = new ToolRegistryImpl();
    const output = {
      isError: true,
      content: [
        { type: "text", text: "fixture failure" },
        { type: "image", data: "eA==", mimeType: "image/png" },
      ],
      structuredContent: { reason: "fixture" },
    };
    const [name] = registerMcpTools(
      registry,
      {
        callTool: async () => {
          calls++;
          return output;
        },
      } as unknown as McpPort,
      [{ serverName: "fixture", toolName: "fail", inputSchema: { type: "object" } }],
    );
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      sessionId: "fixture-session",
      emitEvent: async (event) => {
        events.push(event);
      },
      getWorkingDirectory: () => process.cwd(),
      getWorkspaceRoot: () => process.cwd(),
      getMode: () => "yolo",
      deliveryKind,
      hookRunner: {
        run: async (event: { hookEventName: string }) => {
          hooks.push(event.hookEventName);
          return { additionalContexts: [] };
        },
      } as never,
    });
    const result = await executor.execute({ id: "fixture-call", name: name!, input: {} });
    assert.equal(calls, 1);
    assert.equal(result.success, false);
    assert.equal(result.error?.type, CoreErrorType.ToolExecutionFailed);
    assert.deepEqual(result.output, output);
    assert.ok(Array.isArray(result.modelContent));
    assert.ok(result.modelContent.some((block) => block.type === "image"));
    assert.match(JSON.stringify(result.modelContent), /Structured content/);
    assert.equal(hooks.filter((hook) => hook === "PostToolUseFailure").length, 1);
    assert.equal(hooks.includes("PostToolUse"), false);
    const terminals = events.filter(
      (event) =>
        event.type === SessionEventType.ToolCallResult ||
        event.type === SessionEventType.ToolCallError,
    );
    assert.equal(terminals.length, 1);
    assert.equal(terminals[0]?.type, SessionEventType.ToolCallResult);
    const payload = terminals[0]?.payload as {
      result: { success: boolean; content: string; error: { code: string } };
    };
    assert.equal(payload.result.success, false);
    assert.equal(payload.result.error.code, "mcp_tool_error");
    assert.match(payload.result.content, /fixture failure/);
  });
}
