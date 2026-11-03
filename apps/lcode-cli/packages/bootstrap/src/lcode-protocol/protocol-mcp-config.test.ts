import assert from "node:assert/strict";
import test from "node:test";
import { convertToLCodeAgentMcpServer, lcodeProtocolMcpServerSchema } from "@lcode/shared";
import { protocolMcpServersToRuntimeMcpConfig } from "./protocol-mcp-config.js";

test("MCP policy survives workspace DTO conversion for both transports", () => {
  const policy = {
    startupTimeoutMs: 12000,
    timeoutMs: 90000,
    enabledTools: [],
    disabledTools: ["build_project"],
  };
  for (const transport of [
    { command: "idea" },
    { type: "http", url: "http://localhost:1234/mcp" },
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
