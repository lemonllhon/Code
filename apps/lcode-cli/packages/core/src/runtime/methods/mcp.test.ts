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
