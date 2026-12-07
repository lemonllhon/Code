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

test("server defaults apply to unconfigured tools and respect explicit rules", () => {
  const tool = { name: "tool", annotations: { readOnlyHint: true } };
  const config = { defaultToolsApprovalMode: "writes", supportsParallelToolCalls: false } as const;
  const describe = (input: unknown, policy = config) =>
    normalizeMcpToolDescriptor("fixture", input, undefined, undefined, undefined, policy);
  assert.equal(describe(tool).approval, "allow");
  assert.equal(describe(tool).approvalScope, "default");
  assert.equal(describe({ name: "tool" }).approval, "ask");
  assert.equal(describe({ name: "tool" }).approvalScope, "default");
  assert.equal(
    describe({ ...tool, annotations: { readOnlyHint: true, destructiveHint: true } }).approval,
    "ask",
  );
  assert.equal(
    describe({ ...tool, annotations: { readOnlyHint: true, destructiveHint: true } }).approvalScope,
    "default",
  );
  assert.equal(
    normalizeMcpToolDescriptor("fixture", tool, undefined, undefined, undefined, {
      defaultToolsApprovalMode: "prompt",
    }).approvalScope,
    "default",
  );
  assert.equal(
    normalizeMcpToolDescriptor("fixture", tool, undefined, undefined, undefined, {
      defaultToolsApprovalMode: "auto",
    }).approval,
    undefined,
  );
  assert.equal(
    normalizeMcpToolDescriptor("fixture", tool, undefined, undefined, undefined, {
      defaultToolsApprovalMode: "auto",
    }).approvalScope,
    undefined,
  );
  assert.equal(describe(tool).supportsParallelToolCalls, false);
  const explicitDeny = normalizeMcpToolDescriptor(
    "fixture",
    tool,
    undefined,
    undefined,
    undefined,
    {
      ...config,
      toolApprovals: { tool: "deny" },
    },
  );
  assert.equal(explicitDeny.approval, "deny");
  assert.equal(explicitDeny.approvalScope, "tool");
});

test("Streamable HTTP keeps server guidance, IDEA-shaped arguments and tool failure details", async (t) => {
  const calls: unknown[] = [];
  const requestHeaders: Array<{ authorization?: string; tenant?: string }> = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
    requestHeaders.push({
      authorization: request.headers.authorization,
      tenant: request.headers["x-tenant"] as string | undefined,
    });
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
  const adapter = createMcpAdapter({
    env: { MCP_TOKEN: "fixture-token", MCP_TENANT: "fixture-tenant" },
  });
  try {
    const config = {
      type: "http",
      url: `http://127.0.0.1:${address.port}/mcp`,
      protocolVersion: "legacy",
      startupTimeoutMs: 2000,
      timeoutMs: 4000,
      disabledTools: ["build_project"],
      headers: { Authorization: "Bearer static-fixture", "x-tenant": "static" },
      bearerTokenEnvVar: "MCP_TOKEN",
      envHttpHeaders: { "X-Tenant": "MCP_TENANT" },
      toolApprovals: { list_directory_tree: "ask", build_project: "allow" },
    } as const;
    const status = await adapter.connectServer("idea", {
      ...config,
      disabledTools: [...config.disabledTools],
    });
    assert.equal(status.status, "connected", status.error);
    assert.deepEqual(status.toolNames, ["list_directory_tree"]);
    const [tool] = await adapter.listTools();
    assert.equal(tool?.serverInstructions, "Use the open project path.");
    assert.equal(tool?.approval, "ask");
    assert.equal(tool?.approvalScope, "tool");
    assert.ok(tool);
    await assert.rejects(
      adapter.callTool(
        { serverName: "idea", toolName: "list_directory_tree" },
        {
          expectedDescriptor: { ...tool, approval: "allow" },
        },
      ),
      /tool catalog changed/,
    );
    await assert.rejects(
      adapter.callTool(
        { serverName: "idea", toolName: "list_directory_tree" },
        {
          expectedDescriptor: { ...tool, approvalScope: "default" },
        },
      ),
      /tool catalog changed/,
    );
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
    assert.ok(requestHeaders.length > 0);
    assert.ok(
      requestHeaders.every(
        ({ authorization, tenant }) =>
          authorization === "Bearer fixture-token" && tenant === "fixture-tenant",
      ),
    );
    const before = requestHeaders.length;
    const missing = await adapter.connectServer("missing", {
      type: "http",
      url: config.url,
      bearerTokenEnvVar: "MCP_MISSING",
    });
    assert.equal(missing.status, "failed");
    assert.match(missing.error ?? "", /MCP_MISSING/);
    assert.equal(requestHeaders.length, before);
  } finally {
    await adapter.close();
  }
});
