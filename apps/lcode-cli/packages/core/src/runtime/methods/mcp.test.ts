import assert from "node:assert/strict";
import test from "node:test";
import type { McpConnectionSnapshot, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { initializeMcp } from "./mcp.js";

test("required startup fails before registration and a subsequent attempt may use a ready catalog", async () => {
  let attempts = 0;
  const runtime = {
    config: {
      mcp: {
        servers: {
          disabled: { enabled: false, required: true },
          idea: { required: true, startupReadiness: "catalog" },
        },
      },
    },
    mcpPort: {},
    mcpInitialized: false,
    mcpToolsRegistered: false,
    mcpStartupPromise: undefined as Promise<McpConnectionSnapshot> | undefined,
    startMcpStartup() {
      if (this.mcpInitialized) return this.mcpStartupPromise;
      this.mcpInitialized = true;
      attempts += 1;
      this.mcpStartupPromise = Promise.resolve({
        statuses: {},
        tools: [],
        ...(attempts > 1 ? { readyCatalogs: ["idea"] } : {}),
      });
      return this.mcpStartupPromise;
    },
  };
  const initialize = () =>
    initializeMcp.call(runtime as unknown as AgentRuntimeInternal, {} as TraceContext);
  await assert.rejects(initialize(), /Required MCP servers are unavailable: idea$/);
  assert.equal(runtime.mcpInitialized, false);
  assert.equal(runtime.mcpToolsRegistered, false);
  await initialize();
  assert.equal(runtime.mcpToolsRegistered, true);
  assert.equal(attempts, 2);
});

test("optional slow MCP startup yields after softDeadlineMs and registers tools on the next boundary once ready", async () => {
  const { promise: startupGate, resolve: finishStartup } =
    Promise.withResolvers<McpConnectionSnapshot>();
  const registeredTools: string[] = [];
  const runtime = {
    config: {
      mcp: {
        servers: {
          slowOptional: { type: "http", url: "https://mcp.example.test/slow" },
        },
      },
    },
    mcpPort: {
      callTool: async () => ({ content: [] }),
    },
    registry: {
      get: () => undefined,
      register: (entry: { metadata: { name: string } }) => {
        registeredTools.push(entry.metadata.name);
      },
      unregister: () => false,
      list: () => [],
    },
    invalidateToolCache() {},
    mcpInitialized: true,
    mcpToolsRegistered: false,
    mcpStartupPromise: startupGate,
    startMcpStartup() {
      return this.mcpStartupPromise;
    },
  };

  // First turn hits softDeadlineMs=15ms while optional server is still connecting: returns without blocking
  await initializeMcp.call(runtime as unknown as AgentRuntimeInternal, {} as TraceContext, {
    softDeadlineMs: 15,
  });
  assert.equal(runtime.mcpToolsRegistered, false);
  assert.deepEqual(registeredTools, []);

  // Background startup finishes; next step/turn registers tools immediately
  finishStartup({
    statuses: {
      slowOptional: {
        status: "connected",
        transport: "http",
        toolCount: 1,
        updatedAt: new Date(0).toISOString(),
      },
    },
    tools: [
      {
        serverName: "slowOptional",
        toolName: "ping",
        inputSchema: { type: "object" },
      },
    ],
  });
  await initializeMcp.call(runtime as unknown as AgentRuntimeInternal, {} as TraceContext, {
    softDeadlineMs: 15,
  });
  assert.equal(runtime.mcpToolsRegistered, true);
  assert.equal(registeredTools.length, 1);
});
