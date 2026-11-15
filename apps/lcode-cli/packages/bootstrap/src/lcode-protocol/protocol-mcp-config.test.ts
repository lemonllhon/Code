import assert from "node:assert/strict";
import test from "node:test";
import { convertToLCodeAgentMcpServer, lcodeProtocolMcpServerSchema } from "@lcode/shared";
import { protocolMcpServersToRuntimeMcpConfig } from "./protocol-mcp-config.js";

test("MCP policy survives workspace DTO conversion for both transports", () => {
  const policy = {
    startupTimeoutMs: 12000,
    versionProbeTimeoutMs: 7000,
    timeoutMs: 90000,
    enabledTools: [],
    disabledTools: ["build_project"],
    defaultToolsApprovalMode: "prompt" as const,
    supportsParallelToolCalls: false,
    required: true,
    startupReadiness: "catalog" as const,
  };
  for (const transport of [
    { command: "idea" },
    { type: "http", url: "http://localhost:1234/mcp" },
    { type: "sse", url: "http://localhost:1234/sse" },
  ]) {
    const server = lcodeProtocolMcpServerSchema.parse(
      convertToLCodeAgentMcpServer("idea", { ...transport, ...policy }),
    );
    const runtime = protocolMcpServersToRuntimeMcpConfig([server])?.servers.idea;
    assert.ok(runtime);
    for (const [key, value] of Object.entries(policy)) {
      assert.deepEqual(runtime[key as keyof typeof policy], value);
    }
  }
});

test("HTTP credential references cross the wire only from user configuration", () => {
  const config = {
    type: "http",
    url: "https://example.test/mcp",
    bearerTokenEnvVar: "TEST_MCP_TOKEN",
    envHttpHeaders: { "X-Tenant": "TEST_MCP_TENANT" },
    defaultToolsApprovalMode: "writes" as const,
  };
  for (const user of [true, false]) {
    const wire = lcodeProtocolMcpServerSchema.parse(
      convertToLCodeAgentMcpServer("fixture", config, user),
    );
    const runtime = protocolMcpServersToRuntimeMcpConfig([wire])?.servers.fixture;
    assert.ok(runtime?.type === "http");
    assert.equal(runtime.bearerTokenEnvVar, user ? "TEST_MCP_TOKEN" : undefined);
    assert.deepEqual(runtime.envHttpHeaders, user ? config.envHttpHeaders : undefined);
    assert.equal(runtime.defaultToolsApprovalMode, user ? "writes" : "prompt");
  }
});

test("only user-level MCP configuration forwards an allow decision", () => {
  const config = {
    command: "idea",
    toolApprovals: { build_project: "ask", list_directory_tree: "allow", edit: "deny" },
  };
  for (const allowGrants of [true, false]) {
    const wire = lcodeProtocolMcpServerSchema.parse(
      convertToLCodeAgentMcpServer("idea", config, allowGrants),
    );
    const runtime = protocolMcpServersToRuntimeMcpConfig([wire])?.servers.idea;
    assert.deepEqual(runtime?.toolApprovals, {
      build_project: "ask",
      edit: "deny",
      ...(allowGrants ? { list_directory_tree: "allow" } : {}),
    });
  }
});
