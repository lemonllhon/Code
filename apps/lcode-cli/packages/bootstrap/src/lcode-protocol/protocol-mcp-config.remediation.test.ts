import assert from "node:assert/strict";
import test from "node:test";
import { protocolMcpServersToRuntimeMcpConfig } from "./protocol-mcp-config.js";

test("protocolMcpServersToRuntimeMcpConfig preserves cwd on stdio servers", () => {
  const result = protocolMcpServersToRuntimeMcpConfig([
    {
      name: "fs-tool",
      command: "node",
      args: ["index.js"],
      cwd: "/srv/project",
      env: [{ name: "NODE_ENV", value: "production" }],
    },
  ]);
  assert.ok(result);
  const server = result.servers["fs-tool"];
  assert.ok(server && server.type === "stdio");
  assert.equal(server.cwd, "/srv/project");
});
