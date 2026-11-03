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
