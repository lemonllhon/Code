import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createMcpAdapter } from "./index.js";
import test from "node:test";
import { isMcpToolAllowed, normalizeMcpToolDescriptor } from "./descriptor.js";

test("MCP discovery uses exact upstream names and gives denies priority", () => {
  assert.equal(isMcpToolAllowed({}, "build_project"), true);
  assert.equal(isMcpToolAllowed({ enabledTools: [] }, "build_project"), false);
  assert.equal(isMcpToolAllowed({ enabledTools: ["build_project"] }, "build_project"), true);
  assert.equal(
    isMcpToolAllowed(
      { enabledTools: ["build_project"], disabledTools: ["build_project"] },
      "build_project",
    ),
    false,
  );
  assert.equal(isMcpToolAllowed({ enabledTools: ["build-project"] }, "build_project"), false);
});

test("server instructions are bounded and distinct from the original tool description", () => {
  const descriptor = normalizeMcpToolDescriptor(
    "idea",
    { name: "build_project", description: "Build selected files" },
    90000,
    false,
    "  " + "a".repeat(600),
  );
  assert.equal(descriptor.description, "Build selected files");
  assert.equal(descriptor.serverInstructions, "a".repeat(512));
  assert.equal(descriptor.timeoutMs, 90000);
});

test("Streamable HTTP keeps server guidance, IDEA-shaped arguments and tool failure details", async (t) => {
  const calls: unknown[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
    if (id === undefined) {
      response.writeHead(202).end();
      return;
    }
    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
        instructions: "Use the open project path.",
      };
    } else if (method === "tools/list") {
      result = {
        tools: ["list_directory_tree", "build_project"].map((name) => ({
          name,
          inputSchema: { type: "object" },
        })),
      };
    } else if (method === "tools/call") {
      calls.push(params);
      result = { isError: true, content: [{ type: "text", text: "Project not found" }] };
    }
    response.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = createMcpAdapter();
  try {
    const status = await adapter.connectServer("idea", {
      type: "http",
      url: `http://127.0.0.1:${address.port}/mcp`,
      protocolVersion: "legacy",
      startupTimeoutMs: 2000,
      timeoutMs: 4000,
      disabledTools: ["build_project"],
      toolApprovals: { list_directory_tree: "ask", build_project: "allow" },
    });
    assert.equal(status.status, "connected", status.error);
    assert.deepEqual(status.toolNames, ["list_directory_tree"]);
    const [tool] = await adapter.listTools();
    assert.equal(tool?.serverInstructions, "Use the open project path.");
    assert.equal(tool?.approval, "ask");
    const args = { projectPath: "/fixture", directoryPath: "src", maxDepth: 1, timeout: 3000 };
    const result = await adapter.callTool({
      serverName: "idea",
      toolName: "list_directory_tree",
      arguments: args,
    });
    assert.deepEqual(calls, [{ name: "list_directory_tree", arguments: args }]);
    assert.deepEqual(result.content, [{ type: "text", text: "Project not found" }]);
    assert.equal(result.isError, true);
    await assert.rejects(
      adapter.callTool({ serverName: "idea", toolName: "build_project" }),
      /tool is disabled/,
    );
    assert.equal(calls.length, 1);
  } finally {
    await adapter.close();
  }
});
